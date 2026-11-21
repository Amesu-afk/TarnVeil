"""Rescreen every archived checkpoint compatible with today's actual DSP grid.

Keep the original metric guards and fixed attack metrics. Other grid contracts
remain explicitly untested rather than silently receiving a mismatched STFT.
"""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import time
import numpy as np
import soundfile as sf
import torch
from event_ratio_augmentation import event_regions
from attack_metrics import event_attack, median_attack

parser = argparse.ArgumentParser()
parser.add_argument('--output', required=True)
args = parser.parse_args()
out = Path(args.output).resolve()
if (out/'archive-results.json').exists():
    raise RuntimeError('Refusing completed output')
out.mkdir(parents=True, exist_ok=True)
repo = Path(__file__).resolve().parents[2]
root = out.parent
sys.path.insert(0,'E:/TarnVeil_GTCRN_Training/smartnet')
from smartnet.model import SmartNetConfig, TarnVeilSmartNet
torch.set_num_threads(2)
torch.backends.cuda.matmul.allow_tf32 = False
torch.backends.cudnn.allow_tf32 = False
inventory = json.loads((root/'archive-inventory.json').read_text())
models = [r for r in inventory['rows'] if r['currentMultiresGridCompatible']]
old = repo/'output/playwright/smart-mouse-finish-2026-10-05'
cache = old/'user-cache'
cases = [r for r in json.loads((old/'user-paired/cases.json').read_text())['cases'] if r['id'].startswith(('user-normal-0-','user-quiet-0-'))]
case_path = out/'cases.json';case_path.write_text(json.dumps({'cases':cases}),encoding='utf8')
frames = {r['id']:r for r in json.loads((cache/'frames.json').read_text())['cases']}
cached = {}
for case in cases:
    count = frames[case['id']]['frames']
    cached[case['id']] = (torch.from_numpy(np.fromfile(cache/f"{case['id']}-long.f32",dtype='float32').reshape(1,count,513,2)).cuda(),
                           torch.from_numpy(np.fromfile(cache/f"{case['id']}-fine.f32",dtype='float32').reshape(1,count,2,257,2)).cuda())
sources = []
for case in cases:
    mixed,_ = sf.read(case['input'],dtype='float64');clean,_ = sf.read(case['target'],dtype='float64')
    centers = [a+int(np.argmax(abs((mixed-clean)[a:b]))) for a,b in event_regions(mixed-clean)] if case['kind']!='clean' else []
    centers = [at for at in centers if 48000 <= at < len(clean)-2400]
    sources.append((case,centers))
def run(arguments):
    subprocess.run(arguments,check=True,capture_output=True,text=True,creationflags=subprocess.CREATE_NO_WINDOW)
rows, failures = [], []
started = time.monotonic()
for index, entry in enumerate(models):
    folder = out/f'model-{index:03d}'
    folder.mkdir(exist_ok=True)
    try:
        checkpoint = torch.load(entry['path'],map_location='cpu',weights_only=True)
        model = TarnVeilSmartNet(SmartNetConfig(**checkpoint['model_config'])).cuda().eval()
        model.load_state_dict(checkpoint['model'])
        del checkpoint
        with torch.inference_mode():
            for case in cases:
                long,fine = cached[case['id']]
                for attenuation in [0,15,30]:
                    level = 10**(-attenuation/20)
                    h,p = model.initial_state(1,'cuda');enhanced = []
                    for at in range(0,long.shape[1],96):
                        y,h,p,_ = model(long[:,at:at+96]*level,h,p,fine_spectrum=fine[:,at:at+96]*level)
                        if y.shape[-2:] != (257,2) or not torch.isfinite(y).all():
                            raise RuntimeError('Unexpected enhanced grid or nonfinite output')
                        enhanced.append(y.cpu().numpy())
                    np.concatenate(enhanced,axis=1).astype('float32').tofile(folder/f"{case['id']}-{attenuation}.f32")
        del model
        run(['node',str(repo/'client/scripts/smartnet-frame-cache.mjs'),'--mode','synthesize','--cases',str(case_path),
             '--spectra',str(folder),'--out',str(folder),'--remove-spectra','true'])
        run(['node',str(repo/'client/scripts/smartnet-score-outputs.mjs'),'--cases',str(case_path),'--waves',str(folder),'--out',str(folder/'results.json')])
        attack = []
        for case,centers in sources:
            if not centers:
                continue
            for attenuation in [0,15,30]:
                wave,_ = sf.read(folder/f"{case['id']}-{attenuation}.wav",dtype='float64')
                attack.append({'case':case['id'],'attenuation':attenuation,'attack':median_attack(event_attack(wave[304:],centers))})
        row = {'checkpoint':entry['path'],'run':entry['run'],'step':entry['step'],'folder':str(folder),'cases':18,'attack':attack}
        rows.append(row)
        (folder/'archive-metadata.json').write_text(json.dumps(row,indent=2),encoding='utf8')
        print(json.dumps({'checkpoint':index+1,'total':len(models),'elapsedSeconds':time.monotonic()-started}),flush=True)
    except Exception as error:
        failures.append({'checkpoint':entry['path'],'error':str(error)[:500]})
        print(json.dumps(failures[-1]),flush=True)
report = {'scope':'All archived native weights with matching long analysis and fine synthesis grids; two older recorded voices plus known separate mouse, 18 probes each',
          'metricSpecSHA256':hashlib.sha256((repo/'output/playwright/smart-next-2026-10-06/attack-metric-spec.json').read_bytes()).hexdigest(),
          'checkpointCandidates':len(models),'failures':failures,'sourceDeviceIndependent':False,'audiblePreferenceMeasured':False,
          'productionCandidate':False,'rows':rows,'seconds':time.monotonic()-started}
(out/'archive-results.json').write_text(json.dumps(report,indent=2),encoding='utf8')
print(json.dumps({'completed':len(rows),'failures':len(failures),'seconds':report['seconds']}),flush=True)
