"""Expose original final-head tensors without changing the shipped ONNX graph."""
import argparse, hashlib, json, shutil
from pathlib import Path
import onnx
from onnx import helper, TensorProto

p=argparse.ArgumentParser();p.add_argument('lab',type=Path);p.add_argument('output',type=Path);a=p.parse_args()
repo=Path(__file__).resolve().parents[3];scripts=Path(__file__).parent;root=a.output;root.mkdir()
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
source=repo/'client/smartnet-assets/smartnet-v54-clicks-v1.onnx'
assert sha(source)=='622fcdf43682d3d6a2562360e76a85888e350d391112750ec8a16a9aaeb71d13'
manifest=a.lab/'voice-input-noise-learnability-v2-20261024/cases.json'
data=json.loads(manifest.read_text(encoding='utf-8'));assert len(data['cases'])==72
for s in data['cases']:
    for key in ['input','target','noise']:assert sha(Path(s[key]))==s[key+'Sha256']
model=onnx.load(source);original_nodes=[n.SerializeToString()for n in model.graph.node];original_weights=[w.SerializeToString()for w in model.graph.initializer]
head=next(n for n in model.graph.node if n.op_type=='Conv'and any(i.endswith('mask_head.weight')for i in n.input))
decoded,logits=head.input[0],head.output[0]
model.graph.output.extend([helper.make_tensor_value_info(decoded,TensorProto.FLOAT,[1,48,257]),helper.make_tensor_value_info(logits,TensorProto.FLOAT,[1,6,257])])
assert original_nodes==[n.SerializeToString()for n in model.graph.node]and original_weights==[w.SerializeToString()for w in model.graph.initializer]
onnx.checker.check_model(model);path=root/'current-with-head-outputs.onnx';onnx.save(model,path)
plan=dict(modelSha256=sha(source),debugModelSha256=sha(path),sourceManifestSha256=sha(manifest),cases=data['cases'],decodedName=decoded,logitsName=logits,
          nodesAndWeightsUnchanged=True,steps=1600,snapshots=[1600],seed=2026102402,
          trainable='Only attenuation rows0/3 of the original6x48x5 mask head, if the oracle gate passes. Frozen full-history encoder/GRU/decoder, imaginary/residual rows and auxiliary probabilities.',
          contrastWithOldLogit='Old20261022 logit objective used zero-noise gain BCE and strong teacher-foreground preservation. New target is the per-bin continuous phase-sensitive optimal attenuation with existing real/imaginary residuals held fixed; use original teacher logits on clean controls and outside actual noise support. No noise source at inference.',
          oracle='Only modify bins in physical-noise-support frames. Project known clean complex spectrum onto raw spectrum while retaining current complex residual; clamp attenuation to[1e-4,1-1e-4], keep old bin unless local complex error decreases. This uses unavailable clean/noise references and is only a representability check.',
          gates=dict(oracleMedianEventFullErrorRmsGainMinDb=1,trainCorrectionFitMinDb=3,cleanWholeRegressionMaxDb=.2,clean100msRegressionMaxDb=1,quietWholeMixtureRegressionMaxDb=.2),
          wasmOriginalDebugMaximumPcmDifference=1e-7,
          boundary='Known48 train/24 development scenes, including mouse and keyboard. No reserved voices, personal training, new capture, product changes or deployment. Neural+quiet-guard stage only: integrated pause envelope, leveler, captureAEC, codec, browser scheduling and physical latency excluded. Oracle is not a working suppressor; learning is not quality acceptance.')
(root/'plan-before-render.json').write_text(json.dumps(plan,indent=2),encoding='utf-8')
for name in [Path(__file__).name,'cache-continuous-logit.mjs','continuous-logit-target.mjs','continuous-logit-target.test.mjs']:
    shutil.copyfile(scripts/name,root/name)
print(json.dumps(dict(root=str(root),decoded=decoded,logits=logits,cases=72),indent=2))
