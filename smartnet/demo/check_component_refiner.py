"""Source conservation, legacy compatibility, causal state and quiet targets."""
import argparse
import importlib.util
import json
from pathlib import Path
import sys
import numpy as np
import torch
from capacity_common import load_probes
from component_smear_loss import soften_component,component_smear_loss
from wave_tail_loss import FineSynthesis
parser=argparse.ArgumentParser()
parser.add_argument('--project-root',required=True);parser.add_argument('--checkpoint',required=True)
parser.add_argument('--probes',required=True);parser.add_argument('--output',required=True)
args=parser.parse_args();sys.path.insert(0,args.project_root)
from smartnet.model import SmartNetConfig,TarnVeilSmartNet
from time_refiner_model import TimeRefinerSmartNet
from quiet_input_model import create_conditioned_model,apply_feature_config
torch.set_num_threads(2);torch.manual_seed(20261118)
checkpoint=torch.load(args.checkpoint,map_location='cpu',weights_only=True)
config=SmartNetConfig(**checkpoint['model_config'])
_,rows=load_probes(args.probes,'cpu');synth=FineSynthesis();checks=[]
native=TarnVeilSmartNet(config).eval();native.load_state_dict(checkpoint['model'])
for context,wide,onset,onset_gain in [(False,False,False,1.),(True,False,False,1.),(True,True,False,1.),(True,True,True,1.),(True,True,True,0.)]:
    model=TimeRefinerSmartNet(config,channels=32,input_scale=16,history_frames=8,
           localized_gate=True,bound_history_decay=.8,auxiliary_context=context,refiner_feature_max_gain=32.,wide_sample_context=wide,onset_feature_context=onset,onset_feature_gain=onset_gain).eval()
    model.load_state_dict(checkpoint['model'],strict=False);model.feature_max_gain=1.
    for parameter in model.parameters():parameter.requires_grad_(False)
    for parameter in model.refiner.parameters():parameter.requires_grad_(True)
    with torch.no_grad():
        for attenuation in [0,30]:
            row=next(r for r in rows if r['id']=='fixed-2' and not r['control'] and r['attenuation']==attenuation)
            x,f=row['long'][None],row['fine'][None]
            h,p=model.initial_state(1);neutral=model(x,h,p,fine_spectrum=f)[0]
            hn,pn=native.initial_state(1);original=native(x,hn,pn,fine_spectrum=f)[0]
            base_error=float((neutral[:,2:]-original[:,2:]).abs().max())
            if base_error>3e-6:raise RuntimeError('Native production core changed')
            model.refiner[-1].bias[-1]=.3
            h,p=model.initial_state(1);full,hf,pf,_=model(x,h,p,fine_spectrum=f)
            h,p=model.initial_state(1);stream=[]
            for at in range(x.shape[1]):
                y,h,p,_=model(x[:,at:at+1],h,p,fine_spectrum=f[:,at:at+1]);stream.append(y)
            stream=torch.cat(stream,1)
            grid_error=float((stream-full).abs().max());wave_error=float((synth(stream)-synth(full))[:,960:-720].abs().max())
            h,p=model.initial_state(1);prefix=model(x[:,:75],h,p,fine_spectrum=f[:,:75])[0]
            future_error=float((prefix-full[:,:150]).abs().max())
            h,p=model.initial_state(1);zero=model(x[:,:12]*0,h,p,fine_spectrum=f[:,:12]*0)[0]
            if grid_error>2e-4 or wave_error>3e-6 or future_error>2e-5 or float(zero.abs().max())!=0 or float(full[:,200:].abs().max())!=0:
                raise RuntimeError('Causality/reset contract failed')
            if onset and onset_gain==0 and float(hf[0,:,model.base_hidden_size:].reshape(1,model.feature_channels,8,512)[:,-2:].abs().max())!=0:
                raise RuntimeError('Disabled onset features entered history')
            checks.append({'auxiliaryContext':context,'wideSampleContext':wide,'onsetFeatureContext':onset,'onsetFeatureGain':onset_gain,'attenuation':attenuation,'nativeBaseErrorAfterStartup':base_error,
                           'streamGridError':grid_error,'streamWaveError':wave_error,'futurePrefixError':future_error,
                           'resetAndClearedSilenceExactZero':True,'hiddenShape':list(hf.shape)})
            model.refiner[-1].bias[-1]=0
    row=next(r for r in rows if r['id']=='fixed-0' and not r['control'] and r['attenuation']==0)
    h,p=model.initial_state(1);output=model(row['long'][None],h,p,fine_spectrum=row['fine'][None])[0]
    raw=row['fine'].flatten(0,1)[None];clean=row['clean'][None];click=raw-clean
    for label_mode in ['support','change']:
        model.zero_grad(set_to_none=True)
        loss,parts=component_smear_loss(synth,output,model.base_enhanced.detach(),raw,clean,click,torch.ones(1),model.local_click_logits,localizer_labels=label_mode)
        loss.backward(retain_graph=label_mode=='support')
        if not torch.isfinite(loss) or any(v.grad is not None and not torch.isfinite(v.grad).all() for v in model.parameters()):raise RuntimeError('Nonfinite gradient')
        if any(v.grad is not None for k,v in model.named_parameters() if not k.startswith('refiner.')):raise RuntimeError('Frozen core received gradient')
        if not any(v.grad is not None and v.grad.abs().max()>0 for v in model.refiner.parameters()):raise RuntimeError('Correction does not learn')
        fraction=float(parts['componentPositiveFraction'])
        if not 0<fraction<1:raise RuntimeError('Degenerate localizer labels')
        checks.append({'auxiliaryContext':context,'wideSampleContext':wide,'onsetFeatureContext':onset,'onsetFeatureGain':onset_gain,'localizerLabels':label_mode,'positiveFraction':fraction,'gradientFinite':True})

