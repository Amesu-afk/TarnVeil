"""Training-only upper bound: use the known desired correction, never inference."""
import argparse
import json
from pathlib import Path
import sys
import torch
import torch.nn.functional as F
from capacity_common import load_probes,tensors
from component_smear_loss import component_target,component_smear_loss
from wave_tail_loss import FineSynthesis

parser=argparse.ArgumentParser(description=__doc__)
parser.add_argument('--project-root',required=True);parser.add_argument('--checkpoint',required=True)
parser.add_argument('--probes',required=True);parser.add_argument('--output',required=True)
args=parser.parse_args();sys.path.insert(0,args.project_root)
from smartnet.model import SmartNetConfig
from quiet_input_model import create_conditioned_model,apply_feature_config

torch.set_num_threads(2)
source=torch.load(args.checkpoint,map_location='cpu',weights_only=True)
model=apply_feature_config(create_conditioned_model(SmartNetConfig(**source['model_config']),source),source).eval()
model.load_state_dict(source['model']);_,rows=load_probes(args.probes,device='cpu');synth=FineSynthesis()
records=[]
with torch.inference_mode():
    for i,row in enumerate(rows):
        long,fine,_,clean,_,levels=tensors(rows,[i]);raw=fine.flatten(1,2)
        h,p=model.initial_state(1);learned=model(long,h,p,fine_spectrum=fine)[0];base=model.base_enhanced
        desired,baseline,_,_,_,_,_=component_target(synth,base,raw,clean,raw-clean)
        ideal=(baseline-desired).unfold(-1,512,240)*synth.window
        config=model.time_refiner_config
        gain=(model.feature_target/model.held_input_level.clamp_min(1e-6)).clamp(1.,config['refiner_feature_max_gain'])
        gain=gain.repeat_interleave(2,1)[...,None]
        before=F.linear(raw.flatten(-2),model.ifft_basis)*gain
        energy=F.avg_pool1d(before.reshape(-1,1,512).square(),9,stride=1,padding=4).reshape_as(before)
        if config['bound_history_decay']:
            frames=before.square().mean(-1);tail=frames.clone()
            for lag in range(1,config['history_frames']+1):
                tail[:,lag:]=torch.maximum(tail[:,lag:],frames[:,:-lag]*config['bound_history_decay']**(2*lag))
            energy=torch.maximum(energy,tail[...,None])
        bound=torch.where(energy>0,energy.clamp_min(1e-12).sqrt(),torch.zeros_like(energy))
        bound=config['max_strength']*bound/gain*model.correction_support
        gate=torch.sigmoid(model.local_click_logits)
        values={'learned':learned}
        for label,cap in [('knownTargetUnbounded',None),('knownTargetBound',bound),('knownTargetBoundAndLearnedGate',bound*gate)]:
            correction=ideal if cap is None else torch.maximum(torch.minimum(ideal,cap),-cap)
            delta=F.linear(correction,model.fft_basis).reshape_as(base)
            projected=base-delta
            projected[:,:2]=base[:,:2]
            values[label]=projected
        scores={}
        for label,output in values.items():
            _,parts=component_smear_loss(synth,output,base,raw,clean,raw-clean,levels,event_normalization='event')
            scores[label]={k:float(v) for k,v in parts.items() if k in {'componentEventError','componentOutsideChange'}}
        records.append({'id':row['id'],'attenuation':row['attenuation'],'control':row['control'],'scores':scores})
result={'rows':records,'scope':'Uses the exact desired waveform from separated training sources. This is a representability ceiling, not a working filter.',
        'productionCandidate':False,'audibilityMeasured':False}
Path(args.output).write_text(json.dumps(result,indent=2),encoding='utf8')
print(json.dumps({'noisyRows':[r for r in records if not r['control']]}))
