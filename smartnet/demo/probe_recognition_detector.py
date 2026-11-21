"""Dependent development diagnostic for the required component correction."""
import argparse
import json
from pathlib import Path
import sys
import numpy as np
import soundfile as sf
import torch
from component_smear_loss import component_target,component_labels
from wave_tail_loss import FineSynthesis
parser=argparse.ArgumentParser(description=__doc__)
parser.add_argument('--project-root',required=True)
parser.add_argument('--root')
parser.add_argument('--modes',nargs='+')
parser.add_argument('--checkpoints',nargs='+')
parser.add_argument('--step',type=int,default=2000)
parser.add_argument('--label-mode',choices=['change','event-change','source-attack'],default='change')
parser.add_argument('--output',required=True)
args=parser.parse_args();sys.path.insert(0,args.project_root)
if bool(args.checkpoints)==bool(args.root and args.modes):parser.error('Use explicit checkpoints or root and modes')
from smartnet.model import SmartNetConfig
from quiet_input_model import create_conditioned_model,apply_feature_config
repo=Path(__file__).resolve().parents[2];old=repo/'output/playwright/smart-mouse-finish-2026-10-05'
cache=old/'user-cache';cases=json.loads((old/'user-paired/cases.json').read_text())['cases']
frames={r['id']:r['frames'] for r in json.loads((cache/'frames.json').read_text())['cases']}
torch.set_num_threads(2);synth=FineSynthesis().cuda();models=[]
def auc(values,labels):
    positive=int(labels.sum());negative=len(labels)-positive
    if not positive or not negative:return None
    _,inverse,counts=np.unique(values,return_inverse=True,return_counts=True)
    pos=np.bincount(inverse,weights=labels,minlength=len(counts));neg=counts-pos
    return float(np.sum(pos*(np.cumsum(neg)-neg+.5*neg))/(positive*negative))
paths=[Path(p) for p in args.checkpoints] if args.checkpoints else [Path(args.root)/mode/f'balanced-{args.step}.pt' for mode in args.modes]
for path in paths:
    mode=path.parent.name
    checkpoint=torch.load(path,map_location='cpu',weights_only=True)
    model=create_conditioned_model(SmartNetConfig(**checkpoint['model_config']),checkpoint).cuda().eval()
    apply_feature_config(model,checkpoint);model.load_state_dict(checkpoint['model']);rows=[]
    with torch.inference_mode():
        for case in cases:
            ident=case['id'];count=frames[ident];clean_id=ident.rsplit('-',1)[0]+'-mouse0'
            target,_=sf.read(case['target'],dtype='float32')
            clean_case=next(r for r in cases if r['id']==clean_id)
            clean_input,_=sf.read(clean_case['input'],dtype='float32')
            if not np.array_equal(target,clean_input):raise RuntimeError('Clean counterfactual differs')
            x=torch.from_numpy(np.fromfile(cache/f'{ident}-long.f32','float32').reshape(1,count,513,2)).cuda()
            raw=torch.from_numpy(np.fromfile(cache/f'{ident}-fine.f32','float32').reshape(1,count,2,257,2)).cuda()
            clean=torch.from_numpy(np.fromfile(cache/f'{clean_id}-fine.f32','float32').reshape(1,count*2,257,2)).cuda()
            for attenuation in [0,15,30]:
                level=10**(-attenuation/20);h,p=model.initial_state(1,'cuda');gates=[];aux=[];bases=[]
                for at in range(0,count,96):
                    _,h,p,logits=model(x[:,at:at+96]*level,h,p,fine_spectrum=raw[:,at:at+96]*level)
                    gates.append(torch.sigmoid(model.local_click_logits));bases.append(model.base_enhanced)
                    aux.append(torch.sigmoid(logits[...,1]).repeat_interleave(2,1)[...,None].expand(-1,-1,512))
                base=torch.cat(bases,1);grid=raw.flatten(1,2)*level;voice_grid=clean*level;click=grid-voice_grid
                desired,baseline,_,active,scene_events,_,_=component_target(synth,base,grid,voice_grid,click)
                labels=component_labels(desired,baseline,active,torch.ones(1,device='cuda')*level,scene_events,args.label_mode)[0]
                labels=labels.unfold(0,512,240)[200:-2,16:-16].flatten().cpu().numpy()
                local=torch.cat(gates,1)[0,200:-2,16:-16].flatten().cpu().numpy()
                transient=torch.cat(aux,1)[0,200:-2,16:-16].flatten().cpu().numpy()
                rows.append({'case':ident,'attenuation':attenuation,'kind':case['kind'],'positiveFraction':float(labels.mean()),
                    'localizerAUC':auc(local,labels),'frozenTransientAUC':auc(transient,labels),
                    'gateOnRequiredChange':float(local[labels].mean()) if labels.any() else None,
                    'gateOutsideRequiredChange':float(local[~labels].mean()),
                    'recallAtHalf':float((local[labels]>.5).mean()) if labels.any() else None,
                    'falsePositiveRateAtHalf':float((local[~labels]>.5).mean())})
    summary={'mode':mode,'checkpoint':str(path),'labelMode':args.label_mode,'rows':rows,'medianLocalizerAUC':float(np.median([r['localizerAUC'] for r in rows if r['localizerAUC'] is not None])),
        'medianFrozenTransientAUC':float(np.median([r['frozenTransientAUC'] for r in rows if r['frozenTransientAUC'] is not None]))}
    models.append(summary);print(json.dumps({k:v for k,v in summary.items() if k!='rows'}),flush=True)
result={'models':models,'scope':'Dependent old paired development recordings; required-change labels, not pure event insertion labels.',
    'labelMode':args.label_mode,'aucUsesExactTiedRanks':True,'independentSamples':False,'audibilityMeasured':False,'productionCandidate':False}
Path(args.output).write_text(json.dumps(result,indent=2),encoding='utf8')
