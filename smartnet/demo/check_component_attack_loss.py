"""Attack objective directions, quiet scaling, energy and clean controls."""
import argparse
import json
from pathlib import Path
import numpy as np
import torch
from component_attack_loss import relative_attack_loss
from component_smear_loss import soften_component

parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--output',required=True)
args=parser.parse_args();torch.set_num_threads(2)
length=24032;time=np.arange(length)/48000
voice=.02*np.sin(2*np.pi*180*time);source=np.zeros(length);source[6000:6004]=[.2,-.06,.02,-.01]
goal,_,events,_=soften_component(source,source,voice,source_events=[(6000,6004)])
reference=torch.tensor(source,dtype=torch.float32)[None];goal=torch.tensor(goal)[None]
floor=torch.tensor([(voice**2).mean()*1e-6],dtype=torch.float32)
initial=reference.clone().requires_grad_();loss,parts=relative_attack_loss(initial,goal,reference,[events],floor)
loss.backward()
if not torch.isfinite(initial.grad).all() or not initial.grad.abs().max()>0:raise RuntimeError('No finite useful attack gradient')
step=.005*float(reference.abs().max())/float(initial.grad.abs().max())
after,_=relative_attack_loss(initial.detach()-step*initial.grad,goal,reference,[events],floor)
exact,_=relative_attack_loss(goal,goal,reference,[events],floor)
mute,mute_parts=relative_attack_loss(reference*0,goal,reference,[events],floor)
clean,_=relative_attack_loss(reference*0,reference*0,reference*0,[[]],floor)
if not float(after)<float(loss.detach()) or float(exact)>1e-10 or float(mute_parts['componentAttackEnergy'])<.9 or float(clean)!=0:
    raise RuntimeError('Attack direction, energy or neutral control failed')
quiet_errors=[]
for level in [.0316227766,.001]:
    quiet,_=relative_attack_loss(reference*level,goal*level,reference*level,[events],floor*level**2)
    error=abs(float(quiet)-float(loss.detach()));quiet_errors.append(error)
    if error>1e-4:raise RuntimeError('Quiet scaling changed the relative objective')
result={'passed':True,'initialLoss':float(loss.detach()),'afterDescentLoss':float(after),'targetLoss':float(exact),
    'mutedLoss':float(mute),'mutedEnergyPenalty':float(mute_parts['componentAttackEnergy']),'cleanLoss':float(clean),
    'quietScalingError':quiet_errors,'gradientFinite':True,
    'boundary':'Training-only mechanical-component objective; real mixed speech must pass separate quality guards'}
Path(args.output).write_text(json.dumps(result,indent=2),encoding='utf8');print(json.dumps(result))
