"""Inspect existing speech logits without changing masks or the runtime."""
import hashlib,json,sys
from pathlib import Path
import numpy as np
import soundfile as sf
import torch
repo=Path(__file__).resolve().parents[3];project=Path('E:/TarnVeil_GTCRN_Training/smartnet');sys.path.insert(0,str(project));from smartnet.model import SmartNetConfig,TarnVeilSmartNet
root=repo/'output/voice-quiet-click-model-v3-20261021';corpus=root/'development/click';out=root/'aux-diagnostic';out.mkdir(exist_ok=True);torch.set_num_threads(2)
checkpoint=torch.load(project/'runs/smartnet-v54-psa-long-20260824-173527/checkpoint-80000.pt',weights_only=True,map_location='cpu');model=TarnVeilSmartNet(SmartNetConfig(**checkpoint['model_config'])).cuda().eval();model.load_state_dict(checkpoint['model']);window=torch.hann_window(960,device='cuda');fw=torch.hann_window(480,device='cuda');manifest=json.loads((corpus/'cases.json').read_text(encoding='utf-8'));rows=[]
with torch.no_grad():
 for scene in manifest['cases']:
  x,sr=sf.read(scene['input'],dtype='float32');assert sr==48000;target,_=sf.read(scene['target'],dtype='float32');wave=torch.from_numpy(x)[None].cuda();long=torch.view_as_real(torch.stft(torch.nn.functional.pad(wave,(544,0)),1024,480,960,window,center=False,return_complex=True).transpose(1,2));fine=torch.view_as_real(torch.stft(torch.nn.functional.pad(wave,(304,0)),512,240,480,fw,center=False,return_complex=True).transpose(1,2)).reshape(1,-1,2,257,2);h,q=model.initial_state(1,'cuda');parts=[]
  for at in range(0,long.shape[1],64):
   _,h,q,aux=model(long[:,at:at+64],h,q,fine_spectrum=fine[:,at:at+64]);parts.append(torch.sigmoid(aux)[0].cpu().numpy())
  probability=np.concatenate(parts);probability.astype('float32').tofile(out/(scene['id']+'.f32'));energy=np.sqrt(np.mean(target.reshape(-1,480)**2,axis=1));speech=(energy>1e-6)&(np.arange(len(energy))>=300)&(np.arange(len(energy))<700);pause=((np.arange(len(energy))>=100)&(np.arange(len(energy))<300))|((np.arange(len(energy))>=725)&(np.arange(len(energy))<900));row={'id':scene['id'],'speech':[],'pause':[]}
  for k,mask in [('speech',speech),('pause',pause)]:
   for channel in range(3):
    values=probability[mask,channel];row[k].append({'channel':channel,'frames':len(values),'min':float(np.min(values))if len(values)else None,'median':float(np.median(values))if len(values)else None,'p95':float(np.percentile(values,95))if len(values)else None,'belowPoint05':int(np.sum(values<.05))})
  rows.append(row)
(out/'results.json').write_text(json.dumps({'rows':rows,'boundary':'Native original-model auxiliary probabilities only. Target is used for diagnostics, never supplied to inference. No mask/gate applied and no calibrated voice/noise accuracy claimed.'},indent=2),encoding='utf-8');print(json.dumps(rows,indent=2))
