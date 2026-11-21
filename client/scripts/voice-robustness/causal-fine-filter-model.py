"""Past-frame complex residual filter; the accepted base network is frozen."""
import torch
from torch import nn
from smartnet.model import TarnVeilSmartNet

TAPS=5
BUDGET=.25
CORRECTION_LIMIT=.75

def apply_filter(enhanced,raw,coefficients,history=None):
    # enhanced/raw [B,2*T,257,2], coefficients [B,2*T,257,5,2].
    batch,frames,bins,_=raw.shape
    if history is None:history=torch.zeros(batch,TAPS-1,bins,2,device=raw.device,dtype=raw.dtype)
    extended=torch.cat([history,raw],dim=1)
    correction=torch.zeros_like(enhanced)
    for tap in range(TAPS):
        prior=extended[:,TAPS-1-tap:TAPS-1-tap+frames]
        c=coefficients[:,:,:,tap]
        correction=correction+torch.stack([prior[...,0]*c[...,0]-prior[...,1]*c[...,1],
                                            prior[...,1]*c[...,0]+prior[...,0]*c[...,1]],dim=-1)
    size=correction.square().sum(-1).add(1e-24).sqrt()
    allowed=enhanced.square().sum(-1).sqrt()*CORRECTION_LIMIT
    correction=correction*(allowed/size).clamp(max=1)[...,None]
    return enhanced+correction,extended[:,-(TAPS-1):]

class CausalFineFilter(nn.Module):
    def __init__(self,config,state):
        super().__init__()
        self.base=TarnVeilSmartNet(config)
        self.base.load_state_dict(state)
        for p in self.base.parameters():p.requires_grad_(False)
        channels=config.encoder_channels[0]
        self.filter_head=nn.Sequential(nn.Conv1d(channels+4,32,5,padding=2),nn.SiLU(),
                                       nn.Conv1d(32,2*TAPS*2,5,padding=2))
        nn.init.zeros_(self.filter_head[-1].weight);nn.init.zeros_(self.filter_head[-1].bias)
        self._decoded=None
        self.base.mask_head.register_forward_pre_hook(self._capture)

    def _capture(self,module,args):self._decoded=args[0]

    def predict(self,spectrum,hidden,previous_log_magnitude,fine_spectrum):
        enhanced,h,q,aux=self.base(spectrum,hidden,previous_log_magnitude,fine_spectrum=fine_spectrum)
        batch,frames=spectrum.shape[:2]
        normalizer=fine_spectrum.square().mean(dim=(2,3,4),keepdim=True).add(1e-16).sqrt()
        features=(fine_spectrum/normalizer).permute(0,1,2,4,3).reshape(batch*frames,4,257)
        coefficients=torch.tanh(self.filter_head(torch.cat([self._decoded,features],dim=1)))*BUDGET
        coefficients=coefficients.reshape(batch,frames,2,TAPS,2,257).permute(0,1,2,5,3,4).reshape(batch,frames*2,257,TAPS,2)
        raw=fine_spectrum.reshape(batch,frames*2,257,2)
        # Never resurrect a bin the base model has already removed. Restrict this
        # new correction to confident speech, leaving uncertain quiet tails alone.
        ratio=(enhanced.square().sum(-1).sqrt()/raw.square().sum(-1).add(1e-24).sqrt()).clamp(max=1)
        speech=((torch.sigmoid(aux[...,0])-.1)/.1).clamp(0,1).repeat_interleave(2,dim=1)
        coefficients=coefficients*(ratio*speech[...,None])[...,None,None]
        return enhanced,h,q,aux,coefficients

    def forward(self,spectrum,hidden,previous_log_magnitude,fine_spectrum):
        base,h,q,aux,c=self.predict(spectrum,hidden,previous_log_magnitude,fine_spectrum)
        raw=fine_spectrum.reshape(base.shape)
        enhanced,_=apply_filter(base,raw,c)
        # Training receives the EXACT frozen prediction from this same pass.
        # Re-running the teacher under a different CUDA grad mode adds rounding
        # noise to a nominally zero identity penalty. Export uses predict(), so
        # this sixth training-only return does not change the ONNX contract.
        return enhanced,h,q,aux,c,base

class FilterExport(nn.Module):
    def __init__(self,model):super().__init__();self.model=model
    def forward(self,spectrum,hidden,previous_log_magnitude,fine_spectrum):
        return self.model.predict(spectrum,hidden,previous_log_magnitude,fine_spectrum)
