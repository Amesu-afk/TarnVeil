"""Require exact production replay parity, then freeze post-guard correction labels."""
import hashlib,json,shutil
from pathlib import Path
import numpy as np
import soundfile as sf
from wave_reconstruction_targets import correction_support
base=Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10');root=base/'voice-wave-reconstruction-v1-20261023'
load=lambda p:json.loads(p.read_text(encoding='utf-8'));sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest();db=lambda v:float(20*np.log10(max(float(v),1e-20)));rms=lambda x:float(np.sqrt(np.mean(np.asarray(x,dtype='float64')**2)))
assert not(root/'training-cases.json').exists()
sources=load(root/'target-sources.json');cache=root/'actual-primary/wasm-primary';cache_run=load(cache/'run.json');parity_run=load(root/'parity/primary-wasm/run.json');plan=load(root/'target-plan-before-render.json')
assert cache_run['complete']and parity_run['complete']and cache_run['modelSha256']==plan['primaryOnnxSha256']
assert cache_run['dspSha256']==plan['dspSha256']and cache_run['guardSha256']==plan['guardSha256']
def read(path):
    x,sr=sf.read(path,dtype='float32');assert sr==48000 and len(x)==480000 and np.isfinite(x).all();return x
parity=[]
for case in load(root/'parity/cases.json')['cases']:
    key=case['baseKey'];a=read(cache/(key+'.wav'));b=read(root/'parity/primary-wasm'/(case['id']+'.wav'))
    parity.append(dict(id=case['id'],maximumPcmDifference=float(np.max(abs(a-b)))))
passed=all(r['maximumPcmDifference']<=plan['primaryParityRequiredMaximum']for r in parity)
(root/'primary-cache-parity.json').write_text(json.dumps(dict(rows=parity,passed=passed,requiredMaximum=plan['primaryParityRequiredMaximum']),indent=2),encoding='utf-8')
assert passed,'Frozen target cache does not match original WASM chain; do not train'
labels=root/'correction-targets';labels.mkdir();cases=[];oracle=[]
for case in sources['cases']:
    base_path=cache/(case['baseKey']+'.wav');clean_path=cache/(case['cleanKey']+'.wav')
    for key,p in [(case['baseKey'],base_path),(case['cleanKey'],clean_path)]:assert sha(p)==next(r for r in cache_run['rows']if r['id']==key)['sha256']
    a=read(base_path);s=read(clean_path);n=read(case['noise'])
    support=correction_support(n);delta=(a-s)*support
    if case['kind']in ['control','silence']:assert not np.any(delta)
    p=labels/(case['id']+'.wav');sf.write(p,delta,48000,subtype='FLOAT')
    cases.append(dict(**case,baselineFile=str(base_path),baselineSha256=sha(base_path),cleanPrimaryFile=str(clean_path),cleanPrimarySha256=sha(clean_path),correctionTarget=str(p),correctionTargetSha256=sha(p),supportFraction=float((support>0).mean())))
    if case['split']=='train'and case['kind']=='mixture':
        at=case['eventSample'];sl=slice(at-480,at+5760);b=a-.5*delta;truth=read(case['target']);oracle.append(dict(id=case['id'],eventFullErrorRmsGainDb=db(rms((a-truth)[sl]))-db(rms((b-truth)[sl])),pairedEffectRmsGainDb=db(rms((a-s)[sl]))-db(rms((b-s)[sl]))))
result=dict(cases=cases,sourceManifestSha256=sha(root/'input-sources.json'),sourceRegistrySha256=sha(root/'target-sources.json'),targetPlanSha256=sha(root/'target-plan-before-render.json'),actualPrimaryRunSha256=sha(cache/'run.json'),selectedTargetBackend='original production WASM plus quiet guard and synthesis',
    oracleTrainingSummary=dict(medianEventFullErrorRmsGainDb=float(np.median([r['eventFullErrorRmsGainDb']for r in oracle])),medianPairedEffectRmsGainDb=float(np.median([r['pairedEffectRmsGainDb']for r in oracle]))),
    boundary='Labels after actual quiet guard and synthesis, localized using known source noise during training only. Paired difference includes changed speech processing. Runtime receives raw/processed features and scale, never source noise, clean reference or event annotations. Validation-labelled cases are previously exposed development.')
(root/'training-cases.json').write_text(json.dumps(result,indent=2),encoding='utf-8')
for name in [Path(__file__).name,'wave_reconstruction_targets.py','render-wave-targets.mjs']:
    shutil.copyfile(Path(__file__).parent/name,root/name)
print(json.dumps(dict(parity=parity,oracle=result['oracleTrainingSummary'],cases=len(cases)),indent=2))
