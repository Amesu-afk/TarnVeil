import json
import numpy as np
import torch
from smear_target import hann_click_target
from smear_quality_loss import smear_quality_loss
from wave_tail_loss import FineSynthesis

torch.set_num_threads(2)
voice = (.1*np.sin(np.arange(48000)*2*np.pi*220/48000)).astype('float32')
noise = np.zeros_like(voice);noise[12000] = .1
desired,rows = hann_click_target(noise,voice)
assert len(rows)==1 and abs(rows[0]['energy']/rows[0]['renderedEnergy']-1)<1e-9
assert np.max(abs(desired-voice)) < .01 and np.max(abs(noise)) == np.float32(.1)
assert np.array_equal(desired[:11904],voice[:11904])
silent,silent_rows = hann_click_target(noise,voice*0)
assert not silent_rows and not silent.any()
quiet,_ = hann_click_target(noise*.0316227766,voice*.0316227766)
assert np.allclose(quiet,desired*.0316227766,atol=1e-8)
torch.manual_seed(77)
clean_wave = torch.randn(2,160,512)*.02
click = torch.zeros_like(clean_wave);click[:,60,240:248] = .1
soft = torch.zeros_like(clean_wave);soft[:,60:65,250:300] = .002
fft = lambda x: torch.view_as_real(torch.fft.rfft(x))
clean,raw,target = fft(clean_wave),fft(clean_wave+click),fft(clean_wave+soft)
enhanced = raw.clone().requires_grad_(True)
synth = FineSynthesis()
loss,metrics = smear_quality_loss(synth,enhanced,clean,target,raw,clean,clean,torch.ones(2))
loss.backward()
assert torch.isfinite(enhanced.grad).all() and enhanced.grad.abs().sum()>0
damage,damaged = smear_quality_loss(synth,clean*.8,clean,target,raw,clean,clean,torch.ones(2))
assert damaged['smearVoiceGuard'] > 0
silent_output = (clean*0).requires_grad_(True)
zero,_ = smear_quality_loss(synth,silent_output,clean*0,clean*0,clean*0,clean*0,clean*0,torch.ones(2))
assert zero==0
zero.backward()
assert torch.isfinite(silent_output.grad).all()
print(json.dumps({'passed':True,'eventEnergyPreservedBeforeMix':True,'cleanVoiceNotFiltered':True,
                  'quietScales':True,'silenceTargetRemainsZero':True,'finiteGradient':True,'originalVoiceGuardActive':True,
                  'fluxTerms':['positive RMS envelope flux','positive fine-grid spectral flux']}))
