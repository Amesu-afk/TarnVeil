"""Compare source-aware optimization proxies on reused training ability probes.

This diagnostic is neither fresh holdout nor an audibility measurement. It helps
distinguish a changed training objective from a changed actual mixed output.
"""
import argparse
import json
from pathlib import Path
import sys
import numpy as np
import torch
from capacity_common import load_probes,tensors
from component_smear_loss import component_target
from component_attack_loss import relative_attack_loss,surviving_click_wave
from wave_tail_loss import FineSynthesis

parser=argparse.ArgumentParser(description=__doc__)
parser.add_argument('--project-root',required=True)
parser.add_argument('--probes',required=True)
parser.add_argument('--checkpoints',nargs='+',required=True,help='NAME=PATH')
parser.add_argument('--output',required=True)
args=parser.parse_args();sys.path.insert(0,args.project_root)
from smartnet.model import SmartNetConfig
from quiet_input_model import create_conditioned_model,apply_feature_config
torch.set_num_threads(2)
torch.backends.cuda.matmul.allow_tf32=False;torch.backends.cudnn.allow_tf32=False
manifest,rows=load_probes(args.probes);synth=FineSynthesis().cuda();models=[]
for declared in args.checkpoints:
    name,path=declared.split('=',1);checkpoint=torch.load(path,map_location='cpu',weights_only=True)
    model=create_conditioned_model(SmartNetConfig(**checkpoint['model_config']),checkpoint).cuda().eval()
    apply_feature_config(model,checkpoint);model.load_state_dict(checkpoint['model']);records=[]
    with torch.inference_mode():
        for i,row in enumerate(rows):
            long,fine,_,clean,_,levels=tensors(rows,[i]);raw=fine.flatten(1,2)
            h,p=model.initial_state(1,'cuda');enhanced=model(long,h,p,fine_spectrum=fine)[0]
            goal,base,voice,active,events,_,_=component_target(synth,model.base_enhanced,raw,clean,raw-clean)
            output=synth(enhanced);passed=surviving_click_wave(synth,model.base_enhanced,raw,raw-clean)
            floor=(voice[:,1920:-512].square().mean(1)+.01*base[:,1920:-512].square().mean(1)).clamp_min(1e-20)*1e-6
            loss,parts=relative_attack_loss(passed+output-base,passed+goal-base,passed,events,floor)
            before,_=relative_attack_loss(passed,passed+goal-base,passed,events,floor)
            selected=active[:,1920:-512];delta=(goal-base)[:,1920:-512]
            baseline_error=(delta.square()*selected).sum()
            event_error=((output-goal)[:,1920:-512].square()*selected).sum()
            fit=-10*torch.log10(event_error.clamp_min(1e-30)/baseline_error.clamp_min(1e-30)) if not row['control'] else None
            change=(output-base)[:,1920:-512]
            outside=~selected
            relative_outside=(change.square()*outside).sum()/outside.sum().clamp_min(1)/(floor[0]*1e6)
            records.append({'id':row['id'],'attenuation':row['attenuation'],'cleanControl':row['control'],
                'attackLoss':float(loss),'baseAttackLoss':float(before),**{k:float(v) for k,v in parts.items()},
                'goalFitGainDB':float(fit) if fit is not None else None,'outsideRelativeChange':float(relative_outside)})
    noisy=[r for r in records if not r['cleanControl']]
    models.append({'name':name,'checkpoint':path,'rows':records,
        'medianGoalFitGainDB':float(np.median([r['goalFitGainDB'] for r in noisy])),
        'medianAttackLossReduction':float(np.median([r['baseAttackLoss']-r['attackLoss'] for r in noisy]))})
result={'scope':manifest['scope'],'sourceAwareProxyOnly':True,'freshHoldout':False,'audibilityMeasured':False,'models':models}
Path(args.output).write_text(json.dumps(result,indent=2),encoding='utf8')
print(json.dumps([{k:m[k] for k in ['name','medianGoalFitGainDB','medianAttackLossReduction']} for m in models]))
