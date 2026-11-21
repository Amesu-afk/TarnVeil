"""Causal ERB/detail CRN with frequency-grouped recurrent memory, research only."""
import math
import torch
from torch import nn
import torch.nn.functional as F

BINS=257
RATE=48000
GROUPS=4
HIDDEN=160

def erb_filters(bands=64):
    maximum=21.4*math.log10(1+.00437*RATE/2)
    hz=(10**(torch.linspace(0,maximum,bands)/21.4)-1)/.00437
    centers=(hz/(RATE/2)*(BINS-1)).round().long()
    centers[0]=0;centers[-1]=BINS-1
    for i in range(1,bands):centers[i]=max(int(centers[i]),int(centers[i-1])+1)
    for i in range(bands-2,-1,-1):centers[i]=min(int(centers[i]),int(centers[i+1])-1)
    filters=torch.zeros(bands,BINS)
    for j in range(BINS):
        right=int(torch.searchsorted(centers,torch.tensor(j),right=True))
        if right==0:filters[0,j]=1
        elif right>=bands:filters[-1,j]=1
        else:
            left=right-1;fraction=(j-int(centers[left]))/int(centers[right]-centers[left])
            filters[left,j]=1-fraction;filters[right,j]=fraction
    return filters/filters.sum(1,keepdim=True),centers

