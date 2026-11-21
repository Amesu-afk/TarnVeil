"""Listening diagnostic for a numerical-gate failure, not a promoted candidate."""
import argparse,ast,hashlib,json
from pathlib import Path
import numpy as np
import soundfile as sf
p=argparse.ArgumentParser();p.add_argument('--root',required=True);a=p.parse_args();root=Path(a.root).resolve();repo=Path(__file__).resolve().parents[3];corpus=repo/'output/voice-quiet-click-repair-20261021/development/click';load=lambda p:json.loads(p.read_text(encoding='utf-8'));sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest();result=load(root/'initial-results.json');plan=load(root/'plan.json');manifest=load(corpus/'cases.json');assert not result['passesInitial'];assert sha(root/'plan.json')==result['planSha256'];source=Path(__file__).with_name('silero_fused_research.py');assert sha(source)==plan['scriptSha256']
def read(p):
 x,sr=sf.read(p,dtype='float64');assert sr==48000 and np.isfinite(x).all();return x
signals={};hashes={}
for ident in ['p268-mouse0-a18','clean-p233-a18']:
 row=next(r for r in result['rows']if r['id']==ident);scene=next(c for c in manifest['cases']if c['id']==ident);before=corpus/'quiet-repair1600'/(ident+'.wav');after=root/'output'/(ident+'.wav');assert sha(before)==row['baseSha256']and sha(after)==row['outputSha256'];signals[ident]={'A':read(before),'B':read(after),'C':read(Path(scene['target']))};hashes[ident]={'A':sha(before),'B':sha(after),'C':sha(Path(scene['target']))}
max_peak=max(float(np.max(abs(signals['p268-mouse0-a18'][key][48000:144000])))for key in ['A','B']);max_peak=max(max_peak,max(float(np.max(abs(x[144000:336000])))for x in signals['clean-p233-a18'].values()));gain=min(16.,.85/max_peak);out=root/'listening';assert not out.exists();out.mkdir();examples=[]
for ident,label,start,end,branches in [('p268-mouse0-a18','click-pause--AB',1,3,['A','B']),('clean-p233-a18','quiet-speech--ABC',3,7,['A','B','C'])]:
 parts=[];sequence=[];clock=0.
 for branch in branches:
  x=signals[ident][branch][round(start*48000):round(end*48000)].copy()*gain;x[:240]*=np.linspace(0,1,240);x[-240:]*=np.linspace(1,0,240);assert np.max(abs(x))<1
  if parts:parts.append(np.zeros(28800));clock+=.6
  sequence.append({'branch':branch,'start':clock,'end':clock+end-start});clock+=end-start;parts.append(x)
 path=out/(label+'.wav');sf.write(path,np.concatenate(parts),48000,subtype='PCM_24');recovered=read(path);assert np.max(abs(recovered-np.concatenate(parts)))<2**-23;examples.append({'path':str(path),'sha256':sha(path),'sourceId':ident,'sourceInterval':[start,end],'sequence':sequence,'commonGain':gain,'gainDb':float(20*np.log10(gain)),'endpointFadeSamples':240})
# Check temporal dependence of the exact frozen envelope function in isolation.
tree=ast.parse(source.read_text(encoding='utf-8'));function=next(n for n in tree.body if isinstance(n,ast.FunctionDef)and n.name=='gain_envelope');namespace={'np':np};exec(compile(ast.Module(body=[function],type_ignores=[]),str(source),'exec'),namespace);envelope=namespace['gain_envelope'];n=480000;zeros_v=np.zeros((n+1535)//1536);zeros_nn=np.zeros((n+479)//480);dry=envelope(n,np.ones_like(zeros_v),zeros_nn);assert np.array_equal(dry,np.ones(n));empty=envelope(n,zeros_v,zeros_nn);assert np.all(empty==10**(-18/20));future_v=zeros_v.copy();future_v[100:]=1;changed_v=envelope(n,future_v,zeros_nn);assert np.array_equal(empty[:100*1536-240],changed_v[:100*1536-240]);future_nn=zeros_nn.copy();future_nn[400:]=1;changed_nn=envelope(n,zeros_v,future_nn);assert np.array_equal(empty[:400*480-512-240],changed_nn[:400*480-512-240])
checks={'allSpeechVetoExactDry':True,'zeroSpeechConstantMinus18Db':True,'vadFutureBoundSamples':1776,'nnFutureBoundSamples':1712,'changedFutureDoesNotAlterEarlierEnvelope':True,'scope':'Envelope-only checks; model/VAD scheduling in browser is not certified.'};(root/'envelope-bound-checks.json').write_text(json.dumps(checks,indent=2),encoding='utf-8')
worst=[]
for ident in signals:
 values=signals[ident];rows=[]
 for start in range(144000,336000,4800):
  sl=slice(start,start+4800);target=values['C'][sl];rms=lambda x:float(np.sqrt(np.mean(x*x)));db=lambda x:float(20*np.log10(max(x,1e-20)));before=db(rms(values['A'][sl]-target));after=db(rms(values['B'][sl]-target));rows.append({'start':start/48000,'end':(start+4800)/48000,'targetRmsDbfs':db(rms(target)),'targetPeakDbfs':db(float(np.max(abs(target)))),'errorGainDb':before-after,'differencePeakDbfs':db(float(np.max(abs(values['A'][sl]-values['B'][sl]))))})
 worst.append({'id':ident,'windows':sorted(rows,key=lambda r:r['errorGainDb'])[:4]})
record={'planSha256':sha(root/'plan.json'),'initialResultsSha256':sha(root/'initial-results.json'),'sourceHashes':hashes,'commonGain':gain,'examples':examples,'worstWindows':worst,'numericalGateStillFailed':True,'status':'LISTENING_DIAGNOSTIC_ONLY','boundary':'A fixed repair1600, B same model plus generic speech-protected pause attenuation, C original public speech reference. No added comfort noise, independent normalization, personal recording, training or application change. Full pause gain18dB in this public scene, not established on other recordings/phases. Quiet clean whole-error regression0.059dB, worst100ms3.55dB at targetRMS about-80dBFS. This may be room sound or very quiet speech; listening is required and the failed numerical gate is retained. Maximum envelope future requirement37ms; browser scheduling and net added call delay unverified.'};(out/'manifest.json').write_text(json.dumps(record,indent=2),encoding='utf-8');print(json.dumps({'commonGain':gain,'examples':examples,'checks':checks},indent=2))