# Compatibility with the last saved four-channel implementation.
old_path=Path('E:/TarnVeil_GTCRN_Training/experiments/smartnet-prod-2026-10-06/capacity/source-general-direct/time_refiner_model.py')
spec=importlib.util.spec_from_file_location('previous_time_refiner',old_path);old=importlib.util.module_from_spec(spec);spec.loader.exec_module(old)
previous=torch.load('E:/TarnVeil_GTCRN_Training/experiments/smartnet-prod-2026-10-06/capacity/general-direct-history/balanced-2000.pt',map_location='cpu',weights_only=True)
previous_model=old.TimeRefinerSmartNet(config,**previous['time_refiner']).eval();previous_model.load_state_dict(previous['model']);apply_feature_config(previous_model,previous)
current_model=create_conditioned_model(config,previous).eval();current_model.load_state_dict(previous['model']);apply_feature_config(current_model,previous)
with torch.no_grad():
    h,p=previous_model.initial_state(1);before=previous_model(row['long'][None],h,p,fine_spectrum=row['fine'][None])
    h,p=current_model.initial_state(1);after=current_model(row['long'][None],h,p,fine_spectrum=row['fine'][None])
    if not all(torch.equal(a,b) for a,b in zip(before,after)):raise RuntimeError('Default behavior is not bit-exact with prior source')

# The decomposition must conserve the actual masked mixture, including phase.
with torch.no_grad():
    x=torch.view_as_complex(raw.contiguous());base=before[0]
    complex_mask=torch.view_as_complex(base.contiguous())*x.conj()/x.abs().square().clamp_min(1e-20)
    components=complex_mask*torch.view_as_complex(clean.contiguous())+complex_mask*torch.view_as_complex(click.contiguous())
    conservation=float((torch.view_as_real(components)-base).abs().max())
    if conservation>3e-6:raise RuntimeError('Source components do not reconstruct masked mixture')

raw_click=synth(click)[0].numpy();voice=synth(clean)[0].numpy();filtered_click=raw_click*.4
ratios=[]
for scale in [1.,.0316227766,.001]:
    desired,active,events,cap=soften_component(filtered_click*scale,raw_click*scale,voice*scale)
    ratio=float(np.dot(desired.astype('float64'),desired)/max(np.dot(filtered_click*scale,filtered_click*scale),1e-30))
    if ratio>1.00001 or not events or not np.array_equal(desired[~active],(filtered_click*scale).astype('float32')[~active]):raise RuntimeError('Residual energy/voice locality invariant failed')
    ratios.append(ratio)
result={'passed':True,'legacyBitExact':True,'sourceConservationError':conservation,'residualEnergyRatioAtThreeLevels':ratios,'checks':checks,
        'boundary':'Training targets and numerical contracts, not audibility or production acceptance'}
Path(args.output).write_text(json.dumps(result,indent=2),encoding='utf8');print(json.dumps(result))
