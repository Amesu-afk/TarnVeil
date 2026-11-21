"""Target-placement diagnostic, explicitly unavailable clean-reference oracle."""
import hashlib,json
from pathlib import Path
import numpy as np
import soundfile as sf
base=Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10');root=base/'voice-conditioned-target-oracle-20261023'
load=lambda p:json.loads(p.read_text(encoding='utf-8'));sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
assert not(root/'results.json').exists()
manifest=load(base/'voice-conditioned-residual-v2-20261023/screen/cases.json');quality=load(base/'voice-conditioned-residual-v2-20261023/screen-results.json');run=load(root/'run.json')
assert run['complete'];scenes={s['id']:s for s in manifest['cases']};records={r['id']:r for r in run['rows']}
def read(p):
    x,sr=sf.read(p,dtype='float64');assert sr==48000 and len(x)==480000 and np.isfinite(x).all();return x
db=lambda x:float(20*np.log10(max(float(x),1e-20)));rms=lambda x:float(np.sqrt(np.mean(x*x)))
rows=[];windows=[]
for ident,record in records.items():
    s=scenes[ident];a=read(s['baselineFile']);target=read(s['target']);clean=read(scenes['clean-'+s['speaker']+'-a'+str(s['attenuationDb'])]['baselineFile'])
    energy=load(root/(ident+'-guard-energy.json'));be=np.array(energy['beforeEnergy']);ae=np.array(energy['afterEnergy'])
    versions={}
    for name,r in record['variants'].items():
        p=root/r['file'];assert sha(p)==r['sha256'];versions[name]=read(p)
    for event in (e for e in quality['events']if e['id']==ident):
        at=event['event'];section=slice(at-480,at+5760);lo=(at-480+304)//240;hi=(at+5760+304+239)//240
        row=dict(id=ident,event=at,oracleCorrectionSpectralEnergyRetainedFraction=float(ae[lo:hi].sum()/max(be[lo:hi].sum(),1e-30)),variants={})
        for name,b in versions.items():
            row['variants'][name]=dict(fullErrorPeakGainDb=db(np.max(abs((a-target)[section])))-db(np.max(abs((b-target)[section]))),
                fullErrorRmsGainDb=db(rms((a-target)[section]))-db(rms((b-target)[section])),
                pairedEffectRmsGainDb=db(rms((a-clean)[section]))-db(rms((b-clean)[section])))
        rows.append(row)
    for start in range(144000,336000,4800):
        section=slice(start,start+4800)
        if db(rms(target[section]))<=-90:continue
        for name,b in versions.items():windows.append(dict(id=ident,start=start/48000,variant=name,errorGainDb=db(rms((a-target)[section]))-db(rms((b-target)[section]))))
summary={}
for name in ['pre-guard','post-guard']:
    summary[name]=dict(medianFullErrorPeakGainDb=float(np.median([r['variants'][name]['fullErrorPeakGainDb']for r in rows])),
        medianFullErrorRmsGainDb=float(np.median([r['variants'][name]['fullErrorRmsGainDb']for r in rows])),
        medianPairedEffectRmsGainDb=float(np.median([r['variants'][name]['pairedEffectRmsGainDb']for r in rows])),
        worstMixedActive100ms=min((w for w in windows if w['variant']==name),key=lambda w:w['errorGainDb']))
summary['medianOracleCorrectionSpectralEnergyRetainedFraction']=float(np.median([r['oracleCorrectionSpectralEnergyRetainedFraction']for r in rows]))
result=dict(summary=summary,events=rows,runSha256=sha(root/'run.json'),sourceSha256=sha(Path(__file__)),
    scope='Diagnostic ceiling using unavailable clean target, NOT attained noise suppression. Post-guard paired-effect reduction of6.0206dB follows mathematically from averaging noisy and paired-clean final output; it is not a learned improvement. Full-error metrics include speech changes. No parameter search.')
(root/'results.json').write_text(json.dumps(result,indent=2));print(json.dumps(result['summary'],indent=2))
