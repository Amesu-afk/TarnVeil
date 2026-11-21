"""Training-only relative attack penalties on the known residual click source.

These terms are optimization proxies, not measurements of audibility. The
estimated component assumes the output change belongs to the mechanical source;
the real mixed output still has to pass independent speech/quality checks.
"""
import torch


def relative_attack_loss(predicted,goal,reference,scene_events,energy_floor=None,warmup=1920):
    if predicted.ndim!=2 or predicted.shape!=goal.shape or predicted.shape!=reference.shape or len(scene_events)!=predicted.shape[0]:
        raise ValueError('Attack source shapes differ')
    if energy_floor is None:energy_floor=predicted.new_full((predicted.shape[0],),1e-24)
    fields={key:[] for key in ['peak','crest','slew','energy']};per_scene=[]
    for i,events in enumerate(scene_events):
        per_event=[];parts={key:[] for key in fields}
        for event in events:
            start=max(warmup,event['start']);end=min(predicted.shape[-1]-512,event['end']+1200)
            if end-start<2:continue
            output,target,before=[value[i,start:end] for value in [predicted,goal,reference]]
            floor=energy_floor[i].clamp_min(1e-24)
            reference_energy=before.square().mean().clamp_min(floor)
            reference_peak=before.abs().max().square().clamp_min(floor).sqrt()
            output_peak,target_peak=output.abs().max(),target.abs().max()
            output_energy,target_energy=output.square().mean(),target.square().mean()
            peak=(output_peak-target_peak).clamp_min(0).square()/reference_peak.square()
            output_crest=torch.log(output_peak.square().clamp_min(floor)/output_energy.clamp_min(floor))
            target_crest=torch.log(target_peak.square().clamp_min(floor)/target_energy.clamp_min(floor))
            crest=(output_crest-target_crest).clamp_min(0).square()
            output_slew=(output[1:]-output[:-1]).abs().max()/reference_peak
            target_slew=(target[1:]-target[:-1]).abs().max()/reference_peak
            slew=(output_slew-target_slew).clamp_min(0).square()
            # Both increasing RMS to game crest and muting the entire event are
            # charged; the target energy is that of the capped Hann component.
            energy=((output_energy-target_energy)/reference_energy).square()
            per_event.append(.25*peak+.1*crest+.25*slew+.5*energy)
            for key,value in [('peak',peak),('crest',crest),('slew',slew),('energy',energy)]:parts[key].append(value)
        zero=predicted[i].sum()*0
        per_scene.append(torch.stack(per_event).mean() if per_event else zero)
        for key in fields:fields[key].append(torch.stack(parts[key]).mean() if parts[key] else zero)
    loss=torch.stack(per_scene).mean()
    return loss,{f'componentAttack{key.title()}':torch.stack(value).mean().detach() for key,value in fields.items()}


def surviving_click_wave(synth,base,raw,click):
    with torch.no_grad():
        x=torch.view_as_complex(raw.contiguous());y=torch.view_as_complex(base.contiguous());power=x.abs().square()
        mask=torch.where(power>1e-20,y*x.conj()/power.clamp_min(1e-20),torch.zeros_like(y))
        return synth(torch.view_as_real(mask*torch.view_as_complex(click.contiguous())))
