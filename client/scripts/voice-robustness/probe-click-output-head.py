"""Inspect attenuation logits and verify full-sequence versus streaming training paths."""
import hashlib,json,sys
from pathlib import Path
import numpy as np
import soundfile as sf
import torch
from click_peak_loss import fine_synthesize
repo=Path(__file__).resolve().parents[3];project=Path('E:/TarnVeil_GTCRN_Training/smartnet');sys.path.insert(0,str(project));from smartnet.model import SmartNetConfig,TarnVeilSmartNet
torch.set_num_threads(2);root=repo/'output/voice-click-coverage-20261021';checkpoint=torch.load(root/'encoder-1200.pt',weights_only=True,map_location='cpu');model=TarnVeilSmartNet(SmartNetConfig(**checkpoint['model_config'])).eval();model.load_state_dict(checkpoint['model']);corpus=repo/'output/voice-quiet-click-repair-20261021/development/click';scene=next(s for s in json.loads((corpus/'cases.json').read_text())['cases']if s['id']=='p268-mouse0-a18');x,sr=sf.read(scene['input'],dtype='float32');wave=torch.from_numpy(x[:96000])[None];long=torch.view_as_real(torch.stft(torch.nn.functional.pad(wave,(544,0)),1024,480,960,torch.hann_window(960),center=False,return_complex=True).transpose(1,2));raw=torch.view_as_real(torch.stft(torch.nn.functional.pad(wave,(304,0)),512,240,480,torch.hann_window(480),center=False,return_complex=True).transpose(1,2));fine=raw.reshape(1,-1,2,257,2);capture=[];handle=model.mask_head.register_forward_hook(lambda m,args,out:capture.append(out.detach()))
with torch.no_grad():h,q=model.initial_state(1);whole=model(long,h,q,fine_spectrum=fine)[0]
head=capture[0].reshape(1,long.shape[1],2,3,257).permute(0,1,2,4,3).reshape(1,-1,257,3);handle.remove();stream=[]
with torch.no_grad():
 h,q=model.initial_state(1)
 for i in range(long.shape[1]):
  y,h,q,_=model(long[:,i:i+1],h,q,fine_spectrum=fine[:,i:i+1]);stream.append(y)
stream=torch.cat(stream,1);difference=float((whole-stream).abs().max());assert difference<1e-4
rows=[]
for frame in [218,219,220,221]:
 logits=head[0,frame,:,0];atten=torch.exp(-torch.nn.functional.softplus(logits-6));weights=raw[0,frame].square().sum(-1);weights/=weights.sum().clamp_min(1e-20);maskRatio=torch.sqrt(whole[0,frame].square().sum()/raw[0,frame].square().sum().clamp_min(1e-20));rows.append({'fineFrame':frame,'attenuationLogitMin':float(logits.min()),'attenuationLogitMedian':float(logits.median()),'attenuationLogitMax':float(logits.max()),'energyWeightedAttenuation':float((atten*weights).sum()),'energyWeightedAttenuationDerivativeMagnitude':float((atten*torch.sigmoid(logits-6)*weights).sum()),'enhancedInputAmplitudeRatio':float(maskRatio)})
result={'checkpointSha256':hashlib.sha256((root/'encoder-1200.pt').read_bytes()).hexdigest(),'fullVsStreamingMax':difference,'headShape':list(model.mask_head.weight.shape),'frames':rows,'boundary':'Known hard click. Model-only spectra, no guard, no target-based fitting. Gradient/logit diagnostics do not prove a training change will fix it.'};(root/'output-head-probe.json').write_text(json.dumps(result,indent=2),encoding='utf-8');print(json.dumps(result,indent=2))
