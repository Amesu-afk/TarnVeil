"""Check exact-clean neutrality, overlap, finite gradients, silence and input scaling."""
import argparse
import json
from pathlib import Path
import torch
from wave_tail_loss import FineSynthesis
from click_projection_loss import click_projection_loss
parser=argparse.ArgumentParser(description=__doc__)
parser.add_argument('--output',required=True)
args=parser.parse_args()
torch.set_num_threads(2)
torch.manual_seed(20261026)
synth=FineSynthesis()
clean=torch.randn(2,80,257,2)*.1
noise=torch.randn_like(clean)*.03
raw=clean+noise
teacher=clean+noise*.03
candidate=(clean+noise*.1).clone().requires_grad_(True)
loss,_=click_projection_loss(synth,candidate,clean,raw,teacher,teacher,torch.ones(2))
loss.backward()
if not loss>0 or not torch.isfinite(candidate.grad).all() or not candidate.grad.abs().sum()>0:
    raise RuntimeError('Overlapping click error lacks a finite gradient')
perfect,_=click_projection_loss(synth,clean,clean,raw,teacher,teacher,torch.ones(2))
same_phase,_=click_projection_loss(synth,clean,clean,clean*1.5,clean*.5,clean*.5,torch.ones(2))
if float(perfect)!=0 or float(same_phase)!=0:
    raise RuntimeError('Exact clean output receives a false projection penalty')
factor=.0316227766
quiet,_=click_projection_loss(synth,candidate.detach()*factor,clean*factor,raw*factor,
    teacher*factor,teacher*factor,torch.ones(2)*factor)
scale_error=float(abs(quiet-loss.detach()))
if scale_error>2e-5:
    raise RuntimeError('Microphone attenuation changes the projection objective')
zero=torch.zeros_like(clean,requires_grad=True)
silence,_=click_projection_loss(synth,zero,zero.detach(),zero.detach(),zero.detach(),zero.detach(),torch.ones(2))
silence.backward()
if float(silence.detach())!=0 or not torch.isfinite(zero.grad).all():
    raise RuntimeError('Silent projection objective invalid')
result={'passed':True,'exactCleanLoss':float(perfect),'samePhaseExactCleanLoss':float(same_phase),
        'overlapGradientFinite':True,'silentGradientFinite':True,'attenuationMaxDifference':scale_error,
        'notUniqueNonlinearNoiseSeparation':True}
Path(args.output).write_text(json.dumps(result,indent=2),encoding='utf8')
print(json.dumps(result))
