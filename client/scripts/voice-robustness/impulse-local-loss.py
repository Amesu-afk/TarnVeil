"""Training-only sample-local objectives and paired clean-voice anchors."""
import torch
import torch.nn.functional as F

def support(noise):
    peak=noise.abs().amax(-1,keepdim=True).clamp_min(1e-8)
    active=(noise.abs()>.15*peak).to(noise.dtype)
    # A source impulse at t protects [-1,+10]ms of its known training support.
    return F.max_pool1d(F.pad(active[:,None],(480,48)),529,stride=1)[:,0]

def local_voice_error(correction,reference):
    n=(correction.shape[-1]//48)*48
    error=correction[:,:n].reshape(len(correction),-1,48).abs().amax(-1)
    voice=reference[:,:n].reshape(len(reference),-1,48).abs().amax(-1)
    floor=reference.abs().amax(-1,keepdim=True)*.001+1e-8
    values=torch.log1p((error/(voice+floor)/.02).square())
    return values.mean()+values.topk(max(1,values.shape[-1]//10),dim=-1).values.mean()

def impulse_error(error,noise,mask):
    n=(error.shape[-1]//48)*48
    blocks=(error[:,:n].abs()*mask[:,:n]).reshape(len(error),-1,48).amax(-1)
    selected=mask[:,:n].reshape(len(error),-1,48).amax(-1)
    scale=noise.abs().amax(-1,keepdim=True).clamp_min(1e-7)
    v=torch.log1p((blocks/scale/.03).square())
    return (v*selected).sum()/selected.sum().clamp_min(1)

def checks():
    n=torch.zeros(1,2400);n[0,1000]=.1;m=support(n)
    assert int(torch.nonzero(m[0])[0])==952 and int(torch.nonzero(m[0])[-1])==1480
    assert not support(torch.zeros_like(n)).count_nonzero()
    x=torch.ones(1,2400)*.01;delta=torch.zeros_like(x,requires_grad=True);delta.data[0,1000]=.001
    loss=local_voice_error(delta,x)+impulse_error(delta,n,m);loss.backward()
    assert torch.isfinite(delta.grad).all()and delta.grad[0,1000]>0
    return dict(trainingMaskBeforeSamples=48,trainingMaskAfterSamples=480,
                zeroNoiseHasNoImpulseLabel=True,finiteCorrectGradient=True,
                scope='Clean/noise components used only for training losses, never runtime inference.')
