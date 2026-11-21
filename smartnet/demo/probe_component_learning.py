"""Training-only fixed-pair diagnosis for the frozen-core component target."""
import argparse
import json
from pathlib import Path
import sys
import time
import numpy as np
import torch
from capacity_common import load_probes,tensors
from component_smear_loss import component_smear_loss
from wave_tail_loss import FineSynthesis

parser=argparse.ArgumentParser(description=__doc__)
parser.add_argument('--project-root',required=True)
parser.add_argument('--checkpoint',required=True)
parser.add_argument('--probes',required=True)
parser.add_argument('--output',required=True)
parser.add_argument('--steps',type=int,default=1000)
parser.add_argument('--outside-weight',type=float,default=1000.)
parser.add_argument('--localization-weight',type=float,default=.2)
args=parser.parse_args();sys.path.insert(0,args.project_root)
from smartnet.model import SmartNetConfig
from time_refiner_model import TimeRefinerSmartNet

torch.set_num_threads(2);torch.manual_seed(20261119)
out=Path(args.output)
if out.exists():raise RuntimeError('Refusing overwrite')
out.mkdir(parents=True)
parent=torch.load(args.checkpoint,map_location='cpu',weights_only=True)
model=TimeRefinerSmartNet(SmartNetConfig(**parent['model_config']),channels=32,input_scale=16,
    history_frames=8,localized_gate=True,bound_history_decay=.8,auxiliary_context=True,
    refiner_feature_max_gain=32,wide_sample_context=True).cuda().eval()
loaded=model.load_state_dict(parent['model'],strict=False)
if loaded.unexpected_keys or any(not(k.startswith('refiner.') or k in {'ifft_basis','fft_basis','correction_support'}) for k in loaded.missing_keys):raise RuntimeError('Core mismatch')
model.feature_max_gain=1.
for name,parameter in model.named_parameters():parameter.requires_grad_(name.startswith('refiner.'))
manifest,rows=load_probes(args.probes);synth=FineSynthesis().cuda()
optimizer=torch.optim.Adam([p for p in model.parameters() if p.requires_grad],lr=.0005)

def loss_for(indices):
    long,fine,_,clean,_,levels=tensors(rows,indices)
    raw=fine.flatten(1,2);h,p=model.initial_state(len(indices),'cuda')
    output=model(long,h,p,fine_spectrum=fine)[0]
    return component_smear_loss(synth,output,model.base_enhanced.detach(),raw,clean,raw-clean,levels,
        model.local_click_logits,localizer_labels='change',outside_weight=args.outside_weight,localization_weight=args.localization_weight)

def evaluate():
    model.eval();records=[]
    with torch.no_grad():
        for i,row in enumerate(rows):
            loss,parts=loss_for([i])
            records.append({'id':row['id'],'attenuation':row['attenuation'],'control':row['control'],
                'loss':float(loss),**{k:float(v) for k,v in parts.items()}})
    return records

before=evaluate();history=[];rng=np.random.default_rng(20261119);order=np.arange(len(rows));start=time.monotonic()
for step in range(1,args.steps+1):
    if (step-1)%4==0:rng.shuffle(order)
    indices=order[((step-1)%4)*4:((step-1)%4+1)*4]
    model.refiner.train();loss,parts=loss_for(indices)
    if not torch.isfinite(loss):raise RuntimeError('Nonfinite loss')
    optimizer.zero_grad(set_to_none=True);loss.backward()
    torch.nn.utils.clip_grad_norm_(model.refiner.parameters(),5.)
    optimizer.step()
    if step%200==0:
        record={'step':step,'loss':float(loss.detach()),'seconds':time.monotonic()-start,**{k:float(v) for k,v in parts.items()}}
        history.append(record);print(json.dumps(record),flush=True)
after=evaluate();state=model.state_dict()
changed=[name for name,value in parent['model'].items() if not torch.equal(value,state[name].detach().cpu())]
if changed:raise RuntimeError('Frozen core changed')
result={'before':before,'after':after,'steps':args.steps,'history':history,'seconds':time.monotonic()-start,
    'outsideWeight':args.outside_weight,'localizationWeight':args.localization_weight,'frozenCoreChanged':changed,
    'scope':'Intentionally repeated training probes; no generalization or quality claim. No release weights saved.',
    'currentMixedRecordingUsed':False,'freshHoldoutUsed':False,'productionCandidate':False}
(out/'result.json').write_text(json.dumps(result,indent=2),encoding='utf8')
gains=[-10*np.log10(max(a['componentEventError'],1e-20)/b['componentEventError']) for a,b in zip(after,before) if not a['control']]
print(json.dumps({'fixedEventFitGainDB':gains,'seconds':result['seconds']}))
