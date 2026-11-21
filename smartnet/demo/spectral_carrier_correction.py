"""Decode complex coefficients on the current filtered-spectrum carrier.

The coefficient network uses magnitudes and relative raw/base phase, rather
than learning absolute waveform phase. The carrier operation is phase aware;
the full gated, bounded time-domain refiner is not globally phase equivariant.
"""
import math
import torch
import torch.nn.functional as F


class SpectralCarrierCorrection(torch.nn.Module):
    def __init__(self,feature_channels,channels,history_frames,fft_basis,ifft_basis):
        super().__init__()
        self.history_frames=history_frames
        self.register_buffer('fft_basis',fft_basis.clone())
        self.register_buffer('ifft_basis',ifft_basis.clone())
        self.register_buffer('frequency',torch.linspace(0,1,257)[None,None,None])
        self.network=torch.nn.Sequential(
            torch.nn.Conv2d(6+feature_channels-3+1,channels,(history_frames+1,9),padding=(0,4)),torch.nn.SiLU(),
            torch.nn.Conv2d(channels,channels,(1,9),padding=(0,8),dilation=(1,2)),torch.nn.SiLU(),
            torch.nn.Conv2d(channels,2,(1,5),padding=(0,2)))
        torch.nn.init.zeros_(self.network[-1].weight);torch.nn.init.zeros_(self.network[-1].bias)

    def carrier_spectra(self,features):
        batch,_,frames,_=features.shape
        spectra=F.linear(features[:,:3],self.fft_basis).reshape(batch,3,frames,257,2)
        magnitude=spectra.square().sum(-1).clamp_min(1e-12).sqrt()
        raw,base=spectra[:,0],spectra[:,1]
        denominator=(magnitude[:,0]*magnitude[:,1]).clamp_min(1e-7)
        relative_real=(raw[...,0]*base[...,0]+raw[...,1]*base[...,1])/denominator
        relative_imag=(raw[...,1]*base[...,0]-raw[...,0]*base[...,1])/denominator
        ratio=torch.log(magnitude[:,1]/magnitude[:,0]).clamp(-4,4)/4
        invariant=torch.cat((torch.log1p(magnitude)/3,relative_real[:,None].clamp(-1,1),
                             relative_imag[:,None].clamp(-1,1),ratio[:,None]),1)
        context=features[:,3:,...,:1].expand(-1,-1,-1,257)
        position=self.frequency.expand(batch,-1,frames,-1)
        coefficients=self.network(torch.cat((invariant,context,position),1)).permute(0,2,3,1)
        carrier=base[:,self.history_frames:]
        real=coefficients[...,0]*carrier[...,0]-coefficients[...,1]*carrier[...,1]
        imag=coefficients[...,0]*carrier[...,1]+coefficients[...,1]*carrier[...,0]
        return torch.stack((real,imag),-1)

    def forward(self,features):
        correction=self.carrier_spectra(features).flatten(-2)
        return (F.linear(correction,self.ifft_basis)*math.sqrt(512))[:,None]
