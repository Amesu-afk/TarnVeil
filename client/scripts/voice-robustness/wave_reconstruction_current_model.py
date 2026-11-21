"""Target-aligned waveform basis; context predicts coefficients, never waveform phase."""
import torch
from torch import nn
import torch.nn.functional as F
from wave_reconstruction_model import WaveReconstruction,PACK,FUTURE

class CurrentBasisReconstruction(WaveReconstruction):
    def __init__(self,width=64):
        super().__init__(width);self.head=nn.Conv1d(width,2*PACK,1,bias=True)
        nn.init.zeros_(self.head.weight);nn.init.zeros_(self.head.bias)
    def core(self,features):
        batch,channels,length=features.shape
        packed=features.reshape(batch,channels,length//PACK,PACK).permute(0,1,3,2).reshape(batch,channels*PACK,length//PACK)
        center=F.pad(packed,(FUTURE//PACK,0))[:,:,:length//PACK]
        current_encoded=self.encoder(center);x=F.silu(self.encoder(packed))
        for i,(depth,mix) in enumerate(zip(self.depth,self.mix)):
            x=x+.1*F.silu(mix(F.silu(depth(F.pad(x,(2*(2**i),0))))))
        coefficient=2*torch.tanh(self.head(F.silu(current_encoded+.1*x)))
        correction=coefficient[:,:PACK]*center[:,:PACK]+coefficient[:,PACK:]*center[:,PACK:2*PACK]
        return correction.transpose(1,2).reshape(batch,length)

