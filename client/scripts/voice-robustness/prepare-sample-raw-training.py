"""Freeze a raw-carrier residual trial; same public sampling and temporal states."""
import hashlib,json
from pathlib import Path
base=Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10');parent=base/'voice-sample-click-20261022';root=base/'voice-sample-raw-20261022';root.mkdir()
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest();plan=json.loads((parent/'plan-before-training.json').read_text());source=parent/'train-sample-click.py';assert sha(source)==plan['trainerSha256'];s=source.read_text(encoding='utf-8')
def once(a,b):
 global s
 assert s.count(a)==1,a
 s=s.replace(a,b)
once("out=base/'voice-sample-click-20261022';out.mkdir()","out=base/'voice-sample-raw-20261022/run';out.mkdir()")
once("checked=module.checks();loss_checks=losses.checks();torch.manual_seed(2026102267)","checked=module.checks('raw_residual');loss_checks=losses.checks();torch.manual_seed(2026102267)")
once('steps=800,snapshots=[800]','steps=1200,snapshots=[1200]')
once("model=module.SampleClickModel().cuda().train()","model=module.SampleClickModel('raw_residual').cuda().train()")
once('dict(steps=800,trainable=','dict(steps=1200,trainable=')
once('for step in range(1,801):','for step in range(1,1201):')
once('output=before*gain;clean_output=reference*clean_gain','output=before+raw*gain;clean_output=reference+clean_raw*clean_gain')
once('noise_identity=losses.local_voice_error(output[1:2]-before[1:2],before[1:2])','noise_scale=(before[1].square().mean()+raw[1].square().mean()*.0001).clamp_min(1e-18)\n noise_identity=torch.log1p(output[1].square().mean()/noise_scale)')
once('if step==1:assert float(clean.detach())==float(noise_identity.detach())==float(outside.detach())==0','if step==1:assert float(clean.detach())==float(outside.detach())==0')
assert s.count("out/'sample-800.pt'")==2;s=s.replace("out/'sample-800.pt'","out/'sample-1200.pt'")
assert s.count("out/'sample-800.onnx'")==2;s=s.replace("out/'sample-800.onnx'","out/'sample-1200.onnx'")
once("output_names=['gain']","output_names=['correction_coefficient']")
once('One final800 sample-domain model','One final1200 sample-domain raw-carrier model')
once('noiseOnlyIdentity=32','noiseOnlyToZero=32')
once("additionalNetwork=True,","additionalNetwork=True,correctionCarrier='aligned_raw',coefficientBound=.5,")
once('modelSourceSha256=sha(scripts/\'sample-click-model.py\')','modelSourceSha256=sha(scripts/\'sample-click-model.py\')') if False else None
trainer=root/'trainer-frozen.py';trainer.write_text(s,encoding='utf-8')
(root/'preparation.json').write_text(json.dumps(dict(trainerSha256=sha(trainer),parentTrainerSha256=sha(source),mode='output=accepted_base+coefficient*aligned_raw',coefficientBound=.5,seed=2026102267,steps=1200,scope='One fixed raw-carrier experiment after multiplicative sample mask had no meaningful click gain. No targets at inference, private voice or checkpoint selection; input/history normalization and public source set unchanged.'),indent=2));print(trainer)
