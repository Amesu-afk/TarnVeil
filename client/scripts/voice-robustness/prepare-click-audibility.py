"""Freeze limited positive listening feedback and characterize remaining absolute peaks."""
import hashlib,json
from pathlib import Path
import numpy as np
import soundfile as sf
repo=Path(__file__).resolve().parents[3];scripts=Path(__file__).parent;root=repo/'output/voice-click-audibility-20261021';repair=repo/'output/voice-quiet-click-repair-v2-20261021';corpus=repo/'output/voice-quiet-click-repair-20261021/development/click';browser_corpus=repo/'output/voice-quiet-click-validation-20261021/click'
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest();load=lambda p:json.loads(p.read_text(encoding='utf-8'));db=lambda v:float(20*np.log10(max(abs(float(v)),1e-20)))
assert not root.exists();root.mkdir();candidate=repair/'encoder-1600.onnx';baseline=repo/'client/smartnet-assets/smartnet-v54-psa.onnx';assert sha(candidate)=='622fcdf43682d3d6a2562360e76a85888e350d391112750ec8a16a9aaeb71d13'
clips=[repair/'listening'/name/file for name,file in [('01-normal-pause','ABC-shipping-accepted-repair.wav'),('02-quiet-clean','AB-accepted-repair.wav'),('03-quiet-overlap','AB-accepted-repair.wav')]]
feedback={'modelSha256':sha(candidate),'normalClickQuote':'С тише но не прям явно','speechQuote':'Речь сохранилась в обоих','scope':'Repair1600 normal ABC plus quiet clean p268 and quiet mixed p269 AB only. Human reports modest audible click change despite large isolated peak change. No overall/call/production acceptance.','clips':{str(p):sha(p)for p in clips}}
(root/'human-feedback.json').write_text(json.dumps(feedback,ensure_ascii=False,indent=2),encoding='utf-8');(repair/'human-feedback-followup.json').write_text(json.dumps(feedback,ensure_ascii=False,indent=2),encoding='utf-8')
manifest=load(corpus/'cases.json');rows=[];normal_window={}
for scene in manifest['cases']:
 if scene['kind']!='mixture':continue
 ident=scene['id'];signals={}
 for name in ['smartnet-v54-psa','quiet-encoder800','quiet-repair1600']:
  path=corpus/name/(ident+'.wav');record=next(r for r in load(corpus/name/'run.json')['rows']if r['id']==ident);assert sha(path)==record['sha256'];signals[name]=sf.read(path,dtype='float64')[0]
 raw,sr=sf.read(Path(scene['input']),dtype='float64');assert sr==48000
 for at in scene['events']:
  lo=max(0,at-480);hi=min(len(raw),at+5760)
  if not(lo>=48000 and hi<144000 or lo>348000 and hi<432000):continue
  peaks={name:db(np.max(abs(x[lo:hi])))for name,x in signals.items()};rows.append({'id':ident,'source':scene['noiseSource'],'attenuationDb':scene['attenuationDb'],'sample':at,'rawPeakDbfs':db(np.max(abs(raw[lo:hi]))),'outputPeakDbfs':peaks,'repairAttenuationDb':db(np.max(abs(raw[lo:hi])))-peaks['quiet-repair1600']})
 if ident=='p268-mouse1-a0':
  for name,x in signals.items():
   window=x[48000:144000];peak_at=int(np.argmax(abs(window)))+48000;normal_window[name]={'wholeTwoSecondPeakDbfs':db(np.max(abs(window))),'peakTime':peak_at/48000,'rmsDbfs':db(np.sqrt(np.mean(window**2))),'focusEventPeakDbfs':db(np.max(abs(x[61472:67712])))}
diagnostic={'normalListenedWindow':normal_window,'loudestQuietResiduals':sorted([r for r in rows if r['attenuationDb']==18],key=lambda r:r['outputPeakDbfs']['quiet-repair1600'],reverse=True)[:15],'leastAttenuatedQuietEvents':sorted([r for r in rows if r['attenuationDb']==18],key=lambda r:r['repairAttenuationDb'])[:15],'boundary':'Known development only. Select hardest remaining residuals for diagnosis, not best improvements. Peak gains do not establish perceived improvement. Repeated source events across voices are not independent recordings.'}
(root/'residual-diagnostic.json').write_text(json.dumps(diagnostic,indent=2),encoding='utf-8')
plans=[]
for scene in ['p268-mouse0-a18','p268-mouse1-a0','p269-mouse3-a18']:
 for branch,path in [('baseline',baseline),('candidate',candidate)]:
  ident=scene+'--'+branch;folder=repo/'output/playwright'/('repair-audibility-'+ident+'-20261021');assert not folder.exists()
  plan={'corpus':str(browser_corpus),'cases':[scene],'modelPath':str(path),'modelIdentity':{'branch':branch,'sha256':sha(path)},'output':str(folder),'fixedSourceLeadSamples':96000,'comfortSeed':2026102123,'harness':{name:sha(scripts/name)for name in ['serve-public-pipeline-audit.mjs','public-pipeline-audit.mjs','public-audit-source-worklet.mjs','chain-probe-runtime.mjs']},'boundary':'Explicit local model override; fresh browser/Worker plus caller RESET. Same full96000 prefix, same comfort buffer seed; comfort gate/controller timer may respond differently. Known reused development scenes. No captureAEC, mic access, physical call or publication.'}
  (root/(ident+'-browser-plan.json')).write_text(json.dumps(plan,indent=2),encoding='utf-8');plans.append(plan)
(root/'browser-plans.json').write_text(json.dumps(plans,indent=2),encoding='utf-8');(root/'selection.json').write_text(json.dumps({'candidateSha256':sha(candidate),'browserScenes':[p['cases'][0]for p in plans[::2]],'priorRepairGate':load(repair/'repair-screen.json')['summary']['repairGate'],'scope':'Characterize unchanged fixed model in full pipeline, not model selection or relaxed numerical gate. Reserved sources stay unused.','driverSha256':sha(scripts/'run-quiet-click-browser.py')},indent=2),encoding='utf-8')
print(json.dumps({'normalListenedWindow':normal_window,'loudestQuiet':diagnostic['loudestQuietResiduals'][:3],'browserRuns':len(plans)},indent=2))
