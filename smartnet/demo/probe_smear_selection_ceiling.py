"""Apply fixed selection metrics to an oracle target with known separate noise.

The production mixture mask is retained. Only its known surviving mechanical
component is softened. This is unavailable to a real single-channel denoiser.
"""
import argparse
import hashlib
import json
from pathlib import Path
import sys
import numpy as np
import soundfile as sf
import torch
from component_smear_loss import component_target
from event_ratio_augmentation import event_regions
from attack_metrics import event_attack,median_attack
from wave_tail_loss import FineSynthesis
parser=argparse.ArgumentParser(description=__doc__)
parser.add_argument('--project-root',required=True);parser.add_argument('--checkpoint',required=True)
parser.add_argument('--output',required=True);args=parser.parse_args();sys.path.insert(0,args.project_root)
from smartnet.model import SmartNetConfig
from quiet_input_model import LevelConditionedSmartNet
torch.set_num_threads(2)
checkpoint=torch.load(args.checkpoint,map_location='cpu',weights_only=True)
model=LevelConditionedSmartNet(SmartNetConfig(**checkpoint['model_config'])).eval()
model.feature_max_gain=1.;model.load_state_dict(checkpoint['model'],strict=False)
repo=Path(__file__).resolve().parents[2];old=repo/'output/playwright/smart-mouse-finish-2026-10-05'
cases=json.loads((old/'user-paired/cases.json').read_text())['cases'];cache=old/'user-cache'
manifest=json.loads((cache/'frames.json').read_text())['cases'];counts={c['id']:c['frames'] for c in manifest}
synth=FineSynthesis();records=[]
def load(id,label,shape):return torch.from_numpy(np.fromfile(cache/f'{id}-{label}.f32',dtype='float32').reshape(shape))
def aligned(wave,length):return np.pad(wave[:length][304:],(0,304))[:length]
with torch.inference_mode():
    for case in cases:
        if case['kind']=='clean':continue
        voice,rate=sf.read(case['target'],dtype='float64');mixed,_=sf.read(case['input'],dtype='float64')
        if rate!=48000:raise ValueError('Unexpected source rate')
        regions=event_regions(mixed-voice);centers=[a+int(np.argmax(abs((mixed-voice)[a:b]))) for a,b in regions]
        centers=[at for at in centers if 48000<=at<len(voice)-2400]
        n=counts[case['id']];clean_id=case['id'].rsplit('mouse',1)[0]+'mouse0'
        long=load(case['id'],'long',(1,n,513,2));fine=load(case['id'],'fine',(1,n,2,257,2))
        clean=load(clean_id,'fine',(1,n*2,257,2))
        for attenuation in [0,15,30]:
            level=10**(-attenuation/20);h,p=model.initial_state(1);pieces=[]
            for at in range(0,n,96):
                output,h,p,_=model(long[:,at:at+96]*level,h,p,fine_spectrum=fine[:,at:at+96]*level)
                pieces.append(output)
            base=torch.cat(pieces,1);raw=fine.flatten(1,2)*level;clean_level=clean*level
            length=(raw.shape[1]-1)*240+512
            known=[[(a+304,min(length,b+304)) for a,b in regions]]
            goal,baseline,_,_,_,_,_=component_target(synth,base,raw,clean_level,raw-clean_level,known)
            previous=aligned(baseline[0].numpy(),len(voice));ideal=aligned(goal[0].numpy(),len(voice))
            before=median_attack(event_attack(previous,centers));after=median_attack(event_attack(ideal,centers))
            gains={key:before[key]-after[key] if before[key] is not None and after[key] is not None else None for key in before}
            production,_=sf.read(old/'user-default'/f"{case['id']}-{attenuation}.wav",dtype='float64')
            difference=abs(previous-aligned(production,len(voice)))
            parity=float(difference[48000:-480].max())
            if parity>2e-4:raise RuntimeError('Oracle base does not match production in the frozen usable crop '+str(parity))
            records.append({'case':case['id'],'attenuation':attenuation,'events':len(centers),'attackGains':gains,
                'productionBaseSteadyMaxAbsError':parity,'productionBaseFullMaxAbsError':float(difference.max()),
                'comparisonCrop':'Same frozen 1 s warmup and final 10 ms exclusion; streaming synthesis truncated before delay alignment.'})
        print(json.dumps({'case':case['id'],'finished':True}),flush=True)
gains={key:float(np.median([r['attackGains'][key] for r in records if r['attackGains'][key] is not None])) for key in ['prominenceDB','crestDB','onsetSlew']}
enough=sum([gains['prominenceDB']>=1,gains['crestDB']>=.5,gains['onsetSlew']>=.05])>=2
no_harm=gains['prominenceDB']>=-.25 and gains['crestDB']>=-.25 and gains['onsetSlew']>=-.025
result={'scope':'Oracle known-component correction on repeated development recordings, not a runtime model.',
    'attackSpecSHA256':hashlib.sha256((repo/'output/playwright/smart-next-2026-10-06/attack-metric-spec.json').read_bytes()).hexdigest(),
    'attackGains':gains,'oracleAttackScreenPassed':bool(enough and no_harm),'rows':records,
    'voiceComponentUnchangedByConstruction':True,'audibilityMeasured':False,'productionCandidate':False,
    'boundary':'This calibrates metric ceilings only. Failure does not accept any trained model, and success does not prove a feasible single-channel filter.'}
Path(args.output).write_text(json.dumps(result,indent=2),encoding='utf8');print(json.dumps({k:result[k] for k in ['attackGains','oracleAttackScreenPassed']}))
