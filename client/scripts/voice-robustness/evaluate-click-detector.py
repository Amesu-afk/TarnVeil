"""Frozen-threshold discrimination screen; detector never alters audio."""
import hashlib, importlib.util, json, time
from pathlib import Path
import numpy as np
import soundfile as sf
import torch
import torch.nn.functional as F
import onnxruntime as ort

base = Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10')
root = base / 'voice-click-detector-20261023'
sha = lambda p: hashlib.sha256(p.read_bytes()).hexdigest()
load = lambda p: json.loads(p.read_text(encoding='utf-8'))
plan = load(root / 'plan-before-training.json')
training = load(root / 'training-result.json')
manifest_path = base / 'voice-overlap-decoder-20261022/screen/cases.json'
manifest = load(manifest_path)
out = root / 'screen'
out.mkdir()
evaluation = dict(
    fixedHighThreshold=plan['fixedHighThreshold'], thresholds=plan['thresholdsToReport'],
    eventWindowSamples=[-48, 480], falseAlarmClusterGapSamples=960,
    speechIntervalSamples=[144000, 336000], relativeLabelPeak=.15, labelPostSamples=384,
    eventEligibility='Original 21 events: event-480>3.2s, event+5760<6.8s; target RMS in that window above -42-attenuation dBFS.',
    scriptSha256=sha(Path(__file__)), manifestSha256=sha(manifest_path),
    scope='Predeclared before processing. Exposed public16, no threshold selection, private audio or new holdout. Classifier only, no audio repair.')
(root / 'evaluation-before-processing.json').write_text(json.dumps(evaluation, indent=2))
assert sha(root / 'detector-4000.onnx') == training['onnxSha256']
assert sha(root / 'sample-click-model.py') == plan['modelSourceSha256']
spec = importlib.util.spec_from_file_location('frozen_detector', root / 'sample-click-model.py')
module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module)
torch.set_num_threads(2)
model = module.SampleClickModel('logits').eval()
model.load_state_dict(torch.load(root / 'detector-4000.pt', map_location='cpu', weights_only=True))
options = ort.SessionOptions(); options.intra_op_num_threads=1; options.inter_op_num_threads=1
session = ort.InferenceSession(str(root / 'detector-4000.onnx'), options, providers=['CPUExecutionProvider'])

def stream(features):
    states = [t.numpy() for t in model.initial_states()]; parts=[]; times=[]
    for at in range(0, features.shape[-1], 480):
        begin=time.perf_counter()
        values=session.run(None, dict(features=features[:,:,at:at+480].copy(), **{'state_'+str(i):s for i,s in enumerate(states)}))
        times.append((time.perf_counter()-begin)*1000); parts.append(values[0]); states=values[1:]
    return np.concatenate(parts, axis=-1)[0], times

rng = np.random.default_rng(2026102302)
features = rng.normal(0, .2, (1,2,480*8)).astype('float32')
with torch.no_grad(): expected=model(torch.from_numpy(features)).numpy()[0]
actual, _ = stream(features)
export_difference=float(np.max(abs(expected-actual)))
assert export_difference < 1e-5

def auc(scores, labels):
    # Exact average ranks for ties; no dependency or threshold optimization.
    values, inverse, counts=np.unique(scores, return_inverse=True, return_counts=True)
    ranks=np.cumsum(counts)-.5*(counts-1)
    positives=int(np.sum(labels)); negatives=len(labels)-positives
    assert positives and negatives
    return float((np.sum(ranks[inverse[labels]])-positives*(positives+1)/2)/(positives*negatives))

