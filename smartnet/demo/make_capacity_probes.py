"""Freeze a tiny training-only ability test, never a product acceptance corpus."""
import argparse
import hashlib
import json
from pathlib import Path
import numpy as np
import soundfile as sf
from event_ratio_augmentation import event_regions
from smear_target import hann_click_target

parser = argparse.ArgumentParser()
parser.add_argument('--output',required=True)
args = parser.parse_args()
out = Path(args.output).resolve()
if (out/'manifest.json').exists():
    raise RuntimeError('Refusing to overwrite frozen probes')
out.mkdir(parents=True,exist_ok=True)
repo = Path(__file__).resolve().parents[2]
previous = Path('E:/TarnVeil_GTCRN_Training/experiments/smartnet-prod-2026-10-06')
training_sources = json.loads((previous/'refiner-smear-ungated/training-sources.json').read_text())
mouse_path = repo/'output/playwright/smart-mouse-finish-2026-10-05/user-recordings/older-mouse-only.wav'
mouse,rate = sf.read(mouse_path,dtype='float32');assert rate==48000
regions = sorted(event_regions(mouse),key=lambda r:-float(np.square(mouse[r[0]:r[1]]).sum()))
regions = [r for r in regions if 96<r[0]<len(mouse)-4800 and r[1]-r[0]<3840]
count,length,peak_at = 4,72000,33600
rng = np.random.default_rng(20261117)
selected = []
for raw_path in training_sources['clean']:
    path = Path(raw_path)
    audio,rate = sf.read(path,dtype='float32',always_2d=True)
    if rate!=48000 or len(audio)<length:
        continue
    audio = audio.mean(1)
    at = int(rng.integers(0,len(audio)-length+1))
    voice = audio[at:at+length].copy()
    if float(np.max(abs(voice[peak_at-480:peak_at+481])))<.01:
        continue
    selected.append((path,at,voice))
    if len(selected)==count:
        break
if len(selected)!=count:
    raise RuntimeError('Not enough voiced fixed examples')
cases,analysis,source_rows = [],[],[]
for index,(path,offset,voice) in enumerate(selected):
    voice *= .2/max(float(np.percentile(abs(voice),99.9)),1e-6)
    voice *= min(1.,.55/max(float(np.max(abs(voice))),1e-6))
    ending = index==2
    if ending:
        # Valid overlap, followed by a speech pause: tail synthesis is needed.
        stop = peak_at+288
        voice[stop-96:stop] *= np.linspace(1,0,96,dtype='float32')
        voice[stop:] = 0
    start,end = regions[index]
    pulse = mouse[start:end].copy()
    local_peak = int(np.argmax(abs(pulse)))
    # Preserve the recorded event's interior and make its bounded tail explicit.
    edge = min(48,local_peak,len(pulse)-local_peak-1)
    if edge:
        pulse[:edge] *= np.linspace(0,1,edge,dtype='float32')
        pulse[-edge:] *= np.linspace(1,0,edge,dtype='float32')
    ratio = -12. if index in [0,2] else -24.
    voice_peak = float(np.max(abs(voice[peak_at-480:peak_at+481])))
    pulse *= voice_peak*10**(ratio/20)/float(np.max(abs(pulse)))
    noise = np.zeros(length,dtype='float32')
    position = peak_at-local_peak
    noise[position:position+len(pulse)] = pulse
    desired,events = hann_click_target(noise,voice)
    assert events and not any(e['tailTruncated'] for e in events)
    event_start = min(e['start'] for e in events)
    event_end = max(e['end']+1200 for e in events)
    case_id = f'fixed-{index}'
    paths = {}
    for label,wave in [('input',voice+noise),('clean',voice),('desired',desired),('noise',noise)]:
        saved = out/f'{case_id}-{label}.wav';sf.write(saved,wave,48000,subtype='FLOAT');paths[label]=str(saved)
    cases.append({'id':case_id,'input':paths['input'],'clean':paths['clean'],'desired':paths['desired'],'noise':paths['noise'],
                  'eventStart':event_start,'eventEnd':event_end,'clickPeakSample':peak_at,'ratioDB':ratio,
                  'speechStopsAfterEventPeak':ending,'samples':length})
    for label in ['input','clean','desired']:
        analysis.append({'id':f'{case_id}-{label}','input':paths[label]})
    source_rows.append({'id':case_id,'speechPath':str(path),'speechOffset':offset,
                        'speechSHA256':hashlib.sha256(path.read_bytes()).hexdigest(),'mousePath':str(mouse_path),
                        'mouseSourceStart':start,'mouseSourceEnd':end,'events':events})
result = {'seed':20261117,'scope':'Tiny fixed TRAINING ability test. Its scores do not demonstrate generalization or production readiness.',
          'currentMixedUserRecordingIncluded':False,'freshHoldoutIncluded':False,'oldMouseOnlyUsed':True,
          'speechFromPreviousTrainingPool':True,'sampleRate':48000,'cases':cases,'sources':source_rows}
(out/'manifest.json').write_text(json.dumps(result,indent=2),encoding='utf8')
(out/'analysis-cases.json').write_text(json.dumps({'cases':analysis},indent=2),encoding='utf8')
print(json.dumps({'fixedCases':len(cases),'analysisInputs':len(analysis),'scope':result['scope']}))
