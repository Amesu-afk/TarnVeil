"""Joint slow speech context and learned1ms waveform filterbank, research only."""
import math
import torch
from torch import nn
import torch.nn.functional as F

RATE=48000
STRIDE=48
BANK=192
PAD=BANK-STRIDE
MAX_FUTURE=BANK-1
SLOW_HOP=480

class SlowFastWaveform(nn.Module):
    def __init__(self, slow_width=512, width=96):
        super().__init__()
        self.analysis=nn.Conv1d(1,BANK,BANK,stride=STRIDE,bias=False)
        self.synthesis=nn.ConvTranspose1d(BANK,1,BANK,stride=STRIDE,bias=False)
        k=torch.arange(BANK,dtype=torch.float64)[:,None]
        n=torch.arange(BANK,dtype=torch.float64)[None]
        dct=torch.cos(math.pi/BANK*(n+.5)*k)*math.sqrt(2/BANK)
        dct[0]/=math.sqrt(2)
        window=torch.hann_window(BANK,periodic=True,dtype=torch.float64).sqrt()
        encoder=(dct*window).float()
        with torch.no_grad():
            self.analysis.weight.copy_(encoder[:,None])
            self.synthesis.weight.copy_(encoder[:,None]/2)
        self.register_buffer('bank_transfer_target',torch.diag((window.square()/2).float()))
        self.slow_projection=nn.Linear(slow_width,64)
        self.fast_projection=nn.Conv1d(BANK+1,width,1)
        self.fusion=nn.Conv1d(width+64,width,1)
        self.depth=nn.ModuleList([nn.Conv1d(width,width,3,dilation=2**i,groups=width)for i in range(7)])
        self.mix=nn.ModuleList([nn.Conv1d(width,width,1)for _ in range(7)])
        self.head=nn.Conv1d(width,BANK*2,1)
        nn.init.zeros_(self.head.weight);nn.init.zeros_(self.head.bias)

    def aligned_context(self, slow, frames):
        # Frame j reads raw through(j+1)*48. Only use completed480-sample hops.
        context=self.slow_projection(slow)
        context=F.pad(context,(0,0,1,0))
        index=((torch.arange(frames,device=slow.device)+1)//10).clamp_max(slow.shape[1])
        return context[:,index].transpose(1,2)

    def encode(self, raw):
        padded=F.pad(raw[:,None],(PAD,PAD))
        coefficients=self.analysis(padded)
        power=F.avg_pool1d(padded.square(),BANK,stride=STRIDE)
        # Floor only the division. Exactly zero output scale remains zero.
        scale=torch.where(power>0,power.clamp_min(1e-20).sqrt(),torch.zeros_like(power))
        return coefficients,scale

    def synthesize(self, coefficients, length):
        return self.synthesis(coefficients)[:,0,PAD:PAD+length]

    def forward(self, raw, slow):
        if raw.ndim!=2 or raw.shape[-1]%SLOW_HOP:
            raise ValueError('Raw length must contain complete480-sample hops')
        if slow.shape[:2]!=(raw.shape[0],raw.shape[-1]//SLOW_HOP):
            raise ValueError('Slow context must share the source sample clock')
        coefficients,scale=self.encode(raw)
        normalized=coefficients/(scale+1e-6)
        level=(torch.log10(scale.clamp_min(1e-12)/.01).clamp(-3,3)/3)
        fast=F.silu(self.fast_projection(torch.cat([normalized,level],1)))
        context=self.aligned_context(slow,fast.shape[-1])
        value=F.silu(self.fusion(torch.cat([fast,context],1)))
        for i,(depth,mix)in enumerate(zip(self.depth,self.mix)):
            value=value+.2*F.silu(mix(F.silu(depth(F.pad(value,(2*(2**i),0))))))
        mask,addition=self.head(value).chunk(2,1)
        estimated_noise=torch.tanh(mask)*coefficients+.1*torch.tanh(addition)*scale
        correction=self.synthesize(estimated_noise,raw.shape[-1])
        return raw-correction

    def bank_regularizer(self):
        transfer=self.synthesis.weight[:,0].T@self.analysis.weight[:,0]
        return (transfer-self.bank_transfer_target).square().mean()/self.bank_transfer_target.square().mean()

def smartnet_context(base,long,fine,hidden=None,previous=None):
    """Original encoder/GRU, before spectral mask/audio output; no postfilter tap."""
    if base.banded:raise ValueError('This prototype expects current flat SmartNet')
    batch,frames=long.shape[:2]
    if hidden is None:hidden,previous=base.initial_state(batch,long.device)
    features,last=base._features(long,previous)
    features=torch.cat([features,base._fine_features(fine,batch,frames)],2)
    x=features.reshape(batch*frames,features.shape[2],base.config.bins)
    x=base.encoder4(base.encoder3(base.encoder2(base.encoder1(x))))
    x=base.to_recurrent(x.flatten(1)).reshape(batch,frames,-1)
    context,state=base.recurrent(x,hidden)
    return context,state,last

class JointSlowFast(nn.Module):
    def __init__(self,base):
        super().__init__();self.slow=base;self.fast=SlowFastWaveform(base.config.hidden_size)
    def forward(self,raw,long,fine):
        context,_,_=smartnet_context(self.slow,long,fine)
        return self.fast(raw,context)
