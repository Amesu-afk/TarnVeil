"""Check causal state and silent-input behavior of the optional history bound."""
import argparse
import json
from pathlib import Path
import sys
import torch
from capacity_common import load_probes
from wave_tail_loss import FineSynthesis

parser=argparse.ArgumentParser(description=__doc__)
parser.add_argument('--project-root',required=True)
parser.add_argument('--checkpoint',required=True)
parser.add_argument('--probes',required=True)
parser.add_argument('--output',required=True)
args=parser.parse_args()
sys.path.insert(0,str(Path(args.project_root).resolve()))
from smartnet.model import SmartNetConfig
from quiet_input_model import create_conditioned_model,apply_feature_config
from time_refiner_model import TimeRefinerSmartNet

torch.set_num_threads(2);torch.manual_seed(20261117)
checkpoint=torch.load(args.checkpoint,map_location='cpu',weights_only=True)
config=SmartNetConfig(**checkpoint['model_config'])
base=create_conditioned_model(config,checkpoint).eval();apply_feature_config(base,checkpoint);base.load_state_dict(checkpoint['model'])
models=[]
for decay in [0.,.8]:
    model=TimeRefinerSmartNet(config,channels=32,max_strength=1.5,input_scale=16.,history_frames=8,bound_history_decay=decay).eval()
    model.load_state_dict(checkpoint['model'],strict=False);apply_feature_config(model,checkpoint);models.append(model)
_,rows=load_probes(args.probes,'cpu');checks=[]
with torch.inference_mode():
    for level in [0,30]:
        row=next(r for r in rows if r['id']=='fixed-2' and not r['control'] and r['attenuation']==level)
        long,fine=row['long'][None],row['fine'][None]
        h,p=base.initial_state(1);original=base(long,h,p,fine_spectrum=fine)[0]
        for model in models:
            h,p=model.initial_state(1);neutral=model(long,h,p,fine_spectrum=fine)[0]
            if not torch.equal(neutral,original):raise RuntimeError('Neutral refiner changed V5')
        # A nonzero test bias forces the correction branch to exercise its bound.
        for model in models:model.refiner[-1].bias.fill_(.3)
        old,new=models
        h,p=old.initial_state(1);old_y=old(long,h,p,fine_spectrum=fine)[0]
        h,p=new.initial_state(1);full,h_full,p_full,_=new(long,h,p,fine_spectrum=fine)
        pieces=[];h,p=new.initial_state(1)
        for at in range(long.shape[1]):
            y,h,p,_=new(long[:,at:at+1],h,p,fine_spectrum=fine[:,at:at+1]);pieces.append(y)
        stream=torch.cat(pieces,1)
        stream_error=float((stream-full).abs().max())
        stream_wave_error=float((FineSynthesis()(stream)-FineSynthesis()(full))[:,960:-720].abs().max())
        state_error=float((h-h_full).abs().max())
        h,p=new.initial_state(1);prefix=new(long[:,:75],h,p,fine_spectrum=fine[:,:75])[0]
        prefix_error=float((prefix-full[:,:150]).abs().max())
        silent_frames=fine.flatten(1,2).abs().amax((-1,-2))==0
        tail_frames=silent_frames.clone();tail_frames[:,:150]=False;tail_frames[:,175:]=False
        tail_available=float(full[tail_frames].abs().max())
        old_tail=float(old_y[tail_frames].abs().max())
        after_clear=float(full[:,200:].abs().max())
        h,p=new.initial_state(1);silent=new(long[:,:12]*0,h,p,fine_spectrum=fine[:,:12]*0)[0]
        reset_silence=float(silent.abs().max())
        print(json.dumps({'diagnosticLevel':level,'streamError':stream_error,'stateError':state_error,
                          'prefixError':prefix_error,'oldTail':old_tail,'newTail':tail_available,
                          'afterClear':after_clear,'resetSilence':reset_silence}),flush=True)
        if stream_error>2e-4 or stream_wave_error>3e-6 or state_error>2e-5 or prefix_error>2e-5 or after_clear!=0 or reset_silence!=0:
            raise RuntimeError('History bound contract failed')
        if old_tail!=0 or tail_available<=0:raise RuntimeError('History bound did not extend synthesis support')
        checks.append({'attenuationDB':level,'neutralBitExact':True,'streamError':stream_error,'streamWaveError':stream_wave_error,
                       'hiddenError':state_error,'futurePrefixError':prefix_error,
                       'oldZeroInputTailMaximum':old_tail,'historyZeroInputTailMaximum':tail_available,
                       'afterPastStateClearsMaximum':after_clear,'resetSilenceMaximum':reset_silence,
                       'hiddenShape':list(h_full.shape),'additionalFutureFrames':0})
        for model in models:model.refiner[-1].bias.zero_()
Path(args.output).write_text(json.dumps({'passed':True,'checks':checks,
    'boundary':'Synthetic forced-correction contract check, not quality validation'},indent=2),encoding='utf8')
print(json.dumps({'passed':True,'checks':checks}))
