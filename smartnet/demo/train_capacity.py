"""Fixed-pair overfit: distinguish target learnability from guarded training."""
import argparse
import hashlib
import json
from pathlib import Path
import sys
import time
import numpy as np
import torch
from capacity_common import load_probes,tensors,capacity_loss,metrics
from wave_tail_loss import FineSynthesis

parser=argparse.ArgumentParser(description=__doc__)
parser.add_argument('--project-root',required=True)
parser.add_argument('--checkpoint',required=True)
parser.add_argument('--probes',required=True)
parser.add_argument('--output',required=True)
parser.add_argument('--kind',choices=['mask','refiner','history-refiner','joint-history'],required=True)
parser.add_argument('--steps',type=int,default=2000)
parser.add_argument('--learning-rate',type=float,default=.0003)
args=parser.parse_args()
sys.path.insert(0,str(Path(args.project_root).resolve()))
from smartnet.model import SmartNetConfig
from quiet_input_model import apply_feature_config,create_conditioned_model
from time_refiner_model import TimeRefinerSmartNet

torch.set_num_threads(2);torch.manual_seed(20261117)
out=Path(args.output);out.mkdir(parents=True,exist_ok=True)
if (out/'result.json').exists():raise RuntimeError('Refusing to replace a completed run')
manifest,rows=load_probes(args.probes)
checkpoint=torch.load(args.checkpoint,map_location='cpu',weights_only=True)
config=SmartNetConfig(**checkpoint['model_config'])
if args.kind=='mask':
    model=create_conditioned_model(config,checkpoint).cuda().train()
    model.load_state_dict(checkpoint['model'])
else:
    model=TimeRefinerSmartNet(config,channels=32,max_strength=1.5,input_scale=16.,history_frames=8,
                            bound_history_decay=.8 if args.kind in {'history-refiner','joint-history'} else 0.).cuda()
    missing=model.load_state_dict(checkpoint['model'],strict=False).missing_keys
    if any(not (k.startswith('refiner.') or k in {'ifft_basis','fft_basis','correction_support'}) for k in missing):
        raise RuntimeError('Unexpected missing core parameter')
    for name,parameter in model.named_parameters():parameter.requires_grad_(args.kind=='joint-history' or name.startswith('refiner.'))
    model.eval();model.refiner.train()
apply_feature_config(model,checkpoint)
synth=FineSynthesis().cuda()
optimizer=torch.optim.Adam([p for p in model.parameters() if p.requires_grad],lr=args.learning_rate)
before=[]
with torch.inference_mode():
    model.eval()
    for row in rows:
        h,p=model.initial_state(1,'cuda')
        y=model(row['long'][None],h,p,fine_spectrum=row['fine'][None])[0]
        before.append(metrics(synth,y[0],row))
start=time.monotonic();history=[];rng=np.random.default_rng(20261117);order=np.arange(len(rows))
trainable=sum(p.numel() for p in model.parameters() if p.requires_grad)
print(json.dumps({'kind':args.kind,'trainingRows':len(rows),'trainableParameters':trainable}),flush=True)
for step in range(1,args.steps+1):
    if (step-1)%4==0:rng.shuffle(order)
    ids=order[((step-1)%4)*4:((step-1)%4+1)*4]
    long,fine,target,clean,event,levels=tensors(rows,ids)
    model.train() if args.kind in {'mask','joint-history'} else model.refiner.train()
    h,p=model.initial_state(len(ids),'cuda')
    enhanced=model(long,h,p,fine_spectrum=fine)[0]
    loss,parts=capacity_loss(synth,enhanced,target,fine.flatten(1,2),event)
    if not torch.isfinite(loss):raise RuntimeError('Non-finite capacity loss')
    optimizer.zero_grad(set_to_none=True);loss.backward()
    torch.nn.utils.clip_grad_norm_([p for p in model.parameters() if p.requires_grad],5.)
    optimizer.step()
    if step%100==0:
        record={'step':step,'loss':float(loss.detach()),'seconds':time.monotonic()-start}
        history.append(record);print(json.dumps(record),flush=True)
    if step in {500,1000,args.steps}:
        model.eval();scores=[]
        with torch.inference_mode():
            for row in rows:
                h,p=model.initial_state(1,'cuda')
                y=model(row['long'][None],h,p,fine_spectrum=row['fine'][None])[0]
                scores.append(metrics(synth,y[0],row))
                y[0].detach().cpu().numpy().astype('float32').tofile(out/f"{row['id']}-{'clean' if row['control'] else 'click'}-level-{row['attenuation']}-step-{step}.f32")
        state={key:value.detach().cpu() for key,value in model.state_dict().items()}
        torch.save({'model_config':config.to_dict(),'model':state,'conditioning':'held-level',
                    'feature_gain':checkpoint['feature_gain'],'time_refiner':getattr(model,'time_refiner_config',None),
                    'step':step,'parent':args.checkpoint,'production_candidate':False,
                    'scope':'Fixed training probes only; no generalization claim'},out/f'capacity-{step}.pt')
        (out/f'metrics-{step}.json').write_text(json.dumps(scores,indent=2),encoding='utf8')
        print(json.dumps({'evaluatedStep':step,'eventImprovementDB':[r['eventFitImprovementVsUnprocessedDB'] for r in scores if not r['control']]}),flush=True)
if args.kind in {'refiner','history-refiner'}:
    changed=[name for name,value in checkpoint['model'].items() if not torch.equal(value,state[name])]
    if changed:raise RuntimeError('Frozen V5 core changed: '+str(changed))
else:changed=None
result={'scope':'Intentionally overfit training-only capability test, not production-quality validation.',
        'kind':args.kind,'rows':len(rows),'steps':args.steps,'learningRate':args.learning_rate,
        'trainableParameters':trainable,'before':before,'after':scores,'history':history,
        'seconds':time.monotonic()-start,'frozenCoreChanged':changed,
        'trainingManifestSHA256':hashlib.sha256((Path(args.probes)/'manifest.json').read_bytes()).hexdigest(),
        'productionCandidate':False}
(out/'result.json').write_text(json.dumps(result,indent=2),encoding='utf8')
print(json.dumps({'completed':True,'seconds':result['seconds']}),flush=True)
