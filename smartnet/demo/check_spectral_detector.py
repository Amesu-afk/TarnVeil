"""Separate-gradient, weak-event and streaming contracts for the new branch."""
import argparse
import importlib.util
import json
from pathlib import Path
import sys
import numpy as np
import torch
from capacity_common import load_probes
from component_smear_loss import component_target,component_labels,component_smear_loss
from wave_tail_loss import FineSynthesis
parser=argparse.ArgumentParser()
parser.add_argument('--project-root',required=True);parser.add_argument('--checkpoint',required=True)
parser.add_argument('--probes',required=True);parser.add_argument('--output',required=True)
parser.add_argument('--spectral-correction',action='store_true')
parser.add_argument('--phase-carrier-correction',action='store_true')
args=parser.parse_args();sys.path.insert(0,args.project_root)
from smartnet.model import SmartNetConfig
from time_refiner_model import TimeRefinerSmartNet
torch.set_num_threads(2);torch.manual_seed(20261123)
parent=torch.load(args.checkpoint,map_location='cpu',weights_only=True)
config=SmartNetConfig(**parent['model_config']);_,rows=load_probes(args.probes,'cpu');synth=FineSynthesis();checks=[]
for temporal in [True,False]:
    model=TimeRefinerSmartNet(config,channels=32,input_scale=16,history_frames=8,localized_gate=True,independent_detector=True,
        bound_history_decay=.8,auxiliary_context=True,refiner_feature_max_gain=32,wide_sample_context=True,
        spectral_detector={'temporal_context':temporal},spectral_correction=args.spectral_correction,phase_carrier_correction=args.phase_carrier_correction).eval()
    model.load_state_dict(parent['model'],strict=False);model.feature_max_gain=1.
    row=next(r for r in rows if r['id']=='fixed-0' and not r['control'] and r['attenuation']==0)
    x,f=row['long'][None],row['fine'][None];raw=f.flatten(1,2);clean=row['clean'][None]
    for name,p in model.named_parameters():p.requires_grad_(name.startswith('detector.'))
    h,p=model.initial_state(1);y=model(x,h,p,fine_spectrum=f)[0]
    if not torch.equal(y,model.base_enhanced):raise RuntimeError('Detector changed neutral audio')
    frozen={k:v.clone() for k,v in model.state_dict().items() if not k.startswith('detector.')}
    loss,_=component_smear_loss(synth,y,model.base_enhanced.detach(),raw,clean,raw-clean,torch.ones(1),
        model.local_click_logits,localizer_labels='event-change',detector_only=True)
    optimizer=torch.optim.Adam(model.detector.parameters(),lr=.0005);loss.backward()
    if not torch.isfinite(loss) or any(p.grad is not None and not torch.isfinite(p.grad).all() for p in model.parameters()):raise RuntimeError('Nonfinite detector gradients')
    if any(p.grad is not None for n,p in model.named_parameters() if not n.startswith('detector.')):raise RuntimeError('Detector optimization touched correction/core')
    if not any(p.grad is not None and p.grad.abs().max()>0 for p in model.detector.parameters()):raise RuntimeError('Detector cannot learn')
    optimizer.step()
    if any(not torch.equal(v,model.state_dict()[k]) for k,v in frozen.items()):raise RuntimeError('Frozen branch changed')
    model.zero_grad(set_to_none=True)
    for name,p in model.named_parameters():p.requires_grad_(name.startswith('refiner.'))
    with torch.no_grad():h,p=model.initial_state(1);model(x,h,p,fine_spectrum=f);gate=model.local_click_logits.clone()
    h,p=model.initial_state(1);y=model(x,h,p,fine_spectrum=f)[0]
    loss,_=component_smear_loss(synth,y,model.base_enhanced.detach(),raw,clean,raw-clean,torch.ones(1),
        model.local_click_logits,localizer_labels='event-change',event_normalization='event',localization_weight=0)
    optimizer=torch.optim.Adam(model.refiner.parameters(),lr=.0005);loss.backward();optimizer.step()
    with torch.no_grad():
        h,p=model.initial_state(1);full,hf,pf,_=model(x,h,p,fine_spectrum=f);full_gate=model.local_click_logits.clone()
        if not torch.equal(gate,full_gate):raise RuntimeError('Correction changed detector scores')
        h,p=model.initial_state(1);pieces=[];gates=[]
        for at in range(x.shape[1]):
            y,h,p,_=model(x[:,at:at+1],h,p,fine_spectrum=f[:,at:at+1]);pieces.append(y);gates.append(model.local_click_logits.clone())
        grid_error=float((full-torch.cat(pieces,1)).abs().max());gate_error=float((full_gate-torch.cat(gates,1)).abs().max())
        state_error=float((hf-h).abs().max())
        h,p=model.initial_state(1);prefix=model(x[:,:75],h,p,fine_spectrum=f[:,:75])[0]
        prefix_error=float((prefix-full[:,:150]).abs().max())
        h,p=model.initial_state(1);zero=model(x*0,h,p,fine_spectrum=f*0)[0]
        if grid_error>2e-4 or gate_error>2e-4 or state_error>2e-4 or prefix_error>2e-5 or float(zero.abs().max())!=0:raise RuntimeError('Streaming/reset contract failed')
        if any(not torch.equal(v,model.state_dict()[k]) for k,v in parent['model'].items()):raise RuntimeError('Core changed')
    checks.append({'temporalContext':temporal,'neutralAudioExact':True,'independentGradients':True,'detectorFrozenDuringCorrection':True,
        'streamGridError':grid_error,'streamGateError':gate_error,'stateError':state_error,'prefixError':prefix_error,'resetSilenceExactZero':True,'hiddenWidth':h.shape[-1]})

