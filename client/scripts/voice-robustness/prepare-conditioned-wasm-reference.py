"""Native streaming reference for the separately checked WASM head."""
import json,sys
from pathlib import Path
import numpy as np
import onnxruntime as ort
base=Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10')
root=base/('voice-neural-basis-residual-20261023'if '--neural-basis'in sys.argv else 'voice-conditioned-residual-v2-20261023');fixture=root/'feature-fixture'
assert not(fixture/'native-mask.f32').exists()
features=np.fromfile(fixture/'expected.f32',dtype='float32').reshape(1,8,257,40)
options=ort.SessionOptions();options.intra_op_num_threads=1;options.inter_op_num_threads=1
session=ort.InferenceSession(str(root/'conditioned-3000.onnx'),options,providers=['CPUExecutionProvider'])
hidden=np.zeros((1,1,96),dtype='float32');masks=[];logits=[]
for at in range(0,40,2):
    mask,logit,hidden=session.run(None,dict(features=features[...,at:at+2].copy(),hidden=hidden));masks.append(mask);logits.append(logit)
np.concatenate(masks,1).tofile(fixture/'native-mask.f32');np.concatenate(logits,1).tofile(fixture/'native-logits.f32');hidden.tofile(fixture/'native-hidden.f32')
print(json.dumps(dict(nativeMaskValues=sum(x.size for x in masks),nativeLogitValues=sum(x.size for x in logits))))
