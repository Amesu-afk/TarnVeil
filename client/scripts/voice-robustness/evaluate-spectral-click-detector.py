"""Fixed spectral-detector screen, with explicit10ms source-clock alignment."""
import hashlib,importlib.util,json,shutil,time
from pathlib import Path
import numpy as np
import soundfile as sf
import torch
import onnxruntime as ort

base=Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10');root=base/'voice-spectral-click-detector-20261023'
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest();load=lambda p:json.loads(p.read_text(encoding='utf-8'))
plan=load(root/'plan-before-training.json');training=load(root/'training-result.json')
manifest_path=base/'voice-overlap-decoder-20261022/screen/cases.json';manifest=load(manifest_path)
out=root/'screen';out.mkdir();shutil.copyfile(Path(__file__),root/Path(__file__).name)
evaluation=dict(fixedHighThreshold=plan['fixedHighThreshold'],thresholds=plan['thresholdsToReport'],
    eventWindowSamples=plan['eventWindowSamples'],falseAlarmClusterGapSamples=960,speechIntervalSamples=[144000,336000],
    scriptSha256=sha(Path(__file__)),manifestSha256=sha(manifest_path),outputLookaheadSamples=480,
    flush='Append480 exact zeros after the ten-second raw scene to finish the last ten milliseconds; no reference audio.',
    scope='Predeclared before processing. Same exposed16 public scenes; model output frame k predicts source frame k-4. No threshold selection or audio alteration.')
(root/'evaluation-before-processing.json').write_text(json.dumps(evaluation,indent=2))
assert sha(root/'detector-8000.onnx')==training['onnxSha256']
assert sha(root/'spectral-click-detector.py')==plan['modelSourceSha256']
spec=importlib.util.spec_from_file_location('frozen_spectral',root/'spectral-click-detector.py');module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
torch.set_num_threads(2);model=module.SpectralDetector().eval();model.load_state_dict(torch.load(root/'detector-8000.pt',map_location='cpu',weights_only=True))
options=ort.SessionOptions();options.intra_op_num_threads=1;options.inter_op_num_threads=1
session=ort.InferenceSession(str(root/'detector-8000.onnx'),options,providers=['CPUExecutionProvider'])
def stream(features):
    hidden=model.initial_state().numpy();parts=[];times=[]
    for at in range(0,features.shape[1],4):
        before=time.perf_counter();r=session.run(None,dict(features=features[:,at:at+4].copy(),hidden=hidden))
        times.append((time.perf_counter()-before)*1000);parts.append(r[0]);hidden=r[1]
    return np.concatenate(parts,axis=1)[0],times
rng=np.random.default_rng(2026102305);x=rng.normal(0,.2,(1,80,129)).astype('float32')
with torch.no_grad():expected=model(torch.from_numpy(x),model.initial_state())[0].numpy()[0]
actual,_=stream(x);export_difference=float(abs(expected-actual).max());assert export_difference<1e-5
def auc(scores,labels):
    _,inverse,counts=np.unique(scores,return_inverse=True,return_counts=True)
    ranks=np.cumsum(counts)-.5*(counts-1);positive=int(labels.sum());negative=len(labels)-positive
    return float((ranks[inverse[labels]].sum()-positive*(positive+1)/2)/(positive*negative))
rows=[];events=[];scores=[];labels=[];all_times=[]
for scene in manifest['cases']:
    raw,sr=sf.read(scene['input'],dtype='float32');target,tsr=sf.read(scene['target'],dtype='float32')
    assert sr==tsr==48000 and len(raw)==480000
    padded=np.pad(raw,(0,480))
    with torch.no_grad():features=module.features(torch.from_numpy(padded)[None]).numpy()
    logits,times=stream(features);all_times.extend(times)
    frame_probability=(1/(1+np.exp(-np.clip(logits.astype('float64'),-80,80)))).astype('float32')
    probability=np.repeat(frame_probability[4:],120);assert len(probability)==len(raw)
    path=out/(scene['id']+'-probabilities.f32');probability.tofile(path)
    label=np.zeros(len(raw),dtype=bool)
    if scene['kind']=='mixture':
        noise,nsr=sf.read(scene['noise'],dtype='float32');assert nsr==sr
        active=abs(noise)>.15*max(float(abs(noise).max()),1e-8)
        cumulative=np.r_[0,np.cumsum(active.astype('int64'))];index=np.arange(len(raw))
        label=(cumulative[index+1]-cumulative[np.maximum(0,index-384)])>0
        for event in scene['events']:
            lo,hi=event-480,event+5760
            if not(3.2*48000<lo<hi<6.8*48000):continue
            if np.sqrt(np.mean(target[lo:hi].astype('float64')**2))<10**((-42-scene['attenuationDb'])/20):continue
            events.append(dict(id=scene['id'],event=event,maximumProbability=float(probability[event-48:event+480].max())))
    interval=slice(144000,336000);scores.append(probability[interval]);labels.append(label[interval]);metrics=[]
    for threshold in plan['thresholdsToReport']:
        fired=probability[interval]>=threshold;indices=np.flatnonzero(fired)
        clusters=int(bool(len(indices)))+int(np.sum(np.diff(indices)>960))
        metrics.append(dict(threshold=threshold,firedSampleFraction=float(fired.mean()),clusters=clusters,
            labelledSampleRecall=float(fired[label[interval]].mean())if np.any(label[interval])else None))
    row=dict(id=scene['id'],kind=scene['kind'],probabilitiesSha256=sha(path),maximumSpeechProbability=float(probability[interval].max()),thresholds=metrics)
    rows.append(row);print(json.dumps(dict(id=row['id'],maximumSpeechProbability=row['maximumSpeechProbability'])),flush=True)
assert len(events)==21
summaries=[]
for threshold in plan['thresholdsToReport']:
    clean=[next(t for t in r['thresholds']if t['threshold']==threshold)for r in rows if r['kind']=='control']
    summaries.append(dict(threshold=threshold,cleanFalsePositiveSampleFraction=float(np.mean([r['firedSampleFraction']for r in clean])),
        cleanWorstFalsePositiveSampleFraction=max(r['firedSampleFraction']for r in clean),
        cleanFalseAlarmClusters=sum(r['clusters']for r in clean),speechClickEventRecall=float(np.mean([r['maximumProbability']>=threshold for r in events]))))
fixed=next(r for r in summaries if r['threshold']==plan['fixedHighThreshold'])
gates=dict(cleanFraction=fixed['cleanWorstFalsePositiveSampleFraction']<=.001,cleanNoAlarms=fixed['cleanFalseAlarmClusters']==0,eventRecall=fixed['speechClickEventRecall']>=.8)
result=dict(summary=summaries,gates=gates,allPassed=all(gates.values()),rows=rows,events=events,
    pooledSpeechSampleAuc=auc(np.concatenate(scores),np.concatenate(labels)),exportMaxDifference=export_difference,
    nativeClassifierOnlyP95Ms=float(np.percentile(all_times,95)),evaluationSha256=sha(root/'evaluation-before-processing.json'),trainingResultSha256=sha(root/'training-result.json'),
    boundary='Raw-only classifier, known public16 development, explicit10ms lookahead. No audio repair, device, acoustic or browser deadline proof. Reserved speakers untouched.')
(root/'screen-results.json').write_text(json.dumps(result,indent=2));print(json.dumps(dict(summary=summaries,gates=gates,auc=result['pooledSpeechSampleAuc']),indent=2))
