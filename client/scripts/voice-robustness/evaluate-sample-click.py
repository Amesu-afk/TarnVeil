"""Stateful per-sample post-model correction on frozen public development audio."""
import argparse,hashlib,importlib.util,json,time
from pathlib import Path
import numpy as np
import soundfile as sf
import torch
import onnxruntime as ort
base=Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10');p=argparse.ArgumentParser();p.add_argument('--root',default=str(base/'voice-sample-click-20261022'));p.add_argument('--stem',default='sample-800');p.add_argument('--mode',choices=['gain','raw_residual'],default='gain');p.add_argument('--candidate',default='sample800');args=p.parse_args();root=Path(args.root);corpus=root/'screen';corpus.mkdir()
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest();load=lambda p:json.loads(p.read_text(encoding='utf-8'))
training=load(root/'training-result.json');assert sha(root/(args.stem+'.onnx'))==training['onnxSha256']
spec=importlib.util.spec_from_file_location('frozen_sample',root/'sample-click-model.py');module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
torch.set_num_threads(2);model=(module.SampleClickModel(args.mode)if args.mode!='gain'else module.SampleClickModel()).eval();model.load_state_dict(torch.load(root/(args.stem+'.pt'),map_location='cpu',weights_only=True))
options=ort.SessionOptions();options.intra_op_num_threads=1;options.inter_op_num_threads=1;session=ort.InferenceSession(str(root/(args.stem+'.onnx')),options,providers=['CPUExecutionProvider'])
rng=np.random.default_rng(2026102269);test=rng.normal(0,.2,(1,2,480*8)).astype('float32');states=[x.numpy()for x in model.initial_states()];parts=[];maximum=0
with torch.no_grad():full=model(torch.from_numpy(test)).numpy()
for at in range(0,test.shape[-1],480):
 result=session.run(None,dict(features=test[:,:,at:at+480].copy(),**{'state_'+str(i):s for i,s in enumerate(states)}));parts.append(result[0]);states=result[1:]
maximum=float(np.max(abs(full-np.concatenate(parts,axis=-1))));assert maximum<1e-5
check=dict(wholePytorchVsStreamingOnnxMaxDifference=maximum,baseModelReusedNoNewInference=True,cnnPastSampleContext=13+4*sum(2*d for d in module.DILATIONS),rmsWindowSamples=4800,withinAlreadyAvailableHopFutureSamples=3,sourcePrefix=304,scope='Extra small network, nativeCPU proof only; full browser deadlines require a separate test if quality passes.')
(root/'export-checks.json').write_text(json.dumps(check,indent=2))
manifest=load(base/'voice-overlap-decoder-20261022/screen/cases.json');(corpus/'cases.json').write_text(json.dumps(manifest,indent=2));out=corpus/args.candidate;out.mkdir();rows=[];times=[]
(root/'evaluation-before-processing.json').write_text(json.dumps(dict(modelSha256=training['onnxSha256'],manifestSha256=sha(corpus/'cases.json'),scriptSha256=sha(Path(__file__)),scope='Same16 exposed public scenes. Reuses SHA-checked accepted WASM baseline; adds304 exact zero startup samples and flush to preserve emitted480-hop phase. No private recording or target-driven inference.'),indent=2))
for scene in manifest['cases']:
 p=Path(scene['baselineFile']);assert sha(p)==scene['baselineRecord']['sha256']
 raw,sr=sf.read(scene['input'],dtype='float32');before,_=sf.read(p,dtype='float32');assert sr==48000 and not np.any(raw[:480])and not np.any(before[:480])and not np.any(before[-480:])
 count=int(np.ceil((len(raw)+304)/480)*480);x=np.zeros(count,dtype='float32');y=np.zeros(count,dtype='float32');x[304:304+len(raw)]=raw;y[304:304+len(raw)]=before
 with torch.no_grad():features=module.normalize(torch.from_numpy(x)[None],torch.from_numpy(y)[None]).numpy()
 states=[t.numpy()for t in model.initial_states()];gain=np.empty(count,dtype='float32')
 for at in range(0,count,480):
  start=time.perf_counter();r=session.run(None,dict(features=features[:,:,at:at+480].copy(),**{'state_'+str(i):s for i,s in enumerate(states)}));times.append((time.perf_counter()-start)*1000);gain[at:at+480]=r[0][0];states=r[1:]
 assert np.isfinite(gain).all()
 if args.mode=='gain':assert np.min(gain)>=.25 and np.max(gain)<=1.75
 else:assert np.min(gain)>=-.5 and np.max(gain)<=.5
 output=(y*gain if args.mode=='gain'else y+x*gain)[304:304+len(raw)];path=out/(scene['id']+'.wav');sf.write(path,output,48000,subtype='FLOAT')
 # Existing speech evidence belongs to the unchanged primary model.
 side=scene['baselineRecord'].get('speechFile');speech={}
 if side:
  source=p.parent/side;target=out/(scene['id']+'-speech.json');target.write_bytes(source.read_bytes());speech=dict(speechFile=target.name,speechSha256=sha(target))
 row=dict(id=scene['id'],inputSha256=sha(Path(scene['input'])),sha256=sha(path),outputMode=args.mode,minimumModelOutput=float(gain.min()),maximumModelOutput=float(gain.max()),baselineSha256=sha(p),**speech);rows.append(row);print(json.dumps(row),flush=True)
(out/'run.json').write_text(json.dumps(dict(modelSha256=training['onnxSha256'],corpusSha256=sha(corpus/'cases.json'),profile='protect12-bounded-v1',complete=True,rows=rows,scope='Accepted original WASM primary output plus small nativeONNX sample mask. Old primary speech/quiet guard unchanged; no browser performance or device evidence.'),indent=2))
(root/'runtime-cost-native.json').write_text(json.dumps(dict(calls=len(times),stepMedianMs=float(np.median(times)),stepP95Ms=float(np.percentile(times,95)),stepMaxMs=max(times),scope='Only additional nativeCPU model on this run; excludes base model,DSP,worker transfer, browser scheduling. Not a WebAudio deadline proof.'),indent=2));print(json.dumps(check),flush=True)
