"""Soften only the known click component that survived a frozen base mask.

Targets use separated training sources. Neither source nor target construction
is available to the inference model. This does not prove source separation in
real recordings; output quality must still pass the existing voice guards.
"""
import math
import numpy as np
import torch
import torch.nn.functional as F
from event_ratio_augmentation import event_regions


def soften_component(click,raw_click,voice,width=1201,source_events=None):
    click=np.asarray(click,dtype='float64');raw_click=np.asarray(raw_click,dtype='float64')
    voice=np.asarray(voice,dtype='float64')
    if click.ndim!=1 or click.shape!=raw_click.shape or click.shape!=voice.shape:
        raise ValueError('Component source shapes differ')
    if not all(np.isfinite(x).all() for x in [click,raw_click,voice]):raise ValueError('Nonfinite component')
    kernel=np.hanning(width);kernel/=kernel.sum()
    floor=max(float(np.max(abs(voice),initial=0))*.01,1e-15)
    regions=[];region_centers=[]
    candidates=event_regions(raw_click) if source_events is None else source_events
    for start,end in candidates:
        if not 0<=start<end<=len(click):raise ValueError('Known event is outside waveform')
        peak=start+int(np.argmax(abs(raw_click[start:end])))
        if float(np.max(abs(voice[max(0,peak-480):min(len(voice),peak+481)]),initial=0))<=floor:
            continue
        left,right=max(0,start-512),min(len(click),end+512)
        if regions and left<=regions[-1][1]:
            regions[-1]=(regions[-1][0],max(right,regions[-1][1]));region_centers[-1].append(peak)
        else:
            regions.append((left,right));region_centers.append([peak])
    desired=click.copy();active=np.zeros(len(click),dtype=bool);events=[]
    for (start,end),centers in zip(regions,region_centers):
        pulse=click[start:end].copy()
        edge=min(16,len(pulse)//2)
        if edge:pulse[:edge]*=np.linspace(0,1,edge);pulse[-edge:]*=np.linspace(1,0,edge)
        energy=float(np.dot(pulse,pulse))
        if energy<1e-24:continue
        smeared=np.convolve(pulse,kernel,mode='full')
        smeared*=np.sqrt(energy/max(float(np.dot(smeared,smeared)),1e-30))
        desired[start:end]-=pulse
        usable=min(len(smeared),len(click)-start)
        desired[start:start+usable]+=smeared[:usable]
        active[start:start+usable]=True
        events.append({'start':start,'end':end,'originalEnergy':energy,
                       'smearEnergy':float(np.dot(smeared[:usable],smeared[:usable])),
                       'tailTruncated':usable<len(smeared),'sourceAttackCenters':centers})
    # Smears from nearby events can interfere. Cap known mechanical energy even
    # when per-event energy was preserved; never restore original input noise.
    original_energy=float(np.dot(click,click));desired_energy=float(np.dot(desired,desired))
    cap=min(1.,np.sqrt(original_energy/max(desired_energy,1e-30)))
    desired=click+(desired-click)*cap
    # Scaling only the change may not remove constructive cross terms. Solve
    # the energy inequality along this line, preserving unchanged samples.
    delta=desired-click
    a=float(np.dot(delta,delta));b=2*float(np.dot(click,delta))
    factor=1. if a+b<=max(original_energy*1e-12,1e-30) else max(0.,min(1.,-b/max(a,1e-30)))
    desired=click+delta*factor
    return desired.astype('float32'),active,events,cap*factor


def component_target(synth,base,raw,clean,click,known_events=None):
    if known_events is not None and len(known_events)!=raw.shape[0]:raise ValueError('Known event batch mismatch')
    with torch.no_grad():
        x=torch.view_as_complex(raw.contiguous());y=torch.view_as_complex(base.contiguous())
        power=x.abs().square()
        mask=torch.where(power>1e-20,y*x.conj()/power.clamp_min(1e-20),torch.zeros_like(y))
        passed=torch.view_as_real(mask*torch.view_as_complex(click.contiguous()))
        passed_wave,click_wave,voice,baseline=[synth(g) for g in [passed,click,clean,base]]
        softened=[];labels=[];all_events=[];caps=[];scene_events=[]
        for i in range(raw.shape[0]):
            target,active,events,cap=soften_component(passed_wave[i].cpu().numpy(),click_wave[i].cpu().numpy(),voice[i].cpu().numpy(),source_events=None if known_events is None else known_events[i])
            softened.append(target);labels.append(active);all_events.extend(events);caps.append(cap);scene_events.append(events)
        desired=baseline-passed_wave+torch.tensor(np.array(softened),device=raw.device)
        active=torch.tensor(np.array(labels),device=raw.device)
    return desired,baseline,voice,active,scene_events,all_events,caps


def component_labels(desired,baseline,active,levels,scene_events,mode='support'):
    if mode not in {'support','change','event-change','source-attack'}:raise ValueError('Invalid component labels')
    if mode=='support':return active
    required=(desired-baseline).abs()
    if mode=='source-attack':
        # The deterministic attack operator must trigger around the original
        # source peak, not the later Hann target tail. Sources are training-only.
        marked=torch.zeros_like(active)
        for i,events in enumerate(scene_events):
            for event in events:
                for center in event['sourceAttackCenters']:
                    marked[i,max(0,center-96):min(marked.shape[-1],center+97)]=True
    elif mode=='change':
        cutoff=torch.maximum(required.amax(1,keepdim=True)*.03,levels[:,None]*.00001)
        marked=required>cutoff
    else:
        # A strong event elsewhere must not label a weak correction negative.
        marked=torch.zeros_like(active)
        for i,events in enumerate(scene_events):
            for event in events:
                start=event['start'];end=min(required.shape[-1],event['end']+1200)
                cutoff=torch.maximum(required[i,start:end].max()*.03,levels[i]*.00001)
                marked[i,start:end]|=required[i,start:end]>cutoff
    return F.max_pool1d(marked.float()[:,None],49,stride=1,padding=24)[:,0].bool()


def component_smear_loss(synth,enhanced,base,raw,clean,click,levels,localizer=None,warmup=1920,localizer_labels='support',outside_weight=1000.,localization_weight=.2,event_normalization='scene',detector_only=False,known_events=None,attack_weight=0.):
    if localizer_labels not in {'support','change','event-change','source-attack'}:raise ValueError('Invalid component labels')
    if event_normalization not in {'scene','event'}:raise ValueError('Invalid event normalization')
    if type(detector_only) is not bool or (detector_only and localizer is None):raise ValueError('Detector-only loss requires logits')
    if not all(math.isfinite(v) and v>=0 for v in [outside_weight,localization_weight]):raise ValueError('Invalid component weights')
    if not math.isfinite(attack_weight) or attack_weight<0 or (attack_weight and detector_only):raise ValueError('Attack terms require finite nonnegative correction weight')
    desired,baseline,voice,active,scene_events,all_events,caps=component_target(synth,base,raw,clean,click,known_events)
    output=synth(enhanced)
    wave,goal,anchor,voice=[w[:,warmup:-512] for w in [output,desired,baseline,voice]]
    events=active[:,warmup:-512];outside=~events
    count=events.sum(1).clamp_min(1)
    scene=(voice.square().mean(1)+anchor.square().mean(1)*.01).clamp_min(1e-20)
    desired_change=(goal-anchor).square()
    scale=(desired_change*events).sum(1)/count
    scale=torch.maximum(scale,scene*1e-6).clamp_min(1e-20)
    error=(wave-goal).square()
    event_error=(error*events).sum(1)/count/scale
    if event_normalization=='event':
        per_scene=[]
        for i,row_events in enumerate(scene_events):
            values=[]
            for event in row_events:
                start=max(0,event['start']-warmup);end=min(error.shape[-1],event['end']+1200-warmup)
                if end<=start:continue
                selected=events[i,start:end]
                n=selected.sum().clamp_min(1)
                unit=torch.maximum((desired_change[i,start:end]*selected).sum()/n,scene[i]*1e-6).clamp_min(1e-20)
                values.append((error[i,start:end]*selected).sum()/n/unit)
            per_scene.append(torch.stack(values).mean() if values else error[i].sum()*0)
        event_error=torch.stack(per_scene)
    outside_error=((wave-anchor).square()*outside).sum(1)/outside.sum(1).clamp_min(1)/scene
    # The base is frozen. Anchor its voice outside known clicks instead of
    # paying an initial penalty for errors the refiner did not introduce.
    loss=(event_error+outside_weight*outside_error).mean()
    localization=loss.new_zeros(())
    positive_fraction=loss.new_zeros(())
    if localizer is not None:
        detector_labels=component_labels(desired,baseline,active,levels,scene_events,localizer_labels)
        fine_labels=detector_labels.unfold(-1,512,240).to(localizer.dtype)
        start=max(2,math.ceil(warmup/240))
        z=localizer[:,start:-2,16:-16];labels=fine_labels[:,start:-2,16:-16]
        positive=(F.softplus(-z)*labels).sum()/labels.sum().clamp_min(1)
        negative=(F.softplus(z)*(1-labels)).sum()/(1-labels).sum().clamp_min(1)
        localization=positive+3*negative
        positive_fraction=labels.mean().detach()
        loss=loss+localization_weight*localization
    if detector_only:loss=localization
    attack_metrics={}
    if attack_weight:
        from component_attack_loss import relative_attack_loss,surviving_click_wave
        passed_wave=surviving_click_wave(synth,base,raw,click)
        attack,attack_metrics=relative_attack_loss(passed_wave+output-baseline,passed_wave+desired-baseline,passed_wave,
            scene_events,energy_floor=scene*1e-6,warmup=warmup)
        loss=loss+attack_weight*attack
        attack_metrics['componentAttackLoss']=attack.detach()
    return loss,{**attack_metrics,'componentEventError':event_error.mean().detach(),'componentOutsideChange':outside_error.mean().detach(),
                 'componentLocalization':localization.detach(),'componentEvents':loss.new_tensor(len(all_events)),
                 'componentPositiveFraction':positive_fraction,
                 'componentCapMean':loss.new_tensor(float(np.mean(caps))),
                 'componentTruncatedTails':loss.new_tensor(sum(e['tailTruncated'] for e in all_events))}
