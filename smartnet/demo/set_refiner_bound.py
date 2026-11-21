"""Freeze a research-only projection variant while preserving learned weights."""
import argparse
import hashlib
import json
from pathlib import Path
import sys
import torch
import onnx

p=argparse.ArgumentParser(description=__doc__)
p.add_argument('--project-root',required=True)
p.add_argument('--checkpoint',required=True)
p.add_argument('--output',required=True)
a=p.parse_args()
sys.path.insert(0,str(Path(a.project_root).resolve()))
from smartnet.model import SmartNetConfig
from smartnet.export_onnx import SubframeExport
from quiet_input_model import create_conditioned_model,apply_feature_config
source=Path(a.checkpoint).resolve()
saved=torch.load(source,map_location='cpu',weights_only=True)
if not saved.get('transient_refiner') or saved['transient_refiner'].get('future_frames',0):
    raise ValueError('Requires an already causal transient-refiner checkpoint')
saved['transient_refiner']={**saved['transient_refiner'],'nonamplifying':True}
saved['projectionParent']={'checkpoint':str(source),'sha256':hashlib.sha256(source.read_bytes()).hexdigest(),
                          'trainedAfterProjection':False,'runtimeDefaultChanged':False}
out=Path(a.output).resolve()
out.parent.mkdir(parents=True,exist_ok=True)
torch.save(saved,out)
model=apply_feature_config(create_conditioned_model(SmartNetConfig(**saved['model_config']),saved),saved).eval()
model.load_state_dict(saved['model'])
h,q=model.initial_state(1)
graph=out.with_suffix('.onnx')
torch.onnx.export(SubframeExport(model,None),(torch.randn(1,1,513,2),h,q,torch.randn(1,1,2,257,2)),str(graph),
 input_names=['spectrum','hidden','previous_log_magnitude','fine_spectrum'],
 output_names=['enhanced','hidden_out','log_magnitude_out','auxiliary_logits'],opset_version=18,dynamo=False)
onnx.checker.check_model(onnx.load(graph))
manifest={'checkpoint':str(out),'onnx':str(graph),'onnxSha256':hashlib.sha256(graph.read_bytes()).hexdigest(),
          'productionCandidate':False,'projectionParent':saved['projectionParent']}
out.with_suffix('.json').write_text(json.dumps(manifest,indent=2),encoding='utf8')
print(json.dumps(manifest))
