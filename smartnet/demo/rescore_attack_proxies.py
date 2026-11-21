"""Rescore saved actual output waveforms, retaining pre-existing voice guards."""
import argparse
import hashlib
import json
from pathlib import Path
import numpy as np
import soundfile as sf
from event_ratio_augmentation import event_regions
from attack_metrics import event_attack, median_attack

parser = argparse.ArgumentParser()
parser.add_argument('--output', required=True)
args = parser.parse_args()
repo = Path(__file__).resolve().parents[2]
old = repo/'output/playwright/smart-mouse-finish-2026-10-05'
spec = repo/'output/playwright/smart-next-2026-10-06/attack-metric-spec.json'
cases = json.loads((old/'user-paired/cases.json').read_text())['cases']
sources = []
for case in cases:
    if case['kind'] == 'clean':
        continue
    source, _ = sf.read(case['input'],dtype='float64')
    clean, _ = sf.read(case['target'],dtype='float64')
    noise = source-clean
    centers = [a+int(np.argmax(abs(noise[a:b]))) for a,b in event_regions(noise)]
    centers = [at for at in centers if 48000 <= at < len(clean)-2400]
    sources.append((case,clean,centers))
roots = [Path('E:/TarnVeil_GTCRN_Training/experiments/smartnet-prod-2026-10-05'),Path('E:/TarnVeil_GTCRN_Training/experiments/smartnet-prod-2026-10-06')]
directories = [old/'user-default',old/'user-v5']
directories += sorted(folder for root in roots for folder in root.glob('screen-*-user') if (folder/'results.json').exists())
directories += sorted(folder for root in roots for folder in root.glob('hybrid-*-user') if (folder/'results.json').exists())
# Reuse completed older current-grid renders when every paired file exists.
# Do not reinterpret arbitrary reports or incompatible historical DSP outputs.
for name in ['smart-balanced-2026-10-05','smart-tail-2026-10-05','smart-click-guard-2026-10-05','smart-mouse-finish-2026-10-05','smart-release-prep-2026-10-05']:
    owned = repo/'output/playwright'/name
    for metadata in owned.rglob('screening.json'):
        folder = metadata.parent
        if folder in directories or not (folder/'results.json').exists():
            continue
        if all((folder/f"{case['id']}-{attenuation}.wav").exists() for case,_,_ in sources for attenuation in [0,15,30]):
            directories.append(folder)
rows, failures = [], []
for folder in directories:
    per_case = []
    for case,clean,centers in sources:
        for attenuation in [0,15,30]:
            path = folder/f"{case['id']}-{attenuation}.wav"
            if not path.exists():
                failures.append({'folder': str(folder), 'missing': path.name});continue
            audio, rate = sf.read(path,dtype='float64')
            assert rate == 48000
            aligned = np.pad(audio[304:], (0,304))[:len(clean)]
            level = 10**(-attenuation/20)
            attack = median_attack(event_attack(aligned,centers))
            control = median_attack(event_attack(clean*level,centers))
            per_case.append({'case': case['id'], 'attenuation': attenuation, 'events': len(centers), 'attack': attack, 'cleanSpeechControl': control})
    row = {'folder': str(folder), 'cases': per_case}
    if (folder/'summary.json').exists():
        summary = json.loads((folder/'summary.json').read_text())
        row['existingVoiceQualitySummary'] = summary
        row['voiceGuardPassed'] = summary.get('regressionsVsProduction') == 0 and summary.get('regressionsVsV5') == 0
    rows.append(row)
v5 = next(row for row in rows if Path(row['folder']).name=='user-v5')
reference = {(c['case'],c['attenuation']):c for c in v5['cases']}
for row in rows:
    deltas = []
    for case in row['cases']:
        before = reference[(case['case'],case['attenuation'])]['attack']
        deltas.append({key: before[key]-case['attack'][key] if before[key] is not None and case['attack'][key] is not None else None for key in before})
    row['medianImprovementVsV5'] = {k:float(np.median([d[k] for d in deltas if d[k] is not None])) for k in ['prominenceDB','crestDB','onsetSlew']}
    gain = row['medianImprovementVsV5']
    enough = sum([gain['prominenceDB']>=1,gain['crestDB']>=.5,gain['onsetSlew']>=.05]) >= 2
    no_harm = gain['prominenceDB']>=-.25 and gain['crestDB']>=-.25 and gain['onsetSlew']>=-.025
    row['attackScreenPassed'] = bool(enough and no_harm)
    row['userSubsetPreselectionPassed'] = bool(row.get('voiceGuardPassed') and row['attackScreenPassed'])
report = {'metricSpecSHA256':hashlib.sha256(spec.read_bytes()).hexdigest(), 'scope':'Saved current-grid output WAVs; development paired probes; not all historical grid contracts',
          'audibilityMeasured':False,'voiceDamageAndResidualNoiseNotIdentifiedSeparately':True,'models':len(rows),'failures':failures,'rows':rows}
Path(args.output).write_text(json.dumps(report,indent=2),encoding='utf8')
print(json.dumps({'models': len(rows),'comparisons':sum(len(r['cases']) for r in rows),'failures':len(failures),
                  'passed':sum(r['userSubsetPreselectionPassed'] for r in rows),
                  'ranking':[{'model':Path(r['folder']).name, 'attackGains':r['medianImprovementVsV5'],'voiceGuard':r.get('voiceGuardPassed'),'attackScreen':r['attackScreenPassed']} for r in sorted(rows,key=lambda r:-r['medianImprovementVsV5']['prominenceDB'])[:8]]}))
