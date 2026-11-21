"""Direct paired-target supervision; voice protection is checked after training."""
import torch
import torch.nn.functional as F


def smear_direct_loss(synth,enhanced,clean,desired,raw,levels,warmup_samples=1920):
    output,voice,target,mixed=[synth(value)[:,warmup_samples:-512] for value in [enhanced,clean,desired,raw]]
    # Noise is known in training. The inference model receives only the mixture.
    noise=(mixed-voice).square()
    hot=F.avg_pool1d(noise[:,None],96,stride=48,padding=48)[:,0]
    hot=(hot>hot.amax(1,keepdim=True)*.02)&(hot>(.0002*levels[:,None]).square())
    coarse=F.max_pool1d(F.pad(hot.float()[:,None],(30,0)),31,stride=1)[:,0].bool()
    event=coarse.repeat_interleave(48,dim=1)[:,:noise.shape[1]]
    count=event.sum(1).clamp_min(1)
    scene=voice.square().mean(1).clamp_min(1e-20)
    correction_scale=((mixed-target).square()*event).sum(1)/count
    correction_scale=torch.maximum(correction_scale,scene*1e-6).clamp_min(1e-20)
    error=(output-target).square()
    event_error=(error*event).sum(1)/count/correction_scale
    outside_error=(error*~event).sum(1)/(~event).sum(1).clamp_min(1)/scene
    gain=(output*voice).sum(1)/voice.square().sum(1).clamp_min(1e-20)
    gain_error=(gain-1).square()*(voice.square().sum(1)>1e-20)
    loss=(event_error+10*outside_error+12*gain_error).mean()
    return loss,{'smearDirectEvents':event_error.mean().detach(),
                 'smearDirectOutside':outside_error.mean().detach(),
                 'smearDirectGain':gain_error.mean().detach()}
