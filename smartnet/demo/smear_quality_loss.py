"""Soft event target plus explicit protection against original-voice damage."""
import math
import torch
import torch.nn.functional as F


def smear_quality_loss(synth, enhanced, clean, desired, raw, production, previous, levels,
                       regression_weight=6., warmup_samples=1920):
    if not math.isfinite(regression_weight) or regression_weight < 0:
        raise ValueError('Invalid guard')
    def decode(value):
        return synth(value)[:,warmup_samples:-512]
    def energy(value):
        return value.unfold(-1,96,48).square().mean(-1)
    output,voice,mixed,target = map(decode,[enhanced,clean,raw,desired])
    with torch.no_grad():
        shipped,baseline = decode(production),decode(previous)
    voice_energy,noise_energy = energy(voice),energy(mixed-voice)
    scene = (voice.square().mean(1)+(mixed-voice).square().mean(1))[:,None]
    floor = ((voice_energy+noise_energy)*1e-5+scene*1e-6).clamp_min(1e-18)
    # Include the causal smear tail in event supervision; this mask is only a
    # training label from known added noise, not an inference gate.
    hot = (noise_energy > noise_energy.amax(1,keepdim=True)*.02)&(noise_energy > (.0002*levels[:,None]).square())
    events = F.max_pool1d(F.pad(hot.float()[:,None],(30,0)),31,stride=1)[:,0].bool()
    desired_error = energy(output-target)
    desired_before = torch.minimum(energy(shipped-target),energy(baseline-target))
    relative = torch.log1p(desired_error/torch.maximum(desired_before,floor))
    event_loss = (relative*events).sum()/events.sum().clamp_min(1)
    # Guard the original voice, never only the softened target.
    original_error = energy(output-voice)
    original_best = torch.minimum(energy(shipped-voice),energy(baseline-voice))
    growth = (torch.log((original_error+floor)/(original_best+floor))-math.log(10)*.1/10).clamp_min(0)
    outside = ~events
    guard = (growth*outside).sum()/outside.sum().clamp_min(1)
    guard_tail = (growth*outside).topk(max(1,growth.shape[1]//20),dim=1).values.mean()
    gain = (output*voice).sum(1)/voice.square().sum(1).clamp_min(1e-18)
    voiced = voice.square().sum(1)>1e-18
    gain_loss = ((gain-1).square()*voiced).sum()/voiced.sum().clamp_min(1)
    # Match the softened target's crest and positive envelope flux in 10 ms
    # windows. These do not replace the original speech guard.
    def contour(audio):
        blocks = audio.unfold(-1,480,240)
        peak = blocks.abs().amax(-1)
        rms = blocks.square().mean(-1).clamp_min(1e-24).sqrt()
        return torch.log((peak/rms).clamp_min(1e-6)), rms
    crest_out,env_out = contour(output)
    crest_target,env_target = contour(target)
    event_blocks = events.unfold(-1,9,5).any(-1)[:,:crest_out.shape[1]]
    width = min(event_blocks.shape[1],crest_out.shape[1])
    crest = (((crest_out[:,:width]-crest_target[:,:width])**2)*event_blocks[:,:width]).sum()/event_blocks.sum().clamp_min(1)
    scale = (voice.square().mean(1)+(mixed-voice).square().mean(1)).sqrt().clamp_min(1e-12)[:,None]
    flux = ((torch.relu(torch.diff(env_out[:,:width]))-torch.relu(torch.diff(env_target[:,:width])))/scale).square()
    flux_loss = (flux*event_blocks[:,1:width]).sum()/event_blocks[:,1:width].sum().clamp_min(1)
    # Also match positive spectral flux on the existing 5 ms fine grid. The
    # label extends to the known tail; it does not add lookahead at inference.
    magnitudes = lambda grid: grid.square().sum(-1).clamp_min(1e-24).sqrt()
    out_magnitude,target_magnitude = magnitudes(enhanced),magnitudes(desired)
    corruption = (raw-clean).square().sum(-1).mean(-1)
    fine_hot = (corruption > corruption.amax(1,keepdim=True)*.02)&(corruption > 1e-18)
    fine_events = F.max_pool1d(F.pad(fine_hot.float()[:,None],(6,0)),7,stride=1)[:,0].bool()
    bin_scale = raw.square().sum(-1).mean((1,2)).clamp_min(1e-24).sqrt()[:,None,None]
    spectral_flux = ((torch.relu(torch.diff(out_magnitude,dim=1))-torch.relu(torch.diff(target_magnitude,dim=1)))/bin_scale).square().mean(-1)
    begin = math.ceil(warmup_samples/240)+1
    spectral_mask = fine_events[:,1:].clone();spectral_mask[:,:begin] = False;spectral_mask[:,-3:] = False
    spectral_flux_loss = (spectral_flux*spectral_mask).sum()/spectral_mask.sum().clamp_min(1)
    loss = 2.5*event_loss + regression_weight*(guard+guard_tail) + 12*gain_loss + .1*crest + .1*flux_loss + .05*spectral_flux_loss
    return loss, {'smearEvents':event_loss.detach(),'smearVoiceGuard':guard.detach(),'smearVoiceGuardTail':guard_tail.detach(),
                  'smearCrest':crest.detach(),'smearEnvelopeFlux':flux_loss.detach(),'smearSpectralFlux':spectral_flux_loss.detach(),'smearGain':gain_loss.detach()}
