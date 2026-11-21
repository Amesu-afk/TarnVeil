"""Process raw public fixtures using only their causal samples, then test cascade."""
import hashlib,importlib.util,json,time
from pathlib import Path
import numpy as np
import soundfile as sf
import torch
import onnxruntime as ort
base=Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10');root=base/'voice-sample-preclick-20261022';corpus=root/'screen';corpus.mkdir();raw_out=root/'preprocessed';raw_out.mkdir()
load=lambda p:json.loads(p.read_text(encoding='utf-8'));sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest();trained=load(root/'training-result.json');assert sha(root/'preclick-1200.onnx')==trained['onnxSha256']
spec=importlib.util.spec_from_file_location('frozen_sample',root/'sample-click-model.py');module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module);torch.set_num_threads(2);model=module.SampleClickModel().eval();model.load_state_dict(torch.load(root/'preclick-1200.pt',map_location='cpu',weights_only=True));options=ort.SessionOptions();options.intra_op_num_threads=1;options.inter_op_num_threads=1;session=ort.InferenceSession(str(root/'preclick-1200.onnx'),options,providers=['CPUExecutionProvider'])
manifest=load(base/'voice-overlap-decoder-20261022/screen/cases.json');rows=[];maximum=0;timings=[]
(root/'evaluation-before-processing.json').write_text(json.dumps(dict(modelSha256=trained['onnxSha256'],referenceManifestSha256=sha(base/'voice-overlap-decoder-20261022/screen/cases.json'),scriptSha256=sha(Path(__file__)),scope='Same16 known public fixtures, no target/event positions supplied to preprocessor. Zero extra source offset:480-hop preprocessing before original primary. Files and outputs stay on C.'),indent=2))
for scene in manifest['cases']:
 original=scene['input'];x,sr=sf.read(original,dtype='float32');assert sr==48000 and len(x)%480==0;raw=torch.from_numpy(x)[None];derivative=torch.nn.functional.pad(raw[:,1:]-raw[:,:-1],(1,0))
 with torch.no_grad():features=module.normalize(raw,derivative).numpy()
 states=[s.numpy()for s in model.initial_states()];gain=np.empty(len(x),dtype='float32')
 for at in range(0,len(x),480):
  start=time.perf_counter();r=session.run(None,dict(features=features[:,:,at:at+480].copy(),**{'state_'+str(i):s for i,s in enumerate(states)}));timings.append((time.perf_counter()-start)*1000);states=r[1:];gain[at:at+480]=r[0][0]
 if not rows:
  with torch.no_grad():expected=model(torch.from_numpy(features[:,:,:4800])).numpy()[0]
  maximum=float(np.max(abs(expected-gain[:4800])));assert maximum<1e-5
 output=x*gain;assert np.isfinite(output).all()and np.max(abs(output))<1;path=raw_out/(scene['id']+'.wav');sf.write(path,output,48000,subtype='FLOAT');scene['originalInput']=original;scene['originalInputSha256']=sha(Path(original));scene['input']=str(path)
 rows.append(dict(id=scene['id'],inputSha256=scene['originalInputSha256'],preprocessedSha256=sha(path),gainMin=float(gain.min()),gainMax=float(gain.max())));print(json.dumps(rows[-1]),flush=True)
(corpus/'cases.json').write_text(json.dumps(manifest,indent=2));(root/'preprocessing.json').write_text(json.dumps(dict(rows=rows,modelSha256=trained['onnxSha256'],wholeVsStreamingMaxDifference=maximum,nativeExtraStepMedianMs=float(np.median(timings)),nativeExtraStepP95Ms=float(np.percentile(timings,95)),scope='Only raw preprocessing, not full-cascade quality or realtime browser performance. Original target files are unchanged and used only by the later scorer.'),indent=2))
