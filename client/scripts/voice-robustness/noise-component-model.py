"""Generic complex noise-component estimator; no event-wide audio ducking."""
import torch
from torch import nn
import torch.nn.functional as F

def spectrum(wave):
    window=torch.hann_window(480,device=wave.device,dtype=wave.dtype)
    return torch.view_as_real(torch.stft(F.pad(wave,(304,0)),512,240,480,window,center=False,return_complex=True).transpose(1,2))

def features(raw):
    power=raw.square().sum(-1);energy=power.mean(-1)
    average=F.avg_pool1d(F.pad(energy[:,None],(19,0)),20,stride=1)[:,0]
    scale=(average+1e-12).sqrt()[...,None]
    normalized=raw/scale[...,None]
    log=torch.log1p(power.sqrt()/scale)
    previous=F.pad(log[:,:-1],(0,0,1,0))
    return torch.cat([normalized,log[...,None],(log-previous)[...,None]],-1).permute(0,3,2,1)

def component(raw,mask):
    xr,xi=raw.unbind(-1);mr,mi=mask.unbind(-1)
    return torch.stack([xr*mr-xi*mi,xr*mi+xi*mr],-1)

class NoiseComponent(nn.Module):
    def __init__(self):
        super().__init__()
        self.enc1=nn.Conv2d(4,16,(5,1),stride=(2,1),padding=(2,0))
        self.enc2=nn.Conv2d(16,32,(5,1),stride=(2,1),padding=(2,0))
        self.enc3=nn.Conv2d(32,32,(5,1),stride=(2,1),padding=(2,0))
        self.project=nn.Linear(32*33,96);self.memory=nn.GRU(96,96,batch_first=True);self.expand=nn.Linear(96,32*33)
        self.dec2=nn.ConvTranspose2d(32,32,(5,1),stride=(2,1),padding=(2,0))
        self.dec1=nn.ConvTranspose2d(32,16,(5,1),stride=(2,1),padding=(2,0))
        self.head=nn.ConvTranspose2d(16,2,(5,1),stride=(2,1),padding=(2,0))
        nn.init.zeros_(self.head.weight);nn.init.zeros_(self.head.bias)
    def initial_state(self,batch=1,device='cpu'):return torch.zeros(1,batch,96,device=device)
    def forward(self,x,hidden):
        a=F.silu(self.enc1(x));b=F.silu(self.enc2(a));c=F.silu(self.enc3(b))
        batch,_,_,frames=c.shape
        sequence=c.permute(0,3,1,2).reshape(batch,frames,-1)
        context,carried=self.memory(F.silu(self.project(sequence)),hidden)
        d=c+self.expand(context).reshape(batch,frames,32,33).permute(0,2,3,1)
        d=F.silu(self.dec2(d)+b);d=F.silu(self.dec1(d)+a)
        mask=torch.tanh(self.head(d)).permute(0,3,2,1)
        return mask,carried

def checks():
    torch.manual_seed(2026102306);model=NoiseComponent().eval();raw=spectrum(torch.randn(1,4800)*.01);x=features(raw)
    with torch.no_grad():
        assert not model(x,model.initial_state())[0].count_nonzero()
        model.head.weight.normal_(0,.01);model.head.bias.normal_(0,.01)
        full=model(x,model.initial_state())[0];parts=[];state=model.initial_state()
        for at in range(0,x.shape[-1],2):m,state=model(x[...,at:at+2],state);parts.append(m)
        error=float((full-torch.cat(parts,1)).abs().max());assert error<1e-5
        changed=x.clone();changed[...,10:]*=-2
        assert torch.equal(full[:,:10],model(changed,model.initial_state())[0][:,:10])
        r=raw.clone();r[:,10:]*=-2;assert torch.equal(features(raw)[...,:10],features(r)[...,:10])
    return dict(initialNoiseEstimateExactlyZero=True,wholeVsTwoFrameStepMaxDifference=error,
        futureFramesDoNotChangePast=True,featureNormalizationOnly=True,fineHopSamples=240,
        scope='Causal between fine frames; input FFT support is the existing512/240 grid, not zero total signal delay. Native/browser CPU cost unverified.')
