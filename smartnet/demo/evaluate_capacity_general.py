"""Keep the previously frozen attack and voice guards for the new pilot."""
import argparse
import hashlib
import json
from pathlib import Path
import numpy as np
import soundfile as sf
from event_ratio_augmentation import event_regions
from attack_metrics import event_attack,median_attack
parser=argparse.ArgumentParser();parser.add_argument('--root',required=True);args=parser.parse_args()
root=Path(args.root);repo=Path(__file__).resolve().parents[2]
old=repo/'output/playwright/smart-mouse-finish-2026-10-05'
cases=json.loads((old/'user-paired/cases.json').read_text())['cases']
def energies(w):return np.lib.stride_tricks.sliding_window_view(w,96)[::48].__pow__(2).mean(-1)
models=[]
for step in [1000,2000]:
    folder=root/f'screen-general-{step}-user';rows=[]
    for case in cases:
        voice,_=sf.read(case['target'],dtype='float64');mixed,_=sf.read(case['input'],dtype='float64')
        noise=mixed-voice;regions=event_regions(noise)
        centers=[a+int(np.argmax(abs(noise[a:b]))) for a,b in regions]
        centers=[at for at in centers if 48000<=at<len(voice)-2400]
        hot=np.zeros(len(voice),dtype=bool)
        for start,end in regions:hot[max(0,start-96):min(len(hot),end+1440)]=True
        outside=~np.lib.stride_tricks.sliding_window_view(hot[48000:len(voice)-480],96)[::48].any(-1)
        for attenuation in [0,15,30]:
            output,rate=sf.read(folder/f"{case['id']}-{attenuation}.wav",dtype='float64')
            before,_=sf.read(old/f"user-v5/{case['id']}-{attenuation}.wav",dtype='float64');assert rate==48000
            aligned=np.pad(output[304:],(0,304))[:len(voice)]
            aligned_before=np.pad(before[304:],(0,304))[:len(voice)]
            level=10**(-attenuation/20);target=voice[48000:-480]*level
            wave,previous=aligned[48000:-480],aligned_before[48000:-480]
            selected=outside&(energies(target)>max(float(energies(target).max())*.002,1e-20))
            current_error,old_error=energies(wave-target),energies(previous-target)
            growth=float(10*np.log10(max(float(current_error[selected].sum()),1e-30)/max(float(old_error[selected].sum()),1e-30))) if selected.any() else None
            gain=float(20*np.log10(max(abs(float(np.dot(target,wave))),1e-30)/max(abs(float(np.dot(target,previous))),1e-30)))
            attack=median_attack(event_attack(aligned,centers)) if centers else None
            old_attack=median_attack(event_attack(aligned_before,centers)) if centers else None
            delta={k:old_attack[k]-attack[k] if old_attack[k] is not None and attack[k] is not None else None for k in old_attack} if centers else None
            rows.append({'case':case['id'],'attenuation':attenuation,'kind':case['kind'],
                         'offEventErrorGrowthDBVsV5':growth,'projectionGainChangeDBVsV5':gain,
                         'voiceGuardPassed':bool((growth is None or growth<=.1) and abs(gain)<=.25),
                         'attackGainsVsV5':delta})
    gains={key:float(np.median([r['attackGainsVsV5'][key] for r in rows if r['attackGainsVsV5'] and r['attackGainsVsV5'][key] is not None])) for key in ['prominenceDB','crestDB','onsetSlew']}
    enough=sum([gains['prominenceDB']>=1,gains['crestDB']>=.5,gains['onsetSlew']>=.05])>=2
    no_harm=gains['prominenceDB']>=-.25 and gains['crestDB']>=-.25 and gains['onsetSlew']>=-.025
    summary=json.loads((folder/'summary.json').read_text())
    models.append({'step':step,'attackGainsVsV5':gains,'attackScreenPassed':bool(enough and no_harm),
                   'offEventGuardFailures':sum(not r['voiceGuardPassed'] for r in rows),'quality':summary,'rows':rows})
report={'scope':'Repeated older paired development recordings; perceptual audibility is not measured.',
        'attackSpecSHA256':hashlib.sha256((repo/'output/playwright/smart-next-2026-10-06/attack-metric-spec.json').read_bytes()).hexdigest(),
        'smearSpecSHA256':hashlib.sha256((repo/'output/playwright/smart-next-2026-10-06/smear-evaluation-spec.json').read_bytes()).hexdigest(),
        'models':models,'productionCandidate':False}
(root/'general-attack-voice.json').write_text(json.dumps(report,indent=2),encoding='utf8')
print(json.dumps([{k:m[k] for k in ['step','attackGainsVsV5','attackScreenPassed','offEventGuardFailures','quality']} for m in models]))
