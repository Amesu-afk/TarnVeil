"""Differentiable version of the existing fine-grid overlap-add, training only."""
import torch
import torch.nn.functional as F

def fine_synthesize(spectrum):
 """Return emitted PCM, including the existing304-sample alignment prefix."""
 batch,frames,bins,components=spectrum.shape
 assert bins==257 and components==2
 window=F.pad(torch.hann_window(480,device=spectrum.device,dtype=spectrum.dtype),(16,16))
 wave=torch.fft.irfft(torch.view_as_complex(spectrum.contiguous()),n=512,dim=-1)*window
 size=512+(frames-1)*240
 numerator=F.fold(wave.transpose(1,2),output_size=(1,size),kernel_size=(1,512),stride=(1,240)).reshape(batch,size)
 weights=window.square()[None,:,None].expand(1,512,frames)
 denominator=F.fold(weights,output_size=(1,size),kernel_size=(1,512),stride=(1,240)).reshape(1,size)
 output=torch.where(denominator>1e-6,numerator/denominator.clamp_min(1e-6),torch.zeros_like(numerator))
 return output[:,:frames*240]

def residual_peak_loss(spectrum,input_wave):
 pcm=fine_synthesize(spectrum)[:,304:]
 n=(pcm.shape[1]//480)*480;pcm=pcm[:,:n];source=input_wave[:,:n]
 blocks=pcm.reshape(len(pcm),-1,480).abs().amax(-1)
 scale=source.abs().amax(-1).clamp_min(1e-8)
 ratio=blocks/scale[:,None]
 top=ratio.topk(max(1,blocks.shape[1]//10),dim=-1).values
 return torch.log1p((top/.03).square()).mean()
