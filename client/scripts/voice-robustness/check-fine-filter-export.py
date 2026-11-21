"""Independent exported coefficients, recurrence and fine-history parity."""
import argparse,hashlib,importlib.util,json,sys
from pathlib import Path
import numpy as np
import torch
import onnxruntime as ort
p=argparse.ArgumentParser();p.add_argument('--root',default='E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10/voice-fine-filter-20261022');p.add_argument('--stem',default='filter-800');args=p.parse_args();root=Path(args.root)
sys.path.insert(0,'E:/TarnVeil_GTCRN_Training/smartnet');from smartnet.model import SmartNetConfig
spec=importlib.util.spec_from_file_location('frozen_filter',root/'causal-fine-filter-model.py');module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
checkpoint=torch.load(root/(args.stem+'.pt'),map_location='cpu',weights_only=True);state=checkpoint['model'];base={k[5:]:v for k,v in state.items()if k.startswith('base.')};model=module.CausalFineFilter(SmartNetConfig(**checkpoint['model_config']),base).eval();model.load_state_dict(state)
torch.set_num_threads(2);rng=np.random.default_rng(2026102253);options=ort.SessionOptions();options.intra_op_num_threads=1;options.inter_op_num_threads=1;session=ort.InferenceSession(str(root/(args.stem+'.onnx')),options,providers=['CPUExecutionProvider']);maximum=coeff_max=stream_max=0
for level in [1.,.03125,0.]:
 h,q=model.base.initial_state(1);nh,nq=h.numpy().copy(),q.numpy().copy();history=None;streamed=[]
 long=torch.tensor(rng.normal(0,.1,(1,8,513,2)).astype('float32')*level);fine=torch.tensor(rng.normal(0,.1,(1,8,2,257,2)).astype('float32')*level)
 with torch.no_grad():full=model(long,h,q,fine)[0]
 for i in range(8):
  inputs=long[:,i:i+1],fine[:,i:i+1]
  with torch.no_grad():base,h,q,aux,c=model.predict(inputs[0],h,q,inputs[1]);output,history=module.apply_filter(base,inputs[1].reshape(1,2,257,2),c,history)
  streamed.append(output)
  result=session.run(None,dict(spectrum=inputs[0].numpy(),fine_spectrum=inputs[1].numpy(),hidden=nh,previous_log_magnitude=nq));nh,nq=result[1],result[2]
  maximum=max(maximum,float(np.max(abs(result[0]-base.numpy()))),float(np.max(abs(result[1]-h.numpy()))),float(np.max(abs(result[3]-aux.numpy()))));coeff_max=max(coeff_max,float(np.max(abs(result[4]-c.numpy()))))
 stream_max=max(stream_max,float((full-torch.cat(streamed,dim=1)).abs().max()))
assert maximum<1e-4 and coeff_max<1e-5 and stream_max<1e-4
h,q=model.base.initial_state(1)
with torch.no_grad():
 baseline=model(long,h,q,fine)[0];future_long=long.clone();future_fine=fine.clone();future_long[:,3:]+=1;future_fine[:,3:]*=-2;future=model(future_long,h,q,future_fine)[0]
 assert torch.equal(baseline[:,:6],future[:,:6])
result=dict(maxNativeOnnxBaseStateAuxDifference=maximum,maxNativeOnnxCoefficientDifference=coeff_max,maxWholeVsStreamingFilteredSpectrumDifference=stream_max,futureDoesNotChangePrefix=True,levels=[1,.03125,0],onnxSha256=hashlib.sha256((root/(args.stem+'.onnx')).read_bytes()).hexdigest(),scope='Base states and coefficients checked on24 exported streaming hops plus independent Python past-fine history. JS history checked separately with nonzero random fixtures. This is not quality, browser deadline or device acceptance.')
(root/'export-checks.json').write_text(json.dumps(result,indent=2));print(json.dumps(result,indent=2))
