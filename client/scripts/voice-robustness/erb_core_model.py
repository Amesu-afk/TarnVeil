"""Heavy processing stays on64ERB bands; full STFT is a signal bypass."""
import torch
from torch import nn
import torch.nn.functional as F
from erb_banded_crn import erb_filters,FrameNorm,CausalConv,complex_mask,BINS

class ErbUp(nn.Module):
    def __init__(self,inside,outside):
        super().__init__();self.conv=nn.ConvTranspose2d(inside,outside,(4,3),stride=(2,1),padding=(1,0));self.norm=FrameNorm(outside)
    def forward(self,x,past=None):
        if past is None:past=x.new_zeros(x.shape[0],x.shape[1],x.shape[2],2)
        joined=torch.cat([past,x],-1);y=self.conv(joined)[...,2:2+x.shape[-1]]
        return F.silu(self.norm(y)),joined[...,-2:]

def interpolation(centers):
    result=torch.zeros(BINS,len(centers))
    for f in range(BINS):
        right=int(torch.searchsorted(centers,torch.tensor(f),right=True))
        if right==len(centers):result[f,-1]=1
        elif right==0:result[f,0]=1
        else:
            left=right-1;v=(f-int(centers[left]))/int(centers[right]-centers[left]);result[f,left]=1-v;result[f,right]=v
    return result

class ErbCoreCRN(nn.Module):
    def __init__(self):
        super().__init__();bank,centers=erb_filters();self.register_buffer('erb',bank);self.register_buffer('expand',interpolation(centers))
        self.encoder=nn.ModuleList([CausalConv(5,48),CausalConv(48,96),CausalConv(96,144),CausalConv(144,192)])
        self.band_in=nn.Linear(192,192);self.memory=nn.GRU(192,192,num_layers=2,batch_first=True);self.band_out=nn.Linear(192,192)
        self.decoder=nn.ModuleList([ErbUp(192,144),ErbUp(144,96),ErbUp(96,48),ErbUp(48,24)])
        self.band_head=nn.Conv2d(24,10,(5,1),padding=(2,0))
        self.fine_head=nn.Sequential(nn.Conv2d(13,16,1),nn.SiLU(),nn.Conv2d(16,2,1))
        with torch.no_grad():
            self.band_head.weight[:2].zero_();self.band_head.bias[:2].zero_();self.fine_head[-1].weight.zero_();self.fine_head[-1].bias.zero_()

    def features(self,spectrum,state):
        power=spectrum.square().sum(-1);energy=power.mean(-1)[:,None];history=state.get('power',energy.new_zeros(energy.shape[0],1,19));joined=torch.cat([history,energy],-1)
        scale=(F.avg_pool1d(joined,20,stride=1)+1e-12).sqrt().transpose(1,2)
        band_power=torch.einsum('btf,kf->btk',power,self.erb);band_log=torch.log1p((band_power+1e-20).sqrt()/scale)
        previous=state.get('erb_log',band_log.new_zeros(band_log.shape[0],1,64));delta=band_log-torch.cat([previous,band_log[:,:-1]],1)
        re=torch.einsum('btf,kf->btk',spectrum[...,0],self.erb)/scale;im=torch.einsum('btf,kf->btk',spectrum[...,1],self.erb)/scale
        level=(torch.log10(scale.clamp_min(1e-12)/.01).clamp(-3,3)/3)
        coarse=torch.stack([band_log,delta,re,im,level.expand_as(band_log)],1).permute(0,1,3,2)
        fine_log=torch.log1p((power+1e-20).sqrt()/scale);old=state.get('fine_log',fine_log.new_zeros(fine_log.shape[0],1,BINS));fine_delta=fine_log-torch.cat([old,fine_log[:,:-1]],1)
        fine=torch.stack([spectrum[...,0]/scale,spectrum[...,1]/scale,fine_log,fine_delta,level.expand_as(fine_log)],1).permute(0,1,3,2)
        return coarse,fine,dict(power=joined[...,-19:],erb_log=band_log[:,-1:],fine_log=fine_log[:,-1:])

    def forward(self,spectrum,state=None,return_logits=False):
        if spectrum.ndim!=4 or spectrum.shape[-2:]!=(BINS,2):raise ValueError('Expected[B,T,257,2]')
        state={}if state is None else state
        x,fine,updated=self.features(spectrum,state);past=state.get('conv',{});history={};skips=[]
        for i,layer in enumerate(self.encoder):x,history['e'+str(i)]=layer(x,past.get('e'+str(i)));skips.append(x)
        batch,channels,bands,frames=x.shape
        if bands!=4:raise ValueError('ERB bottleneck must have4lanes')
        lanes=x.permute(0,2,3,1).reshape(batch*bands,frames,channels);lanes=F.silu(self.band_in(lanes));context,h=self.memory(lanes,state.get('gru'))
        context=self.band_out(context).reshape(batch,bands,frames,channels).permute(0,3,1,2);x=x+context
        for i,layer in enumerate(self.decoder):
            x,history['d'+str(i)]=layer(x,past.get('d'+str(i)))
            if i<3:x=x+skips[2-i]
        code=self.band_head(x)
        expanded=torch.einsum('bckt,fk->bcft',code,self.expand)
        residual=self.fine_head(torch.cat([fine,expanded[:,2:]],1))
        logits=(expanded[:,:2]+.25*residual).permute(0,3,2,1)
        y=complex_mask(spectrum,logits);updated.update(conv=history,gru=h)
        return(y,updated,logits)if return_logits else(y,updated)
