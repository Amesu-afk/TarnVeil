"""Add absolute clean-speech errors and matched listening evidence, no selection/tuning."""
import hashlib,json,struct
from pathlib import Path
import numpy as np
import soundfile as sf
repo=Path(__file__).resolve().parents[3];root=repo/'output/voice-quiet-click-validation-20261021';corpus=root/'click'
load=lambda p:json.loads(p.read_text(encoding='utf-8'));sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
db=lambda v:float(20*np.log10(max(abs(float(v)),1e-20)));rms=lambda x:float(np.sqrt(np.mean(x*x)))
def read(p):
 x,sr=sf.read(p,dtype='float64');assert sr==48000 and np.isfinite(x).all();return x
def save(p,x):
 assert np.isfinite(x).all()and np.max(abs(x))<1
 v=np.rint(x*2**23).astype(np.int32);b=np.stack([v&255,(v>>8)&255,(v>>16)&255],axis=1).astype('uint8').tobytes();p.write_bytes(struct.pack('<4sI4s4sIHHIIHH4sI',b'RIFF',36+len(b),b'WAVE',b'fmt ',16,1,1,48000,144000,3,24,b'data',len(b))+b)
manifest=load(corpus/'cases.json');screen=load(corpus/'quiet-encoder800/screen.json');scenes={s['id']:s for s in manifest['cases']};controls=[]
for scene in manifest['cases']:
 if scene['kind']!='control':continue
 ident=scene['id'];sl=slice(144000,336000);target=read(corpus/scene['target'])[sl];before=read(corpus/'smartnet-v54-psa'/(ident+'.wav'))[sl];after=read(corpus/'quiet-encoder800'/(ident+'.wav'))[sl]
 controls.append({'id':ident,'targetRmsDbfs':db(rms(target)),'baselineErrorRmsDbfs':db(rms(before-target)),'candidateErrorRmsDbfs':db(rms(after-target)),'baselineSnrDb':db(rms(target))-db(rms(before-target)),'candidateSnrDb':db(rms(target))-db(rms(after-target)),'projectionDeltaDb':next(r['speechProjectionDeltaDb']for r in screen['rows']if r['id']==ident)})
events=[{'id':r['id'],'attenuationDb':r['attenuationDb'],**e}for r in screen['rows']for e in r['events']]
(root/'absolute-errors.json').write_text(json.dumps({'cleanControls':controls,'worstEvents':sorted(events,key=lambda e:e['peakErrorGainDb'])[:15],'boundary':'SNR and waveform error are signal diagnostics, not intelligibility scores. Under-speech error includes speech distortion. Pause events can repeat the same source across voices, so counts are not independent recordings.'},indent=2),encoding='utf-8')
out=root/'listening';out.mkdir(exist_ok=True);examples=[]
for ident,start,end,label,reason in [('p268-mouse0-a18',1,7,'01-new-quiet-mixture','Predeclared first validation speaker/source; not metric-selected.'),('clean-p268-a18',3,7,'02-clean-quiet-speech','Largest whole-clean quiet speech waveform error regression among new controls.'),('p269-mouse1-a18',3,7,'03-quiet-overlap-worst','Contains the largest quiet speech event error regression.'),('p268-mouse1-a0',1,3,'04-normal-pause-worst','Largest normal pause peak regression. Shared source event also occurs in two other scenes.')]:
  scene=scenes[ident];paths={'A-baseline':corpus/'smartnet-v54-psa'/(ident+'.wav'),'B-candidate':corpus/'quiet-encoder800'/(ident+'.wav'),'C-target':corpus/scene['target']};sl=slice(int(start*48000),int(end*48000));signals={k:read(p)[sl]for k,p in paths.items()};gain=min(40.,.9/max(max(abs(x))for x in signals.values()));folder=out/label;folder.mkdir(exist_ok=True)
  for name,x in signals.items():save(folder/(name+'.wav'),x*gain)
  gap=np.zeros(28800);duration=end-start;save(folder/'AB.wav',np.concatenate([signals['A-baseline']*gain,gap,signals['B-candidate']*gain]))
  examples.append({'scene':ident,'reason':reason,'folder':str(folder),'sourceStart':start,'sourceEnd':end,'commonGain':gain,'sequence':{'A':[0,duration],'B':[duration+.6,2*duration+.6]},'sourceHashes':{k:sha(p)for k,p in paths.items()},'files':{p.name:sha(p)for p in folder.glob('*.wav')}})
(out/'examples.json').write_text(json.dumps({'examples':examples,'boundary':'Fixed304-aligned NN plus unchanged production guard; no leveler/comfort/captureAEC/network. Same gain per A/B/C, no individual normalization. Includes deliberately selected worst diagnostics; not model-selection data.'},indent=2),encoding='utf-8')
print(json.dumps({'clean':controls,'examples':len(examples)},indent=2))
