"""Sample-domain correction with explicit causal convolution states."""
import torch
from torch import nn
import torch.nn.functional as F

DILATIONS=[1,2,4,8,16,32,64,128]
CHANNELS=16
RMS_WINDOW=4800

def normalize(raw,enhanced):
    # Feature normalization only; neither input to SmartNet nor output audio is
    # amplified. Double precision matches the external rolling-RMS DSP contract.
    power=raw.to(torch.float64).square();total=torch.cumsum(power,dim=-1)
    previous=F.pad(total[:,:-RMS_WINDOW],(RMS_WINDOW,0)) if raw.shape[-1]>RMS_WINDOW else torch.zeros_like(total)
    scale=((total-previous)/RMS_WINDOW+1e-12).sqrt().to(raw.dtype)
    return torch.stack([raw/scale,enhanced/scale],dim=1)

class SampleClickModel(nn.Module):
    def __init__(self,mode='gain'):
        super().__init__()
        assert mode in ['gain','raw_residual','logits'];self.mode=mode
        self.encoder=nn.Conv1d(2,CHANNELS,17,stride=4)
        self.blocks=nn.ModuleList([nn.Conv1d(CHANNELS,CHANNELS,3,dilation=d)for d in DILATIONS])
        self.head=nn.Conv1d(CHANNELS,4,1)
        nn.init.zeros_(self.head.weight);nn.init.zeros_(self.head.bias)

    def _output(self,value):
        if self.mode=='logits':return value
        return 1-.75*torch.tanh(value) if self.mode=='gain' else .5*torch.tanh(value)

    def forward(self,features):
        # Each encoder item covers one4-sample group, whose samples all already
        # belong to the available480-sample SmartNet hop. No future hop is used.
        x=F.silu(self.encoder(F.pad(features,(13,0))))
        for block,d in zip(self.blocks,DILATIONS):x=x+.5*F.silu(block(F.pad(x,(2*d,0))))
        value=self.head(x).transpose(1,2).reshape(features.shape[0],-1)
        return self._output(value)

    def initial_states(self,batch=1):
        return [torch.zeros(batch,2,13)]+[torch.zeros(batch,CHANNELS,2*d)for d in DILATIONS]

    def step(self,features,*states):
        extended=torch.cat([states[0],features],dim=-1);next_states=[extended[:,:,-13:]]
        x=F.silu(self.encoder(extended))
        for block,d,state in zip(self.blocks,DILATIONS,states[1:]):
            extended=torch.cat([state,x],dim=-1);next_states.append(extended[:,:,-2*d:]);x=x+.5*F.silu(block(extended))
        value=self.head(x).transpose(1,2).reshape(features.shape[0],-1)
        return (self._output(value),*next_states)

class StepExport(nn.Module):
    def __init__(self,model):super().__init__();self.model=model
    def forward(self,features,*states):return self.model.step(features,*states)

def checks(mode='gain'):
    model=SampleClickModel(mode).eval();x=torch.randn(1,2,480*6)
    expected=torch.ones(1,480*6) if mode=='gain' else torch.zeros(1,480*6)
    assert torch.equal(model(x),expected)
    # Nonzero weights exercise all past contexts and per-sample phase ordering.
    with torch.no_grad():model.head.weight.normal_(0,.01);model.head.bias.normal_(0,.01)
    states=model.initial_states();parts=[]
    with torch.no_grad():
        full=model(x)
        for at in range(0,x.shape[-1],480):r=model.step(x[:,:,at:at+480],*states);parts.append(r[0]);states=r[1:]
        maximum=float((full-torch.cat(parts,dim=-1)).abs().max())
        changed=x.clone();changed[:,:,480*3:]*=-3
        assert torch.equal(full[:,:480*3],model(changed)[:,:480*3])
    assert maximum<1e-5
    return dict(initialAudioCorrectionExactlyZero=True,outputMode=mode,wholeVsStepMaxDifference=maximum,
                futureHopsDoNotChangePast=True,pastSampleContext=13+4*sum(2*d for d in DILATIONS),
                withinHopGroupFutureSamples=3,scope='Causal between480-sample hops;4-sample groups use at most3 later samples inside the already available hop. No future hop buffering; actual runtime cost unverified.')
