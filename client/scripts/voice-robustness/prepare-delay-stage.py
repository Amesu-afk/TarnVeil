"""Freeze selected delay guard before evaluating three new local voices."""
from pathlib import Path
import hashlib,json,subprocess,sys,shutil
from datetime import datetime,timezone
import soundfile as sf
root=Path(__file__).resolve().parents[3];s=Path(__file__).resolve().parent;out=root/'output/voice-residual-reference-20261021';selection=out/'selection.json';sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
if selection.exists():raise RuntimeError('Already frozen')
names=['selected-delay-return.ts','reliable-delay-return.ts','reliable-delay-echo.ts','fast-return-echo.ts','stable-return-echo.ts','fast-spectral-return-presence.ts','reference-evidence.ts','return-presence.ts','residual-speech-protection.ts','run-selected-delay.mjs','score-transition-guard.py','prepare-delay-stage.py','prepare.py','serve-delay-pair.mjs','delay-pair-browser.mjs','reference-aec-worklet.mjs','protected-smartnet.ts','protected-smartnet-worker.ts','protected-smartnet-worklet.ts','chain-probe-runtime.mjs']
data={'frozenAtUtc':datetime.now(timezone.utc).isoformat(),'sources':{n:sha(s/n)for n in names},'productionSources':{n:sha(root/'client/src/lib/audio'/n)for n in ['smartnetDsp.ts','smartnetQuietProtection.ts','gtcrnDsp.ts','smartnetPlayout.ts']},'modelSha256':sha(root/'client/smartnet-assets/smartnet-v54-psa.onnx'),'profile':'protect12-bounded-v1','speakers':['p261','p262','p263'],'baseConditions':['no-echo','room-240ms','changing-delay','echo-disappears','gain-change'],'normalConditions':['no-echo','room-240ms'],'quietScale':.03,'boundary':'Fresh local voice selection after inference/selector freeze. Original NN training exposure unknown. Quiet copies are attenuated ordinary speech, not physical whispers. Known development noise regressions remain; freeze is not promotion.'}
selection.write_text(json.dumps(data,indent=2),encoding='utf-8');snap=out/'selected-source-snapshot';snap.mkdir(exist_ok=True)
for n,h in data['sources'].items():shutil.copyfile(s/n,snap/(h+'-'+n))
subprocess.run([sys.executable,str(s/'prepare.py'),'--training-root','E:/TarnVeil_GTCRN_Training/smartnet','--output',str(out/'fresh'),'--speakers',','.join(data['speakers']),'--echo-only','--echo-conditions',','.join(data['baseConditions'])],check=True)
folder=out/'fresh/echo';p=folder/'cases.json';original=p.read_bytes();manifest=json.loads(original);(folder/'all-normal-cases.json').write_bytes(original);cases=[]
for c in manifest['cases']:
 if c['condition']in data['normalConditions']:cases.append(c)
 item=dict(c);item['id']=c['id']+'-quiet';item['condition']=c['condition']+'-quiet';item['desiredScale']=.03;target,sr=sf.read(folder/c['target'],dtype='float32');echo,_=sf.read(folder/c['echo'],dtype='float32');reference,_=sf.read(folder/c['reference'],dtype='float32');target*=.03
 for key,x in [('target',target),('input',target+echo),('reference',reference),('echo',echo)]:item[key]=item['id']+'-'+key+'.wav';sf.write(folder/item[key],x,sr,subtype='FLOAT')
 cases.append(item)
manifest['cases']=cases;manifest['selectionSha256']=sha(selection);p.write_text(json.dumps(manifest,indent=2),encoding='utf-8')
for speaker in data['speakers']:
 subset=out/'subsets'/speaker;subset.mkdir(parents=True);items=[]
 for c in cases:
  if c['referenceSpeaker']!=speaker:continue
  item=dict(c)
  for key in ['input','reference','target','echo']:item[key]='../../fresh/echo/'+item[key]
  items.append(item)
 (subset/'cases.json').write_text(json.dumps({'cases':items,'selectionSha256':sha(selection),'boundary':data['boundary']},indent=2),encoding='utf-8')
print(json.dumps({'scenes':len(cases),'voices':data['speakers']}))
