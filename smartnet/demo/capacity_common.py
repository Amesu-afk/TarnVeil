"""Actual-client grids and a differentiable, level-invariant ability-test loss."""
import json
from pathlib import Path
import numpy as np
import torch
from wave_tail_loss import FineSynthesis


def load_probes(root,device='cuda'):
    root = Path(root)
    manifest = json.loads((root/'manifest.json').read_text())
    grids = json.loads((root/'cache/frames.json').read_text())
    counts = {r['id']:r['frames'] for r in grids['cases']}
    def grid(case,label):
        name = f"{case['id']}-{label}"
        n = counts[name]
        long = np.fromfile(root/'cache'/f'{name}-long.f32',dtype='float32').reshape(n,513,2)
        fine = np.fromfile(root/'cache'/f'{name}-fine.f32',dtype='float32').reshape(n,2,257,2)
        return torch.from_numpy(long).to(device),torch.from_numpy(fine).to(device)
    rows = []
    for case in manifest['cases']:
        for attenuation in [0,30]:
            scale = 10**(-attenuation/20)
            long,fine = grid(case,'input')
            _,desired = grid(case,'desired');_,clean = grid(case,'clean')
            # Clean counterfactuals share exactly the same original speech.
            for control in [False,True]:
                x,f = grid(case,'clean') if control else (long,fine)
                goal = clean if control else desired
                mask = torch.zeros(case['samples'],device=device,dtype=torch.bool)
                if not control:
                    mask[case['eventStart']+304:case['eventEnd']+304] = True
                rows.append({'id':case['id'],'attenuation':attenuation,'control':control,'long':x*scale,
                             'fine':f*scale,'desired':goal.flatten(0,1)*scale,'clean':clean.flatten(0,1)*scale,
                             'event':mask,'samples':case['samples']})
    return manifest,rows


def tensors(rows,indices):
    selected = [rows[i] for i in indices]
    return (torch.stack([r['long'] for r in selected]),torch.stack([r['fine'] for r in selected]),
            torch.stack([r['desired'] for r in selected]),torch.stack([r['clean'] for r in selected]),
            torch.stack([r['event'] for r in selected]),torch.tensor([10**(-r['attenuation']/20) for r in selected],device=selected[0]['long'].device))


def capacity_loss(synth,output,target,raw,events):
    length = events.shape[-1]
    wave,goal,mixture = [synth(grid)[:,:length] for grid in [output,target,raw]]
    usable = torch.arange(length,device=wave.device)[None,:]
    usable = (usable>=960)&(usable<length-720)
    event = events&usable
    outside = ~events&usable
    error = (wave-goal).square()
    count = event.sum(1).clamp_min(1)
    voice_scale = (goal.square()*usable).sum(1)/usable.sum(1).clamp_min(1)
    event_scale = ((mixture-goal).square()*event).sum(1)/count
    event_scale = torch.maximum(event_scale,voice_scale*1e-6).clamp_min(1e-20)
    event_error = (error*event).sum(1)/count/event_scale
    outside_error = (error*outside).sum(1)/outside.sum(1).clamp_min(1)/voice_scale.clamp_min(1e-20)
    loss = (event_error+10*outside_error).mean()
    return loss,{'eventNormalizedMSE':event_error.detach(),'outsideNormalizedMSE':outside_error.detach()}


def metrics(synth,grid,row):
    length = row['samples']
    wave = synth(grid[None])[:,:length][0]
    goal = synth(row['desired'][None])[:,:length][0]
    raw = synth(row['fine'].flatten(0,1)[None])[:,:length][0]
    _,parts = capacity_loss(synth,grid[None],row['desired'][None],row['fine'].flatten(0,1)[None],row['event'][None])
    event = row['event']
    snr = 10*torch.log10((goal[960:-720].square().sum()/((wave-goal)[960:-720].square().sum().clamp_min(1e-30))))
    if event.any():
        correction = (raw-goal)[event].square().sum()
        error = (wave-goal)[event].square().sum()
        fit = 10*torch.log10(correction/error.clamp_min(1e-30))
    else:
        fit = None
    return {'id':row['id'],'attenuation':row['attenuation'],'control':row['control'],
            'targetFitSNRDB':float(snr),'eventFitImprovementVsUnprocessedDB':float(fit) if fit is not None else None,
            'eventNormalizedMSE':float(parts['eventNormalizedMSE'][0]),'outsideNormalizedMSE':float(parts['outsideNormalizedMSE'][0])}
