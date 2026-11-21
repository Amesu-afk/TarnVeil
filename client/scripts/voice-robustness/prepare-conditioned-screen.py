"""Independent trained export check and public source manifest, no target-based tuning."""
import hashlib,importlib.util,json,shutil,sys
from pathlib import Path
import numpy as np
import torch
import onnxruntime as ort
base=Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10');root=base/('voice-neural-basis-residual-20261023'if '--neural-basis'in sys.argv else 'voice-conditioned-residual-v2-20261023')
load=lambda p:json.loads(p.read_text(encoding='utf-8'));sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
training=load(root/'training-result.json');assert sha(root/'conditioned-3000.onnx')==training['onnxSha256']
spec=importlib.util.spec_from_file_location('conditioned',root/'conditioned-residual-model.py');m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
torch.set_num_threads(2);model=m.ConditionedResidual().eval();model.load_state_dict(torch.load(root/'conditioned-3000.pt',map_location='cpu',weights_only=True))
options=ort.SessionOptions();options.intra_op_num_threads=1;options.inter_op_num_threads=1
session=ort.InferenceSession(str(root/'conditioned-3000.onnx'),options,providers=['CPUExecutionProvider'])
rng=np.random.default_rng(2026102315);raw=rng.normal(0,.02,(1,40,257,2)).astype('float32');raw[:,:4]=0
neural=raw*rng.uniform(.01,1,raw.shape).astype('float32')
with torch.no_grad():features=m.features(torch.from_numpy(raw),torch.from_numpy(neural));expected=model(features,model.initial_state())
h=model.initial_state().numpy();parts=[[],[]]
for at in range(0,40,2):
    mask,logit,h=session.run(None,dict(features=features[...,at:at+2].numpy().copy(),hidden=h));parts[0].append(mask);parts[1].append(logit)
maximum=max(float(abs(np.concatenate(parts[0],1)-expected[0].numpy()).max()),float(abs(np.concatenate(parts[1],1)-expected[1].numpy()).max()));assert maximum<1e-5
fixture=root/'feature-fixture';fixture.mkdir()
raw[0].tofile(fixture/'raw.f32');neural[0].tofile(fixture/'neural.f32');features.numpy().tofile(fixture/'expected.f32')
(root/'export-checks.json').write_text(json.dumps(dict(trainedPytorchVsStreamingOnnxMaxDifference=maximum,modelSha256=training['onnxSha256']),indent=2))
corpus=root/'screen';corpus.mkdir();source=load(base/'voice-noise-component-20261023/screen/cases.json')
for scene in source['cases']:
    scene['input']=scene['originalInput'];assert sha(Path(scene['input']))==scene['originalInputSha256']
(corpus/'cases.json').write_text(json.dumps(source,indent=2));shutil.copyfile(Path(__file__),root/Path(__file__).name)
print(json.dumps(dict(exportMaxDifference=maximum,scenes=len(source['cases']),fixtureFrames=40)))
