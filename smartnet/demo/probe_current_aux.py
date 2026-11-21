"""Current native auxiliary logits on actual client multires spectra.

Labels are from separate recorded speech/noise; this is development discrimination
on older recordings, not a calibrated gate or a new-device validation.
"""
import argparse
import json
from pathlib import Path
import sys
import time
import numpy as np
import torch

parser = argparse.ArgumentParser()
parser.add_argument('--output',required=True)
args = parser.parse_args()
repo = Path(__file__).resolve().parents[2]
sys.path.insert(0,'E:/TarnVeil_GTCRN_Training/smartnet')
from smartnet.model import SmartNetConfig, TarnVeilSmartNet
from quiet_input_model import create_conditioned_model,apply_feature_config
torch.set_num_threads(2)
old = repo/'output/playwright/smart-mouse-finish-2026-10-05'
cases = json.loads((old/'user-paired/cases.json').read_text())['cases']
cache = old/'user-cache'
manifest = {r['id']:r for r in json.loads((cache/'frames.json').read_text())['cases']}
grids = {}
for case in cases:
    count = manifest[case['id']]['frames']
    grids[case['id']] = (np.fromfile(cache/f"{case['id']}-long.f32",dtype='float32').reshape(1,count,513,2),
                         np.fromfile(cache/f"{case['id']}-fine.f32",dtype='float32').reshape(1,count,2,257,2))
def auc(scores,labels):
    labels = np.asarray(labels,dtype=bool)
    if not labels.any() or labels.all():
        return None
    unique,inverse,counts = np.unique(scores,return_inverse=True,return_counts=True)
    ends = np.cumsum(counts)
    ranks = (ends-(counts-1)/2)[inverse]
    positive,negative = labels.sum(),len(labels)-labels.sum()
    return float((ranks[labels].sum()-positive*(positive+1)/2)/(positive*negative))
models = [('production',Path('E:/TarnVeil_GTCRN_Training/smartnet/runs/smartnet-v54-psa-long-20260824-173527/checkpoint-80000.pt'),False),
          ('v5',repo/'output/playwright/smart-release-prep-2026-10-05/candidate.pt',True)]
rows = []
started = time.monotonic()
for name,path,conditioned in models:
    checkpoint = torch.load(path,map_location='cpu',weights_only=True)
    config = SmartNetConfig(**checkpoint['model_config'])
    model = create_conditioned_model(config,checkpoint) if conditioned else TarnVeilSmartNet(config)
    if conditioned:
        apply_feature_config(model,checkpoint)
    model.load_state_dict(checkpoint['model']);model.eval()
    for attenuation in [0,15,30]:
        level = 10**(-attenuation/20)
        logits_all,labels_all,speech_all,groups_all = [],[],[],[]
        with torch.inference_mode():
            for case in cases:
                long,fine = grids[case['id']]
                clean_id = case['id'].rsplit('-mouse',1)[0]+'-mouse0'
                clean_fine = grids[clean_id][1]
                noise_energy = ((fine-clean_fine)**2).sum(-1).mean((2,3))[0]
                voice_energy = (clean_fine**2).sum(-1).mean((2,3))[0]
                click_labels = noise_energy > max(float(noise_energy.max())*.02,1e-15)
                speech_labels = voice_energy > max(float(voice_energy.max())*.002,1e-15)
                h,p = model.initial_state(1);result = []
                for at in range(0,long.shape[1],96):
                    _,h,p,logits = model(torch.from_numpy(long[:,at:at+96]*level),h,p,fine_spectrum=torch.from_numpy(fine[:,at:at+96]*level))
                    result.append(logits.numpy().reshape(-1,3))
                logits_all.append(np.concatenate(result)[100:-5]);labels_all.append(click_labels[100:-5]);speech_all.append(speech_labels[100:-5])
                groups_all.extend([clean_id]*(len(click_labels)-105))
        logits,clicks,speech = np.concatenate(logits_all),np.concatenate(labels_all),np.concatenate(speech_all)
        groups = np.array(groups_all)
        for index in range(3):
            row = {'model':name,'attenuationDB':attenuation,'logit':index,'frames':len(clicks),'clickFrames':int(clicks.sum()),
                   'speechFrames':int(speech.sum()),'clickOverSpeechFrames':int((clicks&speech).sum()),
                   'aucClick':auc(logits[:,index],clicks),'aucSpeech':auc(logits[:,index],speech),
                   'aucClickGivenSpeech':auc(logits[speech,index],clicks[speech])}
            # Resample the FOUR underlying voice segments, not correlated frames
            # or three artificially attenuated copies as independent trials.
            unique = np.unique(groups)
            rng = np.random.default_rng(20261116)
            boot = []
            for _ in range(200):
                indices = np.concatenate([np.flatnonzero(groups==group) for group in rng.choice(unique,len(unique),replace=True)])
                selected = indices[speech[indices]]
                score = auc(logits[selected,index],clicks[selected])
                if score is not None:
                    boot.append(score)
            row['clusteredVoiceSegmentBootstrap95'] = np.percentile(boot,[2.5,97.5]).tolist() if boot else None
            row['independentVoiceSegments'] = len(unique)
            rows.append(row)
result = {'contract':'Actual current client long/fine cached spectra with current native model, recurrent state, and 1 s warmup',
          'scope':'Older separate recorded speech and mouse; labels known by construction; development, no current mixed-recording ground truth',
          'notCalibratedRuntimeGate':True,'originalModelTrainingExposureUnknown':True,'newDeviceIndependent':False,
          'rows':rows,'seconds':time.monotonic()-started}
Path(args.output).write_text(json.dumps(result,indent=2),encoding='utf8')
print(json.dumps({'seconds':result['seconds'],'transientRows':[r for r in rows if r['logit']==1]}))
