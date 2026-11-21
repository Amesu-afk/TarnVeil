"""Small fixed-window spectral click-mask experiment, separate from SmartNet."""
import torch
from torch import nn
import torch.nn.functional as F

PARAMETERS=dict(rate=48000,size=512,hop=240,channels=16,convolutions=3,
                futureFrames=3,minimumGain=.125,featureHistoryFrames=20,
                input='raw spectrum only; no clean target, event positions or speaker id')

class LocalOverlapMask(nn.Module):
    def __init__(self):
        super().__init__()
        self.net=nn.Sequential(nn.Conv2d(3,16,(3,5),padding=(1,2)),nn.SiLU(),
                               nn.Conv2d(16,16,(3,5),padding=(1,2)),nn.SiLU(),
                               nn.Conv2d(16,16,(3,5),padding=(1,2)),nn.SiLU(),
                               nn.Conv2d(16,1,1))
        nn.init.zeros_(self.net[-1].weight)
        nn.init.constant_(self.net[-1].bias,-5.)

    def forward(self,features):
        return 1-.875*torch.sigmoid(self.net(features)[:,0])

def spectra(x):
    # Centered fixed window; total future of the local net is256+3*240=976
    # input samples. This is an offline hypothesis, not an added49ms claim.
    win=torch.sqrt(torch.hann_window(512,device=x.device))
    padded=F.pad(x,(256,512))
    frames=padded.unfold(-1,512,240)
    return torch.fft.rfft(frames*win,dim=-1)

def features(z):
    power=z.abs().square()
    energy=power.mean(-1)
    history=F.avg_pool1d(F.pad(energy[:,None],(19,0)),20,stride=1)[:,0]
    mag=torch.log1p(z.abs()/history.sqrt().clamp_min(1e-8)[...,None])
    cross=z[:,1:]*z[:,:-1].conj()
    unit=cross/cross.abs().clamp_min(1e-12)
    real=F.pad(unit.real,(0,0,1,0))
    imag=F.pad(unit.imag,(0,0,1,0))
    return torch.stack([mag,real,imag],1)

def synthesize_delta(z,mask,length):
    win=torch.sqrt(torch.hann_window(512,device=z.device))
    patches=torch.fft.irfft(z*(mask-1),n=512,dim=-1)*win
    frames=z.shape[1];size=512+(frames-1)*240
    num=F.fold(patches.transpose(1,2),output_size=(1,size),kernel_size=(1,512),stride=(1,240)).reshape(len(z),size)
    weights=win.square()[None,:,None].expand(1,512,frames)
    den=F.fold(weights,output_size=(1,size),kernel_size=(1,512),stride=(1,240)).reshape(1,size)
    return (num/den.clamp_min(1e-9))[:,256:256+length]