rows=[]; all_times=[]; pooled_scores=[]; pooled_labels=[]; events=[]
for scene in manifest['cases']:
    raw,sr=sf.read(scene['input'], dtype='float32'); assert sr==48000 and len(raw)==480000
    target,tsr=sf.read(scene['target'],dtype='float32'); assert tsr==sr
    x=torch.from_numpy(raw)[None]
    with torch.no_grad(): features=module.normalize(x,F.pad(x[:,1:]-x[:,:-1],(1,0))).numpy()
    logits,times=stream(features); all_times.extend(times)
    probabilities=(1/(1+np.exp(-np.clip(logits.astype('float64'),-80,80)))).astype('float32')
    probability_path=out/(scene['id']+'-probabilities.f32'); probabilities.tofile(probability_path)
    label=np.zeros(len(raw),dtype=bool)
    if scene['kind']=='mixture':
        noise,nsr=sf.read(scene['noise'],dtype='float32'); assert nsr==sr
        active=abs(noise)>.15*max(float(np.max(abs(noise))),1e-8)
        # Same causal post-dilation as training, no reference used in inference.
        cumulative=np.r_[0,np.cumsum(active.astype('int64'))]
        index=np.arange(len(raw)); label=(cumulative[index+1]-cumulative[np.maximum(0,index-384)])>0
        for event in scene['events']:
            lo,hi=event-480,event+5760
            if not(3.2*48000<lo<hi<6.8*48000): continue
            if np.sqrt(np.mean(target[lo:hi].astype('float64')**2))<10**((-42-scene['attenuationDb'])/20): continue
            events.append(dict(id=scene['id'],event=event,maximumProbability=float(probabilities[event-48:event+480].max())))
    speech=slice(144000,336000)
    pooled_scores.append(probabilities[speech]); pooled_labels.append(label[speech])
    metrics=[]
    for threshold in plan['thresholdsToReport']:
        fired=probabilities[speech]>=threshold; indices=np.flatnonzero(fired)
        clusters=int(bool(len(indices)))+int(np.sum(np.diff(indices)>960))
        metrics.append(dict(threshold=threshold,firedSampleFraction=float(np.mean(fired)),clusters=clusters,
                            labelledSampleRecall=float(np.mean(fired[label[speech]])) if np.any(label[speech]) else None))
    row=dict(id=scene['id'],kind=scene['kind'],probabilitiesSha256=sha(probability_path),maximumSpeechProbability=float(probabilities[speech].max()),thresholds=metrics)
    rows.append(row); print(json.dumps(dict(id=row['id'],maximumSpeechProbability=row['maximumSpeechProbability'])),flush=True)
assert len(events)==21
summaries=[]
for threshold in plan['thresholdsToReport']:
    clean=[next(t for t in r['thresholds'] if t['threshold']==threshold) for r in rows if r['kind']=='control']
    summaries.append(dict(threshold=threshold,cleanFalsePositiveSampleFraction=float(np.mean([r['firedSampleFraction']for r in clean])),
                          cleanWorstFalsePositiveSampleFraction=max(r['firedSampleFraction'] for r in clean),
                          cleanFalseAlarmClusters=sum(r['clusters'] for r in clean),
                          speechClickEventRecall=float(np.mean([r['maximumProbability']>=threshold for r in events]))))
fixed=next(r for r in summaries if r['threshold']==plan['fixedHighThreshold'])
gates=dict(cleanFraction=fixed['cleanWorstFalsePositiveSampleFraction']<=.001,cleanNoAlarms=fixed['cleanFalseAlarmClusters']==0,
           eventRecall=fixed['speechClickEventRecall']>=.8)
result=dict(summary=summaries,gates=gates,allPassed=all(gates.values()),rows=rows,events=events,
            pooledSpeechSampleAuc=auc(np.concatenate(pooled_scores),np.concatenate(pooled_labels)),
            exportMaxDifference=export_difference,nativeExtraModelP95Ms=float(np.percentile(all_times,95)),
            evaluationSha256=sha(root/'evaluation-before-processing.json'),trainingResultSha256=sha(root/'training-result.json'),
            boundary='Explicit click-label classification only. Event recall is any hit in [-1,+10)ms, with old21 eligible events. Known public development; does not establish denoise quality, device generalization, browser deadlines or AEC.')
(root/'screen-results.json').write_text(json.dumps(result,indent=2)); print(json.dumps(dict(summary=summaries,gates=gates,auc=result['pooledSpeechSampleAuc']),indent=2))