# A strong neighbouring click must not erase the weak event's positive label.
baseline=torch.zeros(1,10000);desired=baseline.clone();desired[0,2500]=.1;desired[0,7500]=.001
events=[[{'start':2400,'end':2600},{'start':7400,'end':7600}]];active=torch.zeros_like(baseline,dtype=torch.bool)
global_labels=component_labels(desired,baseline,active,torch.ones(1),events,'change')
local_labels=component_labels(desired,baseline,active,torch.ones(1),events,'event-change')
if global_labels[0,7500] or not local_labels[0,7500]:raise RuntimeError('Weak label test failed')
for level in [.0316227766,.001]:
    quiet=component_labels(desired*level,baseline,active,torch.ones(1)*level,events,'event-change')
    if not torch.equal(local_labels,quiet):raise RuntimeError('Quiet event labels changed')

# A true overlap-add waveform check: repair the strong event, miss only weak.
t=torch.arange(24032)/48000;voice=.02*torch.sin(2*torch.pi*180*t);noise=torch.zeros_like(voice)
noise[6000]=.2;noise[16000]=.002
def analysis(w):return torch.view_as_real(torch.fft.rfft(w.unfold(-1,512,240)*synth.window,dim=-1))[None]
raw=analysis(voice+noise);clean=analysis(voice);click=analysis(noise);base=raw*.8
known_events=[[(5904,6577),(15904,16577)]]
goal,anchor,_,_,row_events,_,_=component_target(synth,base,raw,clean,click,known_events)
miss=goal[0].clone();weak=row_events[0][1];start=weak['start'];end=min(len(miss),weak['end']+1200)
miss[start:end]=anchor[0,start:end]
output=analysis(miss)
_,scene=component_smear_loss(synth,output,base,raw,clean,click,torch.ones(1),outside_weight=0,known_events=known_events)
_,event=component_smear_loss(synth,output,base,raw,clean,click,torch.ones(1),outside_weight=0,event_normalization='event',known_events=known_events)
if not float(event['componentEventError'])>.25 or not float(scene['componentEventError'])<.02:raise RuntimeError('Weak loss contribution not restored')

# Default labels/normalization preserve the prior scalar loss exactly.
old_path=Path('E:/TarnVeil_GTCRN_Training/experiments/smartnet-recognition-2026-10-06/source-native-attack/component_smear_loss.py')
spec=importlib.util.spec_from_file_location('old_component_loss',old_path);old=importlib.util.module_from_spec(spec);spec.loader.exec_module(old)
old_loss,_=old.component_smear_loss(synth,output,base,raw,clean,click,torch.ones(1))
new_loss,_=component_smear_loss(synth,output,base,raw,clean,click,torch.ones(1))
if not torch.equal(old_loss,new_loss):raise RuntimeError('Default loss behavior changed')
# Verify the source-coordinate conversion with the trainer's real STFT helper.
from smartnet.train import stft
signal=torch.zeros(1,12000);signal[0,6000]=.2
long=stft(signal,1024,480,960,torch.hann_window(960))
fine=stft(signal,512,240,480,torch.hann_window(480))[:,1:2*long.shape[1]+1]
training_peak=int(synth(fine).abs().argmax())
if training_peak!=6000-240:raise RuntimeError('Known event coordinate offset is incorrect')
result={'passed':True,'checks':checks,'weakEventLabelRestored':True,'quietLabelsInvariant':True,'defaultLossBitExact':True,
    'weakMissSceneWeight':float(scene['componentEventError']),'weakMissEventWeight':float(event['componentEventError']),
    'trainingSourceOffsetSamples':6000-training_peak,'knownWeakEventKept':len(row_events[0])==2,
    'boundary':'Numerical and optimization contracts; not a quality or audibility gate'}
Path(args.output).write_text(json.dumps(result,indent=2),encoding='utf8');print(json.dumps(result))
