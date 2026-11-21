"""Inspect timing of exported scores on known old separate mouse events."""
import argparse
import json
from pathlib import Path
import numpy as np
import soundfile as sf
from event_ratio_augmentation import event_regions

parser=argparse.ArgumentParser(description=__doc__)
parser.add_argument('--scores',required=True)
parser.add_argument('--output',required=True)
args=parser.parse_args()
old=Path(__file__).resolve().parents[2]/'output/playwright/smart-mouse-finish-2026-10-05'
cases=json.loads((old/'user-paired/cases.json').read_text())['cases']
rows=[]
for case in cases:
    mixture,_=sf.read(case['input'],dtype='float64');voice,_=sf.read(case['target'],dtype='float64')
    noise=mixture-voice
    for attenuation in [0,15,30]:
        gate=np.fromfile(Path(args.scores)/f"{case['id']}-{attenuation}.f32",'float32')
        gate=np.pad(gate[304:],(0,304))[:len(noise)]
        for start,end in event_regions(noise):
            at=start+int(np.argmax(abs(noise[start:end])))
            if at<48000 or at>=len(noise)-2400:continue
            local_voice=float(np.max(abs(voice[max(0,at-480):at+481])))
            if local_voice<=max(float(np.max(abs(voice)))*.01,1e-15):continue
            left,right=at-240,at+1201
            score_at_peak=float(gate[max(0,at-24):at+25].mean())
            maximum=float(gate[left:right].max())
            offset=(left+int(np.argmax(gate[left:right]))-at)/48
            rows.append({'case':case['id'],'attenuation':attenuation,'center':at,
                'scoreAtPeakHalfMS':score_at_peak,'maxScoreMinus5Plus25MS':maximum,'maxScoreOffsetMS':offset})
levels=[]
for attenuation in [0,15,30]:
    selected=[r for r in rows if r['attenuation']==attenuation]
    levels.append({'attenuation':attenuation,'events':len(selected),
      'medianScoreAtPeak':float(np.median([r['scoreAtPeakHalfMS'] for r in selected])),
      'medianNearbyMaximum':float(np.median([r['maxScoreMinus5Plus25MS'] for r in selected])),
      'medianMaxOffsetMS':float(np.median([r['maxScoreOffsetMS'] for r in selected])),
      'peakScoreAtLeast70Fraction':float(np.mean([r['scoreAtPeakHalfMS']>=.7 for r in selected])),
      'peakScoreAtLeast90Fraction':float(np.mean([r['scoreAtPeakHalfMS']>=.9 for r in selected]))})
result={'levels':levels,'rows':rows,'developmentOnly':True,'independentSamples':False,
 'boundary':'Known original noise peaks, not source-separated surviving noise or measured perceived click audibility'}
Path(args.output).write_text(json.dumps(result,indent=2),encoding='utf8')
print(json.dumps({'levels':levels}))
