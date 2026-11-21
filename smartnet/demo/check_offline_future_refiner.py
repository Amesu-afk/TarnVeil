"""Check explicit future boundary and reject accidental streaming graph export."""
import argparse
import json
import sys
from pathlib import Path
from unittest.mock import patch
import numpy as np
import torch

p=argparse.ArgumentParser(description=__doc__)
p.add_argument('--project-root',required=True)
p.add_argument('--checkpoint',required=True)
p.add_argument('--cache',required=True)
p.add_argument('--output',required=True)
a=p.parse_args()
sys.path.insert(0,str(Path(a.project_root).resolve()))
from smartnet.model import SmartNetConfig
from quiet_input_model import create_conditioned_model,apply_feature_config
torch.set_num_threads(2)
torch.manual_seed(20261104)
saved=torch.load(a.checkpoint,map_location='cpu',weights_only=True)
config=SmartNetConfig(**saved['model_config'])
base=apply_feature_config(create_conditioned_model(config,saved),saved).eval()
base.load_state_dict(saved['model'])
model=apply_feature_config(create_conditioned_model(config,{**saved,'transient_refiner':{
    'channels':16,'max_cut':.6,'complex_strength':.15,'filter_taps':3,'future_frames':2}}),saved).eval()
loaded=model.load_state_dict(saved['model'],strict=False)
assert not loaded.unexpected_keys and all(n.startswith('refiner.') for n in loaded.missing_keys)
cache=Path(a.cache)
scene=json.loads((cache/'frames.json').read_text())['cases'][0]
x=torch.from_numpy(np.fromfile(cache/(scene['id']+'-long.f32'),'float32').reshape(1,-1,513,2)[:,:64])
fine=torch.from_numpy(np.fromfile(cache/(scene['id']+'-fine.f32'),'float32').reshape(1,-1,2,257,2)[:,:64])
with torch.no_grad():
    h,q=base.initial_state(1)
    expected=base(x,h,q,fine_spectrum=fine)[0]
    h,q=model.initial_state(1)
    neutral=model(x,h,q,fine_spectrum=fine)[0]
    assert torch.equal(expected,neutral)
    model.refiner[-1].weight.normal_(0,.02)
    h,q=model.initial_state(1)
    actual=model(x,h,q,fine_spectrum=fine)[0]
    changed_x,changed_fine=x.clone(),fine.clone()
    changed_x[:,48:]*=-3
    changed_fine[:,48:]*=-3
    h,q=model.initial_state(1)
    future=model(changed_x,h,q,fine_spectrum=changed_fine)[0]
    assert torch.equal(actual[:,:94],future[:,:94])
    assert not torch.equal(actual[:,94:96],future[:,94:96])
    h,q=model.initial_state(1)
    silent=model(x*0,h,q,fine_spectrum=fine*0)[0]
    assert torch.isfinite(silent).all() and not silent.any()
blocked=False
with patch('torch.onnx.is_in_onnx_export',return_value=True):
    try:
        h,q=model.initial_state(1)
        model(x[:,:1],h,q,fine_spectrum=fine[:,:1])
    except RuntimeError as error:
        blocked='no streaming/export contract' in str(error)
assert blocked
result={'passed':True,'neutralExact':True,'futureFineFrames':2,'futureContextMs':10,
        'futureBoundaryVerified':True,'silenceExact':True,'accidentalStreamingExportBlocked':True,
        'streamingImplemented':False,'prototypeOnly':True}
Path(a.output).write_text(json.dumps(result,indent=2),encoding='utf8')
print(json.dumps(result))
