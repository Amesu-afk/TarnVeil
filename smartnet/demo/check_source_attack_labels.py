"""Peak labels retain known weak attacks and leave prior targets bit exact."""
import importlib.util
import json
from pathlib import Path
import numpy as np
import torch
from component_smear_loss import soften_component,component_labels

voice=np.full(18000,.01,dtype='float32');noise=np.zeros_like(voice)
noise[5000]=.1;noise[5500]=.001;noise[13000]=.002
known=[(4950,5250),(5450,5750),(12950,13250)]
desired,active,events,cap=soften_component(noise*.8,noise,voice,source_events=known)
assert events[0]['sourceAttackCenters']==[5000,5500] and events[1]['sourceAttackCenters']==[13000]
baseline=torch.from_numpy((voice+noise*.8)[None])
goal=torch.from_numpy((voice+desired)[None])
labels=component_labels(goal,baseline,torch.from_numpy(active[None]),torch.ones(1),[events],'source-attack')
for center in [5000,5500,13000]:
    assert bool(labels[0,center]) and not bool(labels[0,center+121])
for scale in [.0316227766,.001]:
    d,a,e,c=soften_component(noise*.8*scale,noise*scale,voice*scale,source_events=known)
    quiet=component_labels(torch.from_numpy((voice*scale+d)[None]),baseline*scale,torch.from_numpy(a[None]),torch.ones(1)*scale,[e],'source-attack')
    assert torch.equal(labels,quiet)
snapshot=Path('E:/TarnVeil_GTCRN_Training/experiments/smartnet-wide-ratio-2026-10-06/source-detector-wide/component_smear_loss.py')
spec=importlib.util.spec_from_file_location('previous_component',snapshot)
old=importlib.util.module_from_spec(spec);spec.loader.exec_module(old)
d,a,e,c=old.soften_component(noise*.8,noise,voice,source_events=known)
assert np.array_equal(d,desired) and np.array_equal(a,active) and c==cap
for mode in ['support','change','event-change']:
    previous=old.component_labels(goal,baseline,torch.from_numpy(active[None]),torch.ones(1),[e],mode)
    current=component_labels(goal,baseline,torch.from_numpy(active[None]),torch.ones(1),[events],mode)
    assert torch.equal(previous,current)
print(json.dumps({'passed':True,'priorTargetBitExact':True,'priorLabelsBitExact':True,'weakAttackRetained':True,
 'mergedAttackCentersRetained':True,'quietLabelsBitExact':True,'positiveRadiusSamples':120,
 'boundary':'Training supervision contract; not detector efficacy or production audio quality'}))
