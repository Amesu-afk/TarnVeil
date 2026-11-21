import argparse,hashlib,json,subprocess,sys
from pathlib import Path
import numpy as np
import torch
import onnxruntime as ort
import soundfile as sf
p=argparse.ArgumentParser();p.add_argument('output');a=p.parse_args();out=Path(a.output).resolve();repo=Path(__file__).resolve().parents[3];project=Path('E:/TarnVeil_GTCRN_Training/smartnet');sys.path.insert(0,str(project));from smartnet.model import SmartNetConfig,TarnVeilSmartNet
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest();torch.set_num_threads(2);rng=np.random.default_rng(2026102110)
parent=torch.load(project/'runs/smartnet-v54-psa-long-20260824-173527/checkpoint-80000.pt',weights_only=True,map_location='cpu');selection=json.loads((out/'selection.json').read_text(encoding='utf-8'));rows=[]
options=ort.SessionOptions();options.intra_op_num_threads=1;options.inter_op_num_threads=1
for step in selection['snapshots']:
 checkpoint=torch.load(out/f'encoder-{step}.pt',weights_only=True,map_location='cpu');assert checkpoint['model_config']==parent['model_config'];changed=[k for k,v in checkpoint['model'].items()if k not in parent['model']or not torch.equal(v,parent['model'][k])];assert changed and set(changed)<=set(selection['trainableNames'])
 if checkpoint.get('feature_variant')=='fine-phase-v1':
  from fine_phase_model import create_fine_phase
  assert sha(Path(__file__).with_name('fine_phase_model.py'))==selection['featureVariantHelperSha256'];model=create_fine_phase(SmartNetConfig(**checkpoint['model_config']),checkpoint['model']).eval()
 else:model=TarnVeilSmartNet(SmartNetConfig(**checkpoint['model_config'])).eval();model.load_state_dict(checkpoint['model'])
 session=ort.InferenceSession(str(out/f'encoder-{step}.onnx'),options,providers=['CPUExecutionProvider']);maximum=0
 for level in [1,.03125,0]:
  h,q=model.initial_state(1);nh=h.numpy().copy();nq=q.numpy().copy()
  for _ in range(8):
   long=rng.normal(0,.1,(1,1,513,2)).astype('float32')*level;fine=rng.normal(0,.1,(1,1,2,257,2)).astype('float32')*level
   with torch.no_grad():y,h,q,_=model(torch.from_numpy(long),h,q,fine_spectrum=torch.from_numpy(fine))
   result=session.run(None,{'spectrum':long,'fine_spectrum':fine,'hidden':nh,'previous_log_magnitude':nq});nh,nq=result[1],result[2];maximum=max(maximum,float(abs(y.numpy()-result[0]).max()),float(abs(h.numpy()-nh).max()))
 assert maximum<1e-4,maximum
 long=torch.from_numpy(rng.normal(0,.1,(1,6,513,2)).astype('float32'));fine=torch.from_numpy(rng.normal(0,.1,(1,6,2,257,2)).astype('float32'));h,q=model.initial_state(1)
 with torch.no_grad():y=model(long,h,q,fine_spectrum=fine)[0];future=long.clone();future[:,3:]*=-2;ff=fine.clone();ff[:,3:]*=3;changed_future=model(future,h,q,fine_spectrum=ff)[0]
 assert torch.equal(y[:,:6],changed_future[:,:6])
 rows.append({'step':step,'onnxSha256':sha(out/f'encoder-{step}.onnx'),'frozenWeightsExact':True,'nonEncoderWeightsExact':all(k.startswith('encoder')for k in changed),'decoderAndMaskHeadExact':all(not k.startswith(('decoder','mask_head.'))for k in changed),'changedTensorCount':len(changed),'maxStreamingNativeOnnxDifference':maximum,'futureDoesNotChangePrefix':True})
x=(rng.normal(0,.01,3840)+.05*np.sin(np.arange(3840)*.037)).astype('float32');sf.write(out/'grid-check.wav',x,48000,subtype='FLOAT')
subprocess.run(['node','--experimental-transform-types','--no-warnings',str(Path(__file__).with_name('dump-quiet-click-features.mjs')),str(out/'grid-check.wav'),str(out/'grid-client')],cwd=repo,check=True,capture_output=True)
wave=torch.from_numpy(x)[None];long=torch.view_as_real(torch.stft(torch.nn.functional.pad(wave,(544,0)),1024,480,960,torch.hann_window(960),center=False,return_complex=True).transpose(1,2)).numpy().reshape(-1);fine=torch.view_as_real(torch.stft(torch.nn.functional.pad(wave,(304,0)),512,240,480,torch.hann_window(480),center=False,return_complex=True).transpose(1,2)).numpy().reshape(-1)
grid=[]
for name,native in [('long',long),('fine',fine)]:
 client=np.fromfile(out/f'grid-client-{name}.f32',dtype='float32');difference=native-client;maximum=float(abs(difference).max());relative=float(np.sqrt(np.mean(difference**2))/np.sqrt(np.mean(client**2)));assert maximum<1e-4 and relative<1e-6;grid.append({'grid':name,'maxDifference':maximum,'relativeRmsDifference':relative})
(out/'model-checks.json').write_text(json.dumps({'candidates':rows,'causalTrainingGridAgainstClient':grid,'boundary':'Export/causality/frozen-weight checks only, not quality or device acceptance.'},indent=2),encoding='utf-8');print(json.dumps({'candidates':rows,'grids':grid},indent=2))
