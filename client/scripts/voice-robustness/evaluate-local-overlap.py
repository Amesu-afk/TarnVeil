"""Evaluate the single frozen local mask on68 exposed development scenes."""
import hashlib,importlib.util,json,time
from pathlib import Path
import numpy as np
import soundfile as sf
import torch
import onnxruntime as ort

base=Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10')
root=base/'voice-overlap-localnet-20261022';out=root/'evaluation';out.mkdir()
load=lambda p:json.loads(p.read_text(encoding='utf-8'));sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
db=lambda x:float(20*np.log10(max(float(x),1e-20)));rms=lambda x:float(np.sqrt(np.mean(x*x)))
trained=load(root/'training-result.json');assert sha(root/'local-mask-600.pt')==trained['checkpointSha256'] and sha(root/'local-mask-600.onnx')==trained['onnxSha256']
script=root/'local-overlap-mask.py';assert sha(script)==load(root/'plan-before-training.json')['modelSourceSha256']
spec=importlib.util.spec_from_file_location('net',script);net=importlib.util.module_from_spec(spec);spec.loader.exec_module(net)
torch.set_num_threads(2);model=net.LocalOverlapMask().eval();model.load_state_dict(torch.load(root/'local-mask-600.pt',map_location='cpu',weights_only=True))
options=ort.SessionOptions();options.intra_op_num_threads=1;options.inter_op_num_threads=1
session=ort.InferenceSession(str(root/'local-mask-600.onnx'),options,providers=['CPUExecutionProvider'])
random=torch.randn(1,3,32,257)
with torch.no_grad():gold=model(random).numpy()
onnx=session.run(None,{'features':random.numpy()})[0];parity=float(np.max(abs(gold-onnx)));assert parity<2e-6
corpora=[Path('output/voice-quiet-click-repair-20261021/development/click').resolve(),base/'voice-click-fused-reserve-20261022/click']
(out/'protocol-before-scoring.json').write_text(json.dumps(dict(modelSha256=trained['onnxSha256'],scriptSha256=sha(Path(__file__)),corpora=[dict(path=str(p),sha256=sha(p/'cases.json'))for p in corpora],onnxPytorchMaxDifference=parity,scope='Fixed final600 snapshot. Raw waveform features only infer a mask. Enhanced repair1600 phase preserved. Public reused development, target/event positions used only to score. No private audio, parameter selection, browser scheduling or deployment claim.'),indent=2))
rows=[];impacts=[];times=[]
def read(p):
 x,sr=sf.read(p,dtype='float32');assert sr==48000 and np.isfinite(x).all();return x
for corpus in corpora:
 manifest=load(corpus/'cases.json');run=load(corpus/'quiet-repair1600/run.json')
 assert run['modelSha256']=='622fcdf43682d3d6a2562360e76a85888e350d391112750ec8a16a9aaeb71d13'
 for scene in manifest['cases']:
  ident=scene['id'];record=next(r for r in run['rows']if r['id']==ident);path=corpus/'quiet-repair1600'/(ident+'.wav');assert sha(path)==record['sha256']
  raw,target,before=read(corpus/scene['input']),read(corpus/scene['target']),read(path)
  with torch.no_grad():
   z=net.spectra(torch.from_numpy(raw)[None]);feat=net.features(z).numpy();mask=np.empty((1,feat.shape[2],257),dtype='float32')
   for start in range(0,feat.shape[2],128):
    lo=max(0,start-3);hi=min(feat.shape[2],start+128+3);t=time.perf_counter();v=session.run(None,{'features':feat[:,:,lo:hi].copy()})[0];times.append((time.perf_counter()-t)*1000)
    count=min(128,feat.shape[2]-start);mask[:,start:start+count]=v[:,start-lo:start-lo+count]
   enhanced=net.spectra(torch.from_numpy(before)[None]);delta=net.synthesize_delta(enhanced,torch.from_numpy(mask),len(before))[0].numpy();after=before+delta
  assert np.isfinite(after).all() and np.max(abs(after))<1
  sf.write(out/(ident+'.wav'),after,48000,subtype='FLOAT')
  before=before.astype('float64');after=after.astype('float64');target=target.astype('float64');sl=slice(144000,336000)
  local=[]
  for start in range(144000,336000,4800):
   s=slice(start,start+4800);local.append(dict(start=start/48000,targetRmsDbfs=db(rms(target[s])),errorGainDb=db(rms(before[s]-target[s]))-db(rms(after[s]-target[s]))))
  rows.append(dict(id=ident,kind=scene['kind'],attenuationDb=scene['attenuationDb'],speechErrorGainDb=db(rms(before[sl]-target[sl]))-db(rms(after[sl]-target[sl])),worst100ms=min(local,key=lambda r:r['errorGainDb']),minimumMask=float(np.min(mask)),meanMask=float(np.mean(mask)),outputSha256=sha(out/(ident+'.wav'))))
  if scene['kind']=='mixture':
   for event in scene['events']:
    lo,hi=event-480,event+5760
    if not(3.2*48000<lo<hi<6.8*48000):continue
    sl=slice(lo,hi)
    if rms(target[sl])<10**((-42-scene['attenuationDb'])/20):continue
    impacts.append(dict(id=ident,event=event,errorPeakGainDb=db(np.max(abs(before[sl]-target[sl])))-db(np.max(abs(after[sl]-target[sl]))),errorRmsGainDb=db(rms(before[sl]-target[sl]))-db(rms(after[sl]-target[sl]))))
  print(json.dumps(dict(id=ident,speechErrorGainDb=rows[-1]['speechErrorGainDb'],worst100ms=rows[-1]['worst100ms']['errorGainDb'])),flush=True)
clean=[r for r in rows if r['kind']=='control'];gains=[r['errorPeakGainDb']for r in impacts]
summary=dict(scenes=len(rows),speechClickEvents=len(gains),cleanWorstWholeErrorGainDb=min(r['speechErrorGainDb']for r in clean),cleanWorst100msErrorGainDb=min(r['worst100ms']['errorGainDb']for r in clean),speechClickPeakGainMedianDb=float(np.median(gains)),speechClickPeakGainP10Db=float(np.percentile(gains,10)),speechClickPeakGainMinimumDb=min(gains),speechClickEventsImprovedOver1Db=sum(g>1 for g in gains),onnxPytorchMaxDifference=parity,onnx128FrameBatchMsMedian=float(np.median(times)),onnx128FrameBatchMsMax=max(times))
gates=dict(cleanWhole=summary['cleanWorstWholeErrorGainDb']>=-.2,clean100ms=summary['cleanWorst100msErrorGainDb']>=-1,overlapMedian=summary['speechClickPeakGainMedianDb']>=1,overlapP10=summary['speechClickPeakGainP10Db']>=-.2)
(out/'results.json').write_text(json.dumps(dict(summary=summary,gates=gates,allPassed=all(gates.values()),rows=rows,impacts=impacts),indent=2));print(json.dumps(dict(summary=summary,gates=gates)),flush=True)
