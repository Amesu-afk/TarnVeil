"""Give each overlapping fine window a consistent correction decomposition."""
import torch
from component_smear_loss import component_target


def fine_correction_loss(synth,model,base,raw,clean,click,warmup=1920,outside_weight=1000.):
    desired,baseline,voice,active,scene_events,_,_=component_target(synth,base,raw,clean,click)
    target=(baseline-desired).unfold(-1,512,240)*synth.window
    correction=model.time_refiner_config['max_strength']*model.correction_bound*torch.tanh(model.local_correction_logits)/model.correction_gain
    if model.localized_gate:correction=correction*torch.sigmoid(model.local_click_logits)
    correction=correction*model.correction_support
    start=max(2,warmup//240)
    predicted,goal=[x[:,start:-2,16:-16] for x in [correction,target]]
    event=active.unfold(-1,512,240)[:,start:-2,16:-16]
    voice_grid=voice.unfold(-1,512,240)[:,start:-2,16:-16]*synth.window[16:-16]
    scene=voice_grid.square().mean((1,2)).clamp_min(1e-20)
    error=(predicted-goal).square();per_scene=[]
    frame_start=torch.arange(start,correction.shape[1]-2,device=raw.device)[:,None]*240+torch.arange(16,496,device=raw.device)[None]
    for i,events in enumerate(scene_events):
        values=[]
        for item in events:
            selected=event[i]&(frame_start>=item['start'])&(frame_start<item['end']+1200)
            count=selected.sum().clamp_min(1)
            unit=torch.maximum((goal[i].square()*selected).sum()/count,scene[i]*1e-6).clamp_min(1e-20)
            values.append((error[i]*selected).sum()/count/unit)
        per_scene.append(torch.stack(values).mean() if values else error[i].sum()*0)
    event_error=torch.stack(per_scene)
    outside=~event
    outside_error=(predicted.square()*outside).sum((1,2))/outside.sum((1,2)).clamp_min(1)/scene
    loss=(event_error+outside_weight*outside_error).mean()
    return loss,{'fineCorrectionEventError':event_error.mean().detach(),'fineCorrectionOutsideError':outside_error.mean().detach()}
