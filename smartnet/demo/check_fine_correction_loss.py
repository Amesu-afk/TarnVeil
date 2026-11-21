"""Check exact window correction, clean anchoring and finite gradients."""
import argparse
import json
from pathlib import Path
from types import SimpleNamespace
import torch
from component_smear_loss import component_target
from fine_correction_loss import fine_correction_loss
from wave_tail_loss import FineSynthesis

parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--output',required=True)
args=parser.parse_args();torch.set_num_threads(2);synth=FineSynthesis()
length=120*240+512;t=torch.arange(length)/48000
voice=.06*torch.sin(2*torch.pi*210*t);click=torch.zeros_like(voice);click[13000:13004]=torch.tensor([.15,-.05,.02,-.01])
def grid(wave):return torch.view_as_real(torch.fft.rfft(wave.unfold(-1,512,240)*synth.window))[None]
clean=grid(voice);noise=grid(click);raw=clean+noise
desired,baseline,_,_,_,_,_=component_target(synth,raw,raw,clean,noise)
needed=(baseline-desired).unfold(-1,512,240)*synth.window
local=torch.zeros_like(needed,requires_grad=True)
model=SimpleNamespace(time_refiner_config={'max_strength':1.5},correction_bound=torch.ones_like(local),
    correction_gain=torch.ones_like(local[..., :1]),local_correction_logits=local,localized_gate=False,correction_support=synth.window.ne(0).float())
loss,parts=fine_correction_loss(synth,model,raw,raw,clean,noise)
loss.backward()
if not torch.isfinite(local.grad).all() or not torch.count_nonzero(local.grad):raise RuntimeError('No useful finite gradient')
model.local_correction_logits=torch.atanh(needed/1.5)
exact,_=fine_correction_loss(synth,model,raw,raw,clean,noise)
model.local_correction_logits=torch.zeros_like(local)
control,_=fine_correction_loss(synth,model,clean,clean,clean,torch.zeros_like(clean))
if not .999<float(loss.detach())<1.001 or float(exact)>1e-10 or float(control)!=0:raise RuntimeError('Window target/neutral anchor mismatch')
result={'passed':True,'neutralEventError':float(loss.detach()),'exactCorrectionLoss':float(exact),
        'cleanNeutralLoss':float(control),'gradientFinite':True,'boundary':'Training loss contract, not quality acceptance'}
Path(args.output).write_text(json.dumps(result,indent=2),encoding='utf8');print(json.dumps(result))
