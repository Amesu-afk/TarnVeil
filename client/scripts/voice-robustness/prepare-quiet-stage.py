"""Freeze DSP before choosing fresh local voices; add quiet copies of all conditions."""
import hashlib,json,subprocess,sys
from datetime import datetime,timezone
from pathlib import Path
import soundfile as sf
root=Path(__file__).resolve().parents[3];scripts=Path(__file__).resolve().parent;out=root/'output/voice-quiet-20261019';selection=out/'selection.json'
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
if selection.exists():raise RuntimeError('Already frozen')
names=['residual-speech-protection.ts','fast-return-echo.ts','fast-spectral-return-presence.ts','stable-return-echo.ts','return-presence.ts','reference-evidence.ts','run-residual-guard.mjs','score-residual-stage.py','prepare.py']
production=['smartnet.ts','smartnetWorker.ts','smartnetWorklet.ts','smartnetDsp.ts','smartnetPlayout.ts','smartnetQuietProtection.ts','gtcrnDsp.ts']
data={'frozenAtUtc':datetime.now(timezone.utc).isoformat(),'sources':{n:sha(scripts/n)for n in names},'productionSources':{n:sha(root/'client/src/lib/audio'/n)for n in production},'modelSha256':sha(root/'client/smartnet-assets/smartnet-v54-psa.onnx'),'speakers':['p258','p259','p260'],'conditions':['no-echo','direct-80ms','room-240ms','echo-disappears'],'quietScale':.03,'checks':{'maxFullErrorRegressionDb':.2,'maxSilentEnergyOrPeakIncreaseDb':.2,'noEchoBitExact':True},'boundary':'Fresh local speaker selection after DSP freeze; original model training exposure unknown. Attenuated ordinary speech, not recorded whispers. Physical microphone excluded.'}
selection.write_text(json.dumps(data,indent=2),encoding='utf-8')
subprocess.run([sys.executable,str(scripts/'prepare.py'),'--training-root','E:/TarnVeil_GTCRN_Training/smartnet','--output',str(out/'fresh'),'--speakers',','.join(data['speakers']),'--echo-only','--echo-conditions',','.join(data['conditions'])],check=True)
folder=out/'fresh/echo';manifest=json.loads((folder/'cases.json').read_text(encoding='utf-8'));copies=[]
for c in manifest['cases']:
 item=dict(c);item['id']=c['id']+'-quiet';item['condition']=c['condition']+'-quiet';item['desiredScale']=data['quietScale'];target,sr=sf.read(folder/c['target'],dtype='float32');echo,_=sf.read(folder/c['echo'],dtype='float32');reference,_=sf.read(folder/c['reference'],dtype='float32');target*=data['quietScale']
 for key,x in [('target',target),('input',target+echo),('reference',reference),('echo',echo)]:item[key]=item['id']+'-'+key+'.wav';sf.write(folder/item[key],x,sr,subtype='FLOAT')
 copies.append(item)
manifest['cases']+=copies;manifest['selectionSha256']=sha(selection);(folder/'cases.json').write_text(json.dumps(manifest,indent=2),encoding='utf-8')
for speaker in data['speakers']:
 subset=out/'subsets'/speaker;subset.mkdir(parents=True);items=[]
 for c in manifest['cases']:
  if c['referenceSpeaker']!=speaker:continue
  item=dict(c)
  for key in ['input','reference','target','echo']:item[key]='../../fresh/echo/'+item[key]
  items.append(item)
 (subset/'cases.json').write_text(json.dumps({'cases':items,'selectionSha256':sha(selection),'boundary':data['boundary']},indent=2),encoding='utf-8')
print(json.dumps({'scenes':len(manifest['cases']),'frozenGuardSha256':data['sources']['residual-speech-protection.ts']}))
