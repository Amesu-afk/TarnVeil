"""Report the predeclared off-event voice guard for the soft-target experiment."""
import argparse
import hashlib
import json
from pathlib import Path
import numpy as np
import soundfile as sf
from event_ratio_augmentation import event_regions

parser = argparse.ArgumentParser()
parser.add_argument('--output',required=True)
args = parser.parse_args()
repo = Path(__file__).resolve().parents[2]
root = Path('E:/TarnVeil_GTCRN_Training/experiments/smartnet-prod-2026-10-06')
old = repo/'output/playwright/smart-mouse-finish-2026-10-05'
cases = json.loads((old/'user-paired/cases.json').read_text())['cases']
def window_energy(wave):
    return np.lib.stride_tricks.sliding_window_view(wave,96)[::48].__pow__(2).mean(-1)
def decode(folder,case):
    wave,rate = sf.read(folder/f"{case['id']}-{attenuation}.wav",dtype='float64')
    assert rate == 48000
    return wave[48304:len(voice)-480+304]
results = []
for folder in sorted(root.glob('screen-*smear*-user')):
    if not (folder/'summary.json').exists():
        continue
    rows = []
    for case in cases:
        voice,_ = sf.read(case['target'],dtype='float64')
        mixed,_ = sf.read(case['input'],dtype='float64')
        hot = np.zeros(len(voice),dtype=bool)
        for start,end in event_regions(mixed-voice):
            hot[max(0,start-96):min(len(hot),end+1440)] = True
        usable = hot[48000:len(voice)-480]
        outside = ~np.lib.stride_tricks.sliding_window_view(usable,96)[::48].any(-1)
        for attenuation in [0,15,30]:
            level = 10**(-attenuation/20)
            target = voice[48000:-480]*level
            output,before = decode(folder,case),decode(old/'user-v5',case)
            voiced = window_energy(target)>max(float(window_energy(target).max())*.002,1e-20)
            selected = outside&voiced
            error,baseline = window_energy(output-target),window_energy(before-target)
            difference = float(10*np.log10(max(float(error[selected].sum()),1e-30)/max(float(baseline[selected].sum()),1e-30))) if selected.any() else None
            gain = float(20*np.log10(max(abs(float(np.dot(target,output))),1e-30)/max(abs(float(np.dot(target,before))),1e-30)))
            rows.append({'case':case['id'],'kind':case['kind'],'attenuation':attenuation,'offEventVoicedWindows':int(selected.sum()),
                         'offEventErrorGrowthDBVsV5':difference,'projectionGainChangeDBVsV5':gain,
                         'passed':bool((difference is None or difference<=.1) and abs(gain)<=.25)})
    summary = json.loads((folder/'summary.json').read_text())
    comparison = json.loads((folder/'comparison-v5.json').read_text())
    clean_ids = {c['id'] for c in cases if c['kind']=='clean'}
    clean_regressions = [r for r in comparison['regressions'] if r['scene'] in clean_ids]
    production_comparison = json.loads((folder/'comparison-production.json').read_text())
    production_clean_regressions = [r for r in production_comparison['regressions'] if r['scene'] in clean_ids]
    result = {'folder':str(folder),'originalCleanMetricSummary':summary,'softTargetOffEventGuardPassed':all(r['passed'] for r in rows),
              'cleanControlsV5Regressions':len(clean_regressions),'cleanControlsProductionRegressions':len(production_clean_regressions),
              'cleanControlsGuardPassed':not clean_regressions and not production_clean_regressions,'rows':rows}
    results.append(result)
report = {'specSHA256':hashlib.sha256((repo/'output/playwright/smart-next-2026-10-06/smear-evaluation-spec.json').read_bytes()).hexdigest(),
          'scope':'Paired older development recordings; original clean speech. Event error is not source-separated speech damage.',
          'models':len(results),'results':results,'productionCandidate':False}
Path(args.output).write_text(json.dumps(report,indent=2),encoding='utf8')
print(json.dumps({'models':len(results),'modelsWithOffEventFailures':sum(not r['softTargetOffEventGuardPassed'] for r in results),
                  'summary':[{'model':Path(r['folder']).name,'offEventGuardPassed':r['softTargetOffEventGuardPassed'],'cleanRegressions':r['cleanControlsV5Regressions']} for r in results]}))
