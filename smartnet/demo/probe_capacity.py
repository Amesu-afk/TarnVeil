"""Training-example representability probes, with no learned detector or deployment."""
import argparse
import json
from pathlib import Path
import sys
import time
import numpy as np
import soundfile as sf
import torch
import torch.nn.functional as F
from capacity_common import load_probes, tensors, capacity_loss, metrics
from wave_tail_loss import FineSynthesis

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--project-root',required=True)
parser.add_argument('--checkpoint',required=True)
parser.add_argument('--probes',required=True)
parser.add_argument('--output',required=True)
parser.add_argument('--steps',type=int,default=1200)
parser.add_argument('--bound-history-decay',type=float,default=0.)
args = parser.parse_args()
if not 0<=args.bound_history_decay<=1:parser.error('Invalid bound history decay')
sys.path.insert(0,str(Path(args.project_root).resolve()))
from smartnet.model import SmartNetConfig
from quiet_input_model import apply_feature_config,create_conditioned_model

torch.set_num_threads(2);torch.manual_seed(20261117)
out = Path(args.output);out.mkdir(parents=True,exist_ok=True)
if (out/'result.json').exists():raise RuntimeError('Refusing to replace completed probe')
start = time.monotonic()
manifest,rows = load_probes(args.probes)
selected = [r for r in rows if not r['control'] and r['attenuation']==0]
long = torch.stack([r['long'] for r in selected]);fine = torch.stack([r['fine'] for r in selected])
raw = fine.flatten(1,2)
target = torch.stack([r['desired'] for r in selected])
events = torch.stack([r['event'] for r in selected])
synth = FineSynthesis().cuda()
checkpoint = torch.load(args.checkpoint,map_location='cpu',weights_only=True)
config = SmartNetConfig(**checkpoint['model_config'])
model = create_conditioned_model(config,checkpoint).cuda().eval()
apply_feature_config(model,checkpoint);model.load_state_dict(checkpoint['model'])
with torch.inference_mode():
    h,p = model.initial_state(len(selected),'cuda')
    base = model(long,h,p,fine_spectrum=fine)[0]
    gain = model.frame_gain[...,None].expand(-1,-1,2).reshape(len(selected),-1,1)
    alignment=[]
    for row,case in zip(selected,manifest['cases']):
        wav,_ = sf.read(case['input'],dtype='float32')
        expected = np.pad(wav,(304,0))[:len(wav)]
        actual = synth(row['fine'].flatten(0,1)[None])[0,:len(wav)].cpu().numpy()
        error = float(np.max(abs(actual[960:-720]-expected[960:-720])))
        if error>3e-6:raise RuntimeError(f'Client synthesis alignment error: {error}')
        alignment.append({'id':case['id'],'delaySamples':304,'synthesisMaxAbsError':error})

# Even a freely chosen multiplicative mask cannot populate a zero-input frame.
active = (raw.abs().amax(dim=(-1,-2))>0).float()
support = synth.window.gt(0).float()[None,:,None]*active[:,None,:]
length = (raw.shape[1]-1)*240+512
possible = F.fold(support,(1,length),(1,512),stride=(1,240)).reshape(len(selected),length)>0
goal_wave = synth(target)
raw_wave = synth(raw)
support_rows=[]
for i,row in enumerate(selected):
    event = F.pad(row['event'],(0,length-row['samples']))
    impossible = (~possible[i])&event
    floor = goal_wave[i,impossible].square().sum()
    difference = (goal_wave[i]-raw_wave[i])[event].square().sum()
    ratio = float(floor/difference.clamp_min(1e-30))
    support_rows.append({'id':row['id'],'unsupportedDesiredSamples':int((impossible&(goal_wave[i].abs()>1e-9)).sum()),
                         'unavoidableEventErrorFraction':ratio,
                         'bestPossibleImprovementDBFromZeroSupport':-10*np.log10(ratio) if ratio>0 else None})

baseline = {name:[metrics(synth,y[i],row) for i,row in enumerate(selected)]
            for name,y in [('unprocessed',raw),('V5',base),('target',target)]}

