"""Verify the carrier decoder's phase property, not whole-model audibility."""
import argparse
import json
from pathlib import Path
import torch
import torch.nn.functional as F
from spectral_carrier_correction import SpectralCarrierCorrection
from spectral_correction import SpectralCorrection

parser=argparse.ArgumentParser();parser.add_argument('--output',required=True);args=parser.parse_args()
torch.set_num_threads(2);torch.manual_seed(20261127)
samples=torch.arange(512,dtype=torch.float64);frequency=torch.arange(257,dtype=torch.float64)
angle=2*torch.pi*samples[:,None]*frequency[None]/512
cosine,sine=torch.cos(angle),torch.sin(angle);sine[:,0]=0;sine[:,-1]=0
weights=torch.full((257,),2.,dtype=torch.float64);weights[0]=weights[-1]=1.
fft=torch.stack((cosine.T,-sine.T),1).reshape(514,512).float()
ifft=torch.stack((cosine*weights/512,-sine*weights/512),-1).reshape(512,514).float()
before=torch.randn(2,17,512)*.03;after=before*.7+torch.randn_like(before)*.004
audio=torch.stack((before,after,before-after),1)
aux=torch.rand(2,3,17,1).expand(-1,-1,-1,512)
features=torch.cat((audio,aux),1)
phase=torch.rand(257)*6.28;phase[0]=phase[-1]=0
cs,sn=torch.cos(phase),torch.sin(phase)
def rotate(value):
    return torch.stack((value[...,0]*cs-value[...,1]*sn,value[...,0]*sn+value[...,1]*cs),-1)
spectra=F.linear(audio,fft).reshape(2,3,17,257,2)
rotated_audio=F.linear(rotate(spectra).flatten(-2),ifft)
rotated=torch.cat((rotated_audio,aux),1)
model=SpectralCarrierCorrection(6,32,8,fft,ifft)
if float(model(features).abs().max())!=0:raise RuntimeError('Nonneutral initial carrier')
with torch.no_grad():model.network[-1].weight.normal_(0,.01);model.network[-1].bias.normal_(0,.01)
with torch.no_grad():
    original=model.carrier_spectra(features);actual=model.carrier_spectra(rotated)
    error=float((actual-rotate(original)).abs().max()/original.abs().max().clamp_min(1e-12))
if error>2e-4:raise RuntimeError('Carrier phase property failed')
model.zero_grad();model(features).square().mean().backward()
if not all(p.grad is not None and torch.isfinite(p.grad).all() for p in model.parameters()):raise RuntimeError('Invalid carrier gradient')
zero=features.clone();zero[:,:3]=0
if float(model(zero).abs().max())!=0:raise RuntimeError('Zero carrier created audio')
old=SpectralCorrection(6,32,8,fft,ifft)
if sum(p.numel() for p in model.parameters())!=sum(p.numel() for p in old.parameters()):raise RuntimeError('Parameter count drift')
result={'passed':True,'neutralExact':True,'carrierRelativePhaseError':error,'zeroCarrierExact':True,'gradientsFinite':True,
    'trainableParameters':sum(p.numel() for p in model.parameters()),'sameParameterCountAsAdditiveDecoder':True,
    'boundary':'Decoder property only. The bounded, sample-gated whole model is not globally phase equivariant; no quality claim.'}
Path(args.output).write_text(json.dumps(result,indent=2),encoding='utf8');print(json.dumps(result))
