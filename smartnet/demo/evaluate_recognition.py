"""Apply the frozen attack and voice guards to new recognition experiments."""
import argparse
import hashlib
import json
from pathlib import Path
import numpy as np
import soundfile as sf
from event_ratio_augmentation import event_regions
from attack_metrics import event_attack,median_attack

parser=argparse.ArgumentParser()
parser.add_argument('--root',required=True)
parser.add_argument('--modes',nargs='+',required=True)
parser.add_argument('--steps',type=int,nargs='+',default=[2000])
parser.add_argument('--output',required=True)
args=parser.parse_args()
root=Path(args.root);repo=Path(__file__).resolve().parents[2]
old=repo/'output/playwright/smart-mouse-finish-2026-10-05'
cases=json.loads((old/'user-paired/cases.json').read_text())['cases']

def energies(w):
    return np.lib.stride_tricks.sliding_window_view(w,96)[::48].__pow__(2).mean(-1)

def load_aligned(folder,case,attenuation,length):
    output,rate=sf.read(folder/f"{case['id']}-{attenuation}.wav",dtype='float64')
    if rate!=48000 or not np.isfinite(output).all():raise ValueError('Invalid output WAV')
    return np.pad(output[304:],(0,304))[:length]

models=[]
for mode in args.modes:
    for step in args.steps:
        folder=root/f'screen-{mode}-{step}-user';rows=[]
        for case in cases:
            voice,_=sf.read(case['target'],dtype='float64');mixed,_=sf.read(case['input'],dtype='float64')
            noise=mixed-voice;regions=event_regions(noise)
            centers=[a+int(np.argmax(abs(noise[a:b]))) for a,b in regions]
            centers=[at for at in centers if 48000<=at<len(voice)-2400]
            hot=np.zeros(len(voice),dtype=bool)
            for start,end in regions:hot[max(0,start-96):min(len(hot),end+1440)]=True
            outside=~np.lib.stride_tricks.sliding_window_view(hot[48000:len(voice)-480],96)[::48].any(-1)
            for attenuation in [0,15,30]:
                aligned=load_aligned(folder,case,attenuation,len(voice))
                level=10**(-attenuation/20);target=voice[48000:-480]*level
                wave=aligned[48000:-480]
                selected=outside&(energies(target)>max(float(energies(target).max())*.002,1e-20))
                attack=median_attack(event_attack(aligned,centers)) if centers else None
                row={'case':case['id'],'attenuation':attenuation,'kind':case['kind'],'baselines':{}}
                for name,path in [('production',old/'user-default'),('V5',old/'user-v5')]:
                    previous_aligned=load_aligned(path,case,attenuation,len(voice));previous=previous_aligned[48000:-480]
                    current_error,old_error=energies(wave-target),energies(previous-target)
                    growth=float(10*np.log10(max(float(current_error[selected].sum()),1e-30)/max(float(old_error[selected].sum()),1e-30))) if selected.any() else None
                    gain=float(20*np.log10(max(abs(float(np.dot(target,wave))),1e-30)/max(abs(float(np.dot(target,previous))),1e-30)))
                    before=median_attack(event_attack(previous_aligned,centers)) if centers else None
                    delta={k:before[k]-attack[k] if before[k] is not None and attack[k] is not None else None for k in before} if centers else None
                    row['baselines'][name]={'offEventErrorGrowthDB':growth,'projectionGainChangeDB':gain,
                        'voiceGuardPassed':bool((growth is None or growth<=.1) and abs(gain)<=.25),'attackGains':delta}
                rows.append(row)
        summary={'mode':mode,'step':step,'baselines':{},'rows':rows}
        for name in ['production','V5']:
            gains={key:float(np.median([r['baselines'][name]['attackGains'][key] for r in rows if r['baselines'][name]['attackGains'] and r['baselines'][name]['attackGains'][key] is not None])) for key in ['prominenceDB','crestDB','onsetSlew']}
            enough=sum([gains['prominenceDB']>=1,gains['crestDB']>=.5,gains['onsetSlew']>=.05])>=2
            no_harm=gains['prominenceDB']>=-.25 and gains['crestDB']>=-.25 and gains['onsetSlew']>=-.025
            summary['baselines'][name]={'attackGains':gains,'attackScreenPassed':bool(enough and no_harm),
                'offEventGuardFailures':sum(not r['baselines'][name]['voiceGuardPassed'] for r in rows)}
        summary['quality']=json.loads((folder/'summary.json').read_text())
        models.append(summary)
report={'scope':'Repeated older paired development recordings; these proxies do not measure audibility.',
    'attackSpecSHA256':hashlib.sha256((repo/'output/playwright/smart-next-2026-10-06/attack-metric-spec.json').read_bytes()).hexdigest(),
    'smearSpecSHA256':hashlib.sha256((repo/'output/playwright/smart-next-2026-10-06/smear-evaluation-spec.json').read_bytes()).hexdigest(),
    'models':models,'productionCandidate':False}
Path(args.output).write_text(json.dumps(report,indent=2),encoding='utf8')
print(json.dumps([{k:m[k] for k in ['mode','step','baselines','quality']} for m in models]))
