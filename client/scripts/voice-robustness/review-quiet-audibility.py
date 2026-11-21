"""Listening feedback audit. Targets only diagnose saved outputs, never inference."""
import hashlib,json
from pathlib import Path
import numpy as np
import soundfile as sf
root=Path(__file__).resolve().parents[3];prior=root/'output/voice-quiet-20261019';out=root/'output/voice-quiet-audibility-20261021';out.mkdir(parents=True,exist_ok=True)
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
load=lambda p:json.loads(p.read_text(encoding='utf-8'))
def read(p):
 x,sr=sf.read(p,dtype='float64');assert sr==48000 and x.ndim==1 and np.isfinite(x).all();return x
def db(x):return float(20*np.log10(max(abs(float(x)),1e-12)))
def rms(x):return float(np.sqrt(np.mean(x*x)))
def align(x,n,delay=0):
 y=np.zeros(n);available=min(n,len(x)-delay);y[:available]=x[delay:delay+available];return y
cases=[]
for speaker in ['p255','p256','p257','p258','p259','p260']:
 stage='development'if speaker in ['p255','p256','p257']else'heldout';corpus=root/('output/voice-chain-20261019/subsets/'+speaker)if stage=='development'else prior/'subsets'/speaker;folder=prior/stage/speaker;manifest=load(corpus/'cases.json');run=load(folder/'run.json')
 for scene,record in zip(manifest['cases'],run['rows'],strict=True):
  assert scene['id']==record['sceneId']
  for file,digest in record['files'].items():assert sha(folder/file)==digest
  cases.append({'id':scene['id'],'boundary':'Constructed public scene; development reuse, not new independent data','target':corpus/scene['target'],'baseline':folder/(scene['id']+'--baseline.wav'),'protected':folder/(scene['id']+'--protected.wav'),'fast':folder/(scene['id']+'--fast.wav'),'delay':0})
old=root/'output/playwright/voice-chain-20261019-room';replay=root/'output/playwright/voice-quiet-20261019-runtime/replay'
cases.append({'id':'original-room-browser','boundary':'Known development problem selected before v12; exact recorded clocks','target':old/'desired-target.wav','baseline':replay/'baseline-aligned.wav','protected':replay/'protected-aligned.wav','fast':old/'echo-filter.wav','delay':0,'fastDelay':480})
for speaker in ['p258','p259','p260']:
 folder=root/('output/playwright/voice-quiet-20261019-'+speaker);m=load(folder/'chain-metadata.json');assert m['baseline']['stats']['playbackDelaySamples']==m['chain']['stats']['playbackDelaySamples'];cases.append({'id':speaker+'-room-browser','boundary':'Previously evaluated new local voice browser case, now diagnostic reuse','target':folder/'desired-target.wav','baseline':folder/'smartnet-baseline.wav','protected':folder/'smartnet-chain.wav','fast':folder/'echo-filter.wav','delay':m['baseline']['stats']['playbackDelaySamples']+480,'fastDelay':480})
rows=[];hard=[]
for case in cases:
 s=read(case['target'])[:936000];n=len(s);b=align(read(case['baseline']),n,case['delay']);y=align(read(case['protected']),n,case['delay']);f=align(read(case['fast']),n,case.get('fastDelay',0));frames=[]
 frameRms=[rms(s[at:at+4800])for at in range(0,n-4800+1,960)];floor=max(frameRms)*.15
 for index,at in enumerate(range(0,n-4800+1,960)):
  if frameRms[index]<max(floor,1e-10):continue
  ss=s[at:at+4800];ssPower=float(np.dot(ss,ss));sl=slice(at,at+4800);g={k:float(np.dot(ss,z[sl])/ssPower)for k,z in [('fast',f),('baseline',b),('protected',y)]};coherence={k:float(np.dot(ss,z[sl])/max(np.sqrt(ssPower*np.dot(z[sl],z[sl])),1e-24))for k,z in [('fast',f),('baseline',b)]}
  if not(.8<g['fast']<1.26 and coherence['fast']>.8 and coherence['baseline']>.5 and g['baseline']>0):continue
  extra=db(g['baseline'])-db(g['fast']);row={'id':case['id'],'startSeconds':at/48000,'endSeconds':(at+4800)/48000,'targetRmsDbfs':db(frameRms[index]),'fastGainDb':db(g['fast']),'baselineGainDb':db(g['baseline']),'protectedGainDb':db(g['protected']),'additionalModelGainDb':extra,'protectionGainDb':db(g['protected'])-db(g['baseline']),'targetFastCorrelation':coherence['fast'],'targetBaselineCorrelation':coherence['baseline']}
  frames.append(row)
  if extra<=-3:hard.append(row)
 rows.append({'id':case['id'],'files':{k:{'path':str(case[k]),'sha256':sha(case[k])}for k in ['target','baseline','protected','fast']},'boundary':case['boundary'],'eligibleFrames':len(frames),'framesWithExtraLossAtLeast3Db':sum(r['additionalModelGainDb']<=-3 for r in frames),'worstAdditionalModelGainDb':min((r['additionalModelGainDb']for r in frames),default=None)})
examples=load(prior/'listening/examples.json');a=read(prior/'listening/quiet-room-A-before.wav');b=read(prior/'listening/quiet-room-B-protected.wav');c=read(prior/'listening/quiet-room-C-target.wav');voice=c[72000:168000];before=a[72000:168000];after=b[72000:168000];gainBefore=float(np.dot(voice,before)/np.dot(voice,voice));gainAfter=float(np.dot(voice,after)/np.dot(voice,voice));deltaDb=db(gainAfter)-db(gainBefore)
result={'feedbackDate':'2026-10-21','feedback':'Разница в примерах не очень слышна','listeningAcceptance':'NOT_ACCEPTED_NO_CLEAR_AUDIBLE_WIN','guardSha256':sha(root/'client/scripts/voice-robustness/residual-speech-protection.ts'),'scriptSha256':sha(Path(__file__)),'example':{'manifestSha256':sha(prior/'listening/examples.json'),'sameGain':examples['commonGain'],'voiceProjectedGainDifferenceDb':deltaDb,'voiceProjectedAmplitudeIncreasePercent':(10**(deltaDb/20)-1)*100,'differenceRmsRelativeToTargetDb':db(rms(after-before)/rms(voice)),'boundary':'Projection and difference energy are diagnostics, not perceptual quality or intelligibility measurements.'},'frameDefinition':{'lengthMs':100,'hopMs':20,'targetRmsFloorRelativeToPeakFrame':.15,'fastGainRange': [.8,1.26],'minTargetFastCorrelation':.8,'minTargetBaselineCorrelation':.5,'extraModelLossDb':-3},'caseCount':len(cases),'cases':rows,'hardFrames':sorted(hard,key=lambda r:r['additionalModelGainDb']),'boundary':'Saved public audio only. Overlapping100ms windows are not independent words, intelligibility scores or acoustic AEC evidence. Target contains natural corpus breaths/noise, so energy and projection cannot identify lost words without listening or annotations. Clean targets are diagnostic inputs only. No personal recording, production edit, fitting, rescaling branches or delay optimization.'}
(out/'review.json').write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf-8');print(json.dumps({'example':result['example'],'caseCount':len(cases),'hardFrameCount':len(hard),'worstFrames':result['hardFrames'][:5]},ensure_ascii=True,indent=2))
