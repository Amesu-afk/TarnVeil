"""Bias-free finite-context waveform correction;8-sample phase packing is lossless."""
import numpy as np
import math
import torch
from torch import nn
import torch.nn.functional as F
PACK=8
HOP=480
FUTURE=480
WINDOW=4608
TARGET_START=WINDOW-HOP-FUTURE
MAX_LOOKAHEAD=FUTURE+PACK-1

def waveform_features(raw,processed):
    raw=np.asarray(raw,dtype='float32');processed=np.asarray(processed,dtype='float32')
    if raw.shape!=processed.shape or raw.ndim!=1:raise ValueError('Aligned mono signals required')
    power=raw.astype('float64')**2+processed.astype('float64')**2
    history=[0.]*960;energy=0.;cursor=0;scale=np.empty(len(raw),dtype='float32')
    for i,value in enumerate(power.tolist()):
        energy+=value-history[cursor];history[cursor]=value;cursor+=1
        if cursor==960:
            cursor=0;energy=0.
            for previous in history:energy+=previous
        scale[i]=math.sqrt(max(0.,energy)/960+1e-12)
    x=raw/scale;y=processed/scale;level=np.clip(np.log10(scale/.01),-3,3)/3
    return np.stack([x,y,x*level]).astype('float32'),scale

def feature_window(features,source_start):
    begin=source_start-TARGET_START;end=begin+WINDOW;out=np.zeros((3,WINDOW),dtype='float32')
    lo=max(0,begin);hi=min(features.shape[1],end)
    if hi>lo:out[:,lo-begin:hi-begin]=features[:,lo:hi]
    return out

class WaveReconstruction(nn.Module):
    def __init__(self,width=64):
        super().__init__();self.encoder=nn.Conv1d(3*PACK,width,1,bias=False)
        self.depth=nn.ModuleList([nn.Conv1d(width,width,3,dilation=2**i,groups=width,bias=False)for i in range(8)])
        self.mix=nn.ModuleList([nn.Conv1d(width,width,1,bias=False)for _ in range(8)])
        self.head=nn.Conv1d(width,PACK,1,bias=False);nn.init.zeros_(self.head.weight)
    def core(self,features):
        batch,channels,length=features.shape
        x=features.reshape(batch,channels,length//PACK,PACK).permute(0,1,3,2).reshape(batch,channels*PACK,length//PACK)
        x=F.silu(self.encoder(x))
        for i,(depth,mix) in enumerate(zip(self.depth,self.mix)):
            x=x+.1*F.silu(mix(F.silu(depth(F.pad(x,(2*(2**i),0))))))
        return self.head(x).transpose(1,2).reshape(batch,length)
    def normalized_correction(self,features):return self.core(features)[:,-HOP:]
    def forward(self,features,scale):return self.normalized_correction(features)*scale

