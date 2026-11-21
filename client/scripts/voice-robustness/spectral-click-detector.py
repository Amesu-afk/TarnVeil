"""Raw-only spectral event classification with explicit 10ms output lookahead.

This is an isolated detector, not a filter or a production call component.
"""
import torch
from torch import nn
import torch.nn.functional as F

HOP=120
WINDOW=512
DELAY_FRAMES=4
BANDS=64

def features(raw):
    window=torch.hann_window(WINDOW,device=raw.device,dtype=raw.dtype)
    spectrum=torch.stft(F.pad(raw,(WINDOW-HOP,0)),WINDOW,HOP,WINDOW,window,center=False,return_complex=True)
    power=spectrum.abs().square().transpose(1,2)
    # Fixed linear-frequency bands. Only feature levels are normalized.
    edges=torch.linspace(0,257,BANDS+1,device=raw.device).long()
    basis=torch.zeros(BANDS,257,device=raw.device,dtype=raw.dtype)
    for i in range(BANDS):basis[i,edges[i]:edges[i+1]]=1./int(edges[i+1]-edges[i])
    band=F.linear(power,basis)
    broadband=band.mean(-1)
    rolling=F.avg_pool1d(F.pad(broadband[:,None],(39,0)),40,stride=1)[:,0]
    log_band=torch.log((band+rolling[...,None]*1e-5+1e-12)/(rolling[...,None]+1e-12)).clamp(-16,16)/4
    difference=log_band-F.pad(log_band[:,:-1],(0,0,1,0))
    local=torch.log((broadband+1e-12)/(rolling+1e-12)).clamp(-16,16)/4
    return torch.cat([log_band,difference,local[...,None]],-1)

class SpectralDetector(nn.Module):
    def __init__(self):
        super().__init__()
        self.input=nn.Linear(BANDS*2+1,64)
        self.memory=nn.GRU(64,64,batch_first=True)
        self.head=nn.Linear(64,1)
    def initial_state(self,batch=1,device='cpu'):return torch.zeros(1,batch,64,device=device)
    def forward(self,features,state):
        sequence,carried=self.memory(F.silu(self.input(features)),state)
        return self.head(sequence)[...,0],carried

def labels(noise):
    peak=noise.abs().amax(-1,keepdim=True).clamp_min(1e-8)
    active=(noise.abs()>.15*peak).to(noise.dtype)
    sample=F.max_pool1d(F.pad(active[:,None],(384,0)),385,stride=1)[:,0]
    frames=F.max_pool1d(sample[:,None],HOP,stride=HOP)[:,0]
    # At frame t the classifier predicts labels of t-4, using exactly10ms future.
    return F.pad(frames[:,:-DELAY_FRAMES],(DELAY_FRAMES,0))

def checks():
    torch.manual_seed(2026102303);model=SpectralDetector().eval()
    raw=torch.randn(1,480*20)*.01
    with torch.no_grad():
        x=features(raw);changed=raw.clone();changed[:,480*10:]*=-2
        assert torch.equal(x[:,:40],features(changed)[:,:40])
        full,state=model(x,model.initial_state());parts=[];carried=model.initial_state()
        for at in range(0,x.shape[1],4):
            y,carried=model(x[:,at:at+4],carried);parts.append(y)
        maximum=float((full-torch.cat(parts,1)).abs().max())
        assert maximum<1e-6
        quiet=features(raw*.001)
        # Tiny eps is deliberately retained; practical level invariance only.
        level_difference=float((x-quiet).abs().max())
    return dict(wholeVsFourFrameStepMaxDifference=maximum,rawFutureDoesNotChangePastFeatures=True,
                frameHopSamples=HOP,spectralWindowSamples=WINDOW,outputLookaheadSamples=HOP*DELAY_FRAMES,
                featureLevelScalingMaxDifference=level_difference,
                scope='Classifier only. Causal GRU; output source label delayed10ms. FFT and normalization runtime states are not yet implemented in browser.')