class FrameNorm(nn.Module):
    """Normalize channel/frequency within one frame; never normalize across time."""
    def __init__(self,channels):
        super().__init__();self.norm=nn.GroupNorm(max(1,channels//8),channels)
    def forward(self,x):
        b,c,f,t=x.shape
        return self.norm(x.permute(0,3,1,2).reshape(b*t,c,f)).reshape(b,t,c,f).permute(0,2,3,1)

class CausalConv(nn.Module):
    def __init__(self,inside,outside,stride=2):
        super().__init__();self.conv=nn.Conv2d(inside,outside,(5,3),stride=(stride,1),padding=(2,0));self.norm=FrameNorm(outside)
    def forward(self,x,past=None):
        if past is None:past=x.new_zeros(x.shape[0],x.shape[1],x.shape[2],2)
        joined=torch.cat([past,x],-1)
        return F.silu(self.norm(self.conv(joined))),joined[...,-2:]

class CausalDeconv(nn.Module):
    def __init__(self,inside,outside):
        super().__init__();self.conv=nn.ConvTranspose2d(inside,outside,(5,3),stride=(2,1),padding=(2,0));self.norm=FrameNorm(outside)
    def forward(self,x,past=None):
        if past is None:past=x.new_zeros(x.shape[0],x.shape[1],x.shape[2],2)
        joined=torch.cat([past,x],-1)
        # Transposed time kernel emits current/past contributions; retain future
        # overlap through the two input-frame history, never read a future input.
        value=self.conv(joined)[...,2:2+x.shape[-1]]
        return F.silu(self.norm(value)),joined[...,-2:]

def complex_mask(spectrum,logits):
    real=1+2*torch.tanh(logits[...,0]);imag=2*torch.tanh(logits[...,1])
    xr,xi=spectrum.unbind(-1)
    return torch.stack([xr*real-xi*imag,xi*real+xr*imag],-1)

def oracle_mask(raw,clean):
    xr,xi=raw.unbind(-1);sr,si=clean.unbind(-1);power=xr.square()+xi.square()
    real=((sr*xr+si*xi)/power.clamp_min(1e-20)).clamp(-1,3)
    imag=((si*xr-sr*xi)/power.clamp_min(1e-20)).clamp(-2,2)
    real=torch.where(power>1e-20,real,torch.ones_like(real));imag=torch.where(power>1e-20,imag,torch.zeros_like(imag))
    logits=torch.stack([torch.atanh(((real-1)/2).clamp(-.9999,.9999)),torch.atanh((imag/2).clamp(-.9999,.9999))],-1)
    return logits

class ErbBandedCRN(nn.Module):
    def __init__(self):
        super().__init__();bank,centers=erb_filters();self.register_buffer('erb',bank);self.register_buffer('erb_centers',centers)
        self.encoder=nn.ModuleList([CausalConv(5,48),CausalConv(48,96),CausalConv(96,144),CausalConv(144,192)])
        self.erb_encoder=nn.ModuleList([CausalConv(2,16),CausalConv(16,32),CausalConv(32,48)])
        self.band_bins=5
        self.band_in=nn.Linear((192+48)*self.band_bins,HIDDEN)
        self.memory=nn.GRU(HIDDEN,HIDDEN,num_layers=2,batch_first=True)
        self.band_out=nn.Linear(HIDDEN,192*self.band_bins)
        self.decoder=nn.ModuleList([CausalDeconv(192,144),CausalDeconv(144,96),CausalDeconv(96,48),CausalDeconv(48,24)])
        self.head=nn.Conv2d(24,2,(5,1),padding=(2,0));nn.init.zeros_(self.head.weight);nn.init.zeros_(self.head.bias)

    def features(self,spectrum,state):
        # [B,T,F,2] -> causal relative features plus explicit absolute level.
        power=spectrum.square().sum(-1);energy=power.mean(-1)[:,None]
        old=state.get('power',energy.new_zeros(energy.shape[0],1,19));joined=torch.cat([old,energy],-1)
        scale=(F.avg_pool1d(joined,20,stride=1)+1e-12).sqrt().transpose(1,2)
        magnitude=(power+1e-20).sqrt();log=torch.log1p(magnitude/scale)
        prior=state.get('fine_log',log.new_zeros(log.shape[0],1,BINS));delta=log-torch.cat([prior,log[:,:-1]],1)
        level=(torch.log10(scale.clamp_min(1e-12)/.01).clamp(-3,3)/3).expand_as(log)
        detail=torch.stack([spectrum[...,0]/scale,spectrum[...,1]/scale,log,delta,level],1).permute(0,1,3,2)
        band_power=torch.einsum('btf,kf->btk',power,self.erb)
        band_log=torch.log1p((band_power+1e-20).sqrt()/scale)
        old_band=state.get('erb_log',band_log.new_zeros(band_log.shape[0],1,64))
        band_delta=band_log-torch.cat([old_band,band_log[:,:-1]],1)
        coarse=torch.stack([band_log,band_delta],1).permute(0,1,3,2)
        updates=dict(power=joined[...,-19:],fine_log=log[:,-1:],erb_log=band_log[:,-1:])
        return detail,coarse,updates

    def forward(self,spectrum,state=None,return_logits=False):
        if spectrum.ndim!=4 or spectrum.shape[-2:]!=(BINS,2):raise ValueError('Expected[B,T,257,2]')
        state={}if state is None else state
        detail,coarse,updated=self.features(spectrum,state);history=state.get('conv',{});new_history={};skips=[]
        for i,layer in enumerate(self.encoder):
            detail,new_history['e'+str(i)]=layer(detail,history.get('e'+str(i)));skips.append(detail)
        for i,layer in enumerate(self.erb_encoder):coarse,new_history['b'+str(i)]=layer(coarse,history.get('b'+str(i)))
        batch,channels,freq,frames=coarse.shape
        coarse=F.interpolate(coarse.permute(0,3,1,2).reshape(batch*frames,channels,freq),size=17,mode='linear',align_corners=False).reshape(batch,frames,channels,17).permute(0,2,3,1)
        fused=torch.cat([detail,coarse],1);fused=F.pad(fused,(0,0,0,GROUPS*self.band_bins-17))
        lanes=fused.reshape(batch,240,GROUPS,self.band_bins,frames).permute(0,2,4,1,3).reshape(batch*GROUPS,frames,240*self.band_bins)
        lanes=F.silu(self.band_in(lanes));context,h=self.memory(lanes,state.get('gru'))
        context=self.band_out(context).reshape(batch,GROUPS,frames,192,self.band_bins).permute(0,3,1,4,2).reshape(batch,192,GROUPS*self.band_bins,frames)[:,:,:17]
        value=detail+context
        for i,layer in enumerate(self.decoder):
            value,new_history['d'+str(i)]=layer(value,history.get('d'+str(i)))
            if i<3:value=value+skips[2-i]
        logits=self.head(value).permute(0,3,2,1)
        enhanced=complex_mask(spectrum,logits)
        updated.update(conv=new_history,gru=h)
        return (enhanced,updated,logits)if return_logits else(enhanced,updated)