# Box relaxation contains every current Cartesian mask but is easier to fit.
# It deliberately grants one independent parameter per example/frame/bin.
mask = torch.nn.Parameter(torch.zeros_like(raw));mask.data[...,0]=1
optimizer = torch.optim.Adam([mask],lr=.03)
budget = config.mask_budget
history=[]
for step in range(1,args.steps+1):
    real,imag=raw.unbind(-1);mr,mi=mask.unbind(-1)
    enhanced=torch.stack((real*mr-imag*mi,real*mi+imag*mr),-1)
    loss,_=capacity_loss(synth,enhanced,target,raw,events)
    optimizer.zero_grad(set_to_none=True);loss.backward();optimizer.step()
    with torch.no_grad():mask[...,0].clamp_(-budget,1+budget);mask[...,1].clamp_(-budget,budget)
    if step%300==0:
        history.append({'step':step,'loss':float(loss.detach())})
        print(json.dumps({'boxMask':history[-1]}),flush=True)
with torch.no_grad():
    real,imag=raw.unbind(-1);mr,mi=mask.unbind(-1)
    fitted=torch.stack((real*mr-imag*mi,real*mi+imag*mr),-1)
    fitted_rows=[metrics(synth,fitted[i],r) for i,r in enumerate(selected)]

# Independent time correction, with exactly the current instantaneous bound.
before = torch.fft.irfft(torch.view_as_complex(raw.contiguous()),n=512)*gain
energy = F.avg_pool1d(before.reshape(-1,1,512).square(),9,stride=1,padding=4).reshape_as(before)
if args.bound_history_decay:
    historical_energy = F.pad(before.square().mean(-1),(8,0))
    tail_energy = historical_energy[:,8:]
    for lag in range(1,9):
        tail_energy = torch.maximum(tail_energy,historical_energy[:,8-lag:historical_energy.shape[1]-lag]*(args.bound_history_decay**(2*lag)))
    energy = torch.maximum(energy,tail_energy[...,None])
bound = torch.where(energy>0,energy.clamp_min(1e-12).sqrt(),torch.zeros_like(energy))/gain
bound = (1.5*bound*synth.window.gt(0)).detach()
correction = torch.nn.Parameter(torch.zeros_like(bound))
optimizer=torch.optim.Adam([correction],lr=.03)
refiner_history=[]
for step in range(1,args.steps+1):
    delta = torch.view_as_real(torch.fft.rfft(correction*bound,n=512))
    refined=base-delta
    loss,_=capacity_loss(synth,refined,target,raw,events)
    optimizer.zero_grad(set_to_none=True);loss.backward();optimizer.step()
    with torch.no_grad():correction.clamp_(-1,1)
    if step%300==0:
        refiner_history.append({'step':step,'loss':float(loss.detach())})
        print(json.dumps({'freeTimeCorrection':refiner_history[-1]}),flush=True)
with torch.no_grad():
    refined=base-torch.view_as_real(torch.fft.rfft(correction*bound,n=512))
    refined_rows=[metrics(synth,refined[i],r) for i,r in enumerate(selected)]
    for label,grids in [('oracle-box-mask',fitted),('oracle-time-bound',refined),('V5',base),('target',target)]:
        for i,row in enumerate(selected):
            sf.write(out/f"{row['id']}-{label}.wav",synth(grids[i:i+1])[0,:row['samples']].cpu().numpy(),48000,subtype='FLOAT')
result={'scope':'Training-only oracle probes. Optimizer failures do not prove global impossibility.',
        'checkpoint':args.checkpoint,'steps':args.steps,'alignment':alignment,'support':support_rows,
        'boundHistoryDecay':args.bound_history_decay,
        'baseline':baseline,'boxMask':{'metrics':fitted_rows,'history':history},
        'instantBoundOracle':{'metrics':refined_rows,'history':refiner_history},
        'seconds':time.monotonic()-start,'productionCandidate':False}
(out/'result.json').write_text(json.dumps(result,indent=2),encoding='utf8')
print(json.dumps({'completed':True,'seconds':result['seconds'],'support':support_rows}),flush=True)
