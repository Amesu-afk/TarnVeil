"""Check the actual-speech objective, finite gradients and quiet-level scaling."""
import json
import torch
from wave_tail_loss import FineSynthesis
from relative_quality_loss import relative_quality_loss
torch.set_num_threads(2)
torch.manual_seed(20261110)
synth=FineSynthesis()
clean=torch.randn(2,160,257,2)*.1
noise=torch.randn_like(clean)*.03
production,previous=clean*.95,clean*.9
perfect,_=relative_quality_loss(synth,clean,clean,clean+noise,production,previous,torch.ones(2))
assert perfect.item()==0
output=(clean+noise).clone().requires_grad_(True)
loss,_=relative_quality_loss(synth,output,clean,clean+noise,production,previous,torch.ones(2))
loss.backward()
assert torch.isfinite(output.grad).all() and output.grad.abs().sum()>0
rows=[]
for level in [10**(-15/20),10**(-30/20)]:
    quiet,_=relative_quality_loss(synth,output*level,clean*level,(clean+noise)*level,
                                  production*level,previous*level,torch.ones(2)*level)
    difference=abs(float(quiet.detach()-loss.detach()))
    assert difference<1e-4
    rows.append({'level':level,'maxLossDifference':difference})
_,damaged=relative_quality_loss(synth,clean*.8,clean,clean,production,previous,torch.ones(2))
_,improved=relative_quality_loss(synth,clean,clean,clean,production,previous,torch.ones(2))
assert damaged['qualityVoiceGuard']>0 and improved['qualityVoiceGuard']==0
zero,_=relative_quality_loss(synth,clean*0,clean*0,clean*0,clean*0,clean*0,torch.ones(2))
assert zero.item()==0
print(json.dumps({'passed':True,'originalCleanTargetPerfectLoss':perfect.item(),
                  'gradientFinite':True,'quietScaleChecks':rows,'voiceDamagePenalized':True,
                  'originalSpeechImprovementAllowed':True,'silentLoss':zero.item(),
                  'qualityBoundary':'Formula checks do not establish audible improvement'}))
