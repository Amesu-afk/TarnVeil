"""Distinguish failed quality hypotheses from model-export errors."""
import hashlib,importlib.util,json,sys
from pathlib import Path
import numpy as np
import torch
import onnxruntime as ort
base=Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10')
sys.path.insert(0,'E:/TarnVeil_GTCRN_Training/smartnet');from smartnet.model import SmartNetConfig,TarnVeilSmartNet
torch.set_num_threads(2);torch.manual_seed(2026102247);rng=np.random.default_rng(2026102247)
options=ort.SessionOptions();options.intra_op_num_threads=1;options.inter_op_num_threads=1
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
rows=[]
for root,stem,phase in [(base/'voice-overlap-decoder-20261022','decoder-400',False),(base/'voice-overlap-general-20261022/run-v2','general-2000',True)]:
 checkpoint=torch.load(root/(stem+'.pt'),map_location='cpu',weights_only=True);config=SmartNetConfig(**checkpoint['model_config'])
 if phase:
  spec=importlib.util.spec_from_file_location('frozen_phase',root/'fine_phase_model.py');module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module);model=module.create_fine_phase(config,checkpoint['model']).eval()
 else:model=TarnVeilSmartNet(config).eval();model.load_state_dict(checkpoint['model'])
 session=ort.InferenceSession(str(root/(stem+'.onnx')),options,providers=['CPUExecutionProvider']);maximum=0;aux_max=0
 for level in [1.,.03125,0.]:
  h,q=model.initial_state(1);nh,nq=h.numpy().copy(),q.numpy().copy()
  for i in range(8):
   long=rng.normal(0,.1,(1,1,513,2)).astype('float32')*level;fine=rng.normal(0,.1,(1,1,2,257,2)).astype('float32')*level
   with torch.no_grad():y,h,q,aux=model(torch.from_numpy(long),h,q,fine_spectrum=torch.from_numpy(fine))
   result=session.run(None,dict(spectrum=long,fine_spectrum=fine,hidden=nh,previous_log_magnitude=nq));nh,nq=result[1],result[2]
   maximum=max(maximum,float(np.max(abs(y.numpy()-result[0]))),float(np.max(abs(h.numpy()-nh))))
   aux_max=max(aux_max,float(np.max(abs(aux.numpy()-result[3]))))
 assert maximum<1e-4 and aux_max<1e-4
 long=torch.tensor(rng.normal(0,.1,(1,6,513,2)).astype('float32'));fine=torch.tensor(rng.normal(0,.1,(1,6,2,257,2)).astype('float32'));h,q=model.initial_state(1)
 with torch.no_grad():
  original=model(long,h,q,fine_spectrum=fine)[0];changed_long=long.clone();changed_fine=fine.clone();changed_long[:,3:]*=-2;changed_fine[:,3:]*=3;changed=model(changed_long,h,q,fine_spectrum=changed_fine)[0]
 assert torch.equal(original[:,:6],changed[:,:6])
 row=dict(model=stem,onnxSha256=sha(root/(stem+'.onnx')),maxStreamingNativeOnnxDifference=maximum,maxAuxiliaryDifference=aux_max,futureDoesNotChangePrefix=True,framesTested=24,levels=[1,.03125,0],scope='Export/causality check only; does not override failed quality gates or prove browser load/device performance.')
 (root/'export-checks.json').write_text(json.dumps(row,indent=2));rows.append(row)
print(json.dumps(rows,indent=2))
