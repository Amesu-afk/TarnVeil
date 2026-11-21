"""Matched full-WASM onset controls and fixed event-window learning diagnostics."""
import ast,hashlib,importlib.util,json,sys,shutil
from pathlib import Path
import numpy as np
import soundfile as sf
import torch
import torch.nn.functional as F
from safe_projection_loss import objectives
base=Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10');root=base/'voice-learnability-v1-20261023'
load=lambda p:json.loads(p.read_text(encoding='utf-8'));sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest();db=lambda v:float(20*np.log10(max(float(v),1e-20)));rms=lambda x:float(np.sqrt(np.mean(np.asarray(x,dtype='float64')**2)))
assert not(root/'matched-onset-results.json').exists()
manifest=load(root/'onset-screen/cases.json');newrun=load(root/'onset-screen/component-post/run.json');oldroot=base/'voice-projective-residual-20261023';oldrun=load(oldroot/'screen/component-post/run.json')
assert newrun['complete'];onsets=[]
for scene in manifest['cases']:
    ident=scene['id'];record=next(r for r in newrun['rows']if r['id']==ident);oldrecord=next(r for r in oldrun['rows']if r['id']==ident)
    def read(p,expected):
        assert sha(p)==expected;x,sr=sf.read(p,dtype='float64');assert sr==48000 and len(x)==480000;return x
    original=read(Path(scene['baselineFile']),scene['baselineRecord']['sha256']);old=read(oldroot/'screen/component-post'/(ident+'.wav'),oldrecord['sha256']);new=read(root/'onset-screen/component-post'/(ident+'.wav'),record['sha256']);target,sr=sf.read(scene['target'],dtype='float64');assert sr==48000
    onset=slice(144000,148800)
    windows=[]
    for at in range(144000,336000,4800):
        sl=slice(at,at+4800)
        if db(rms(target[sl]))<=-90:continue
        windows.append(dict(start=at/48000,newRmsLevelChangeDb=db(rms(new[sl]))-db(rms(original[sl])),newSourceErrorGainDb=db(rms((original-target)[sl]))-db(rms((new-target)[sl]))))
    onsets.append(dict(id=ident,baselineMaximumDifference=record['frozenPrimaryPcmMaxDifference'],oldFirst100msRmsLevelChangeDb=db(rms(old[onset]))-db(rms(original[onset])),newFirst100msRmsLevelChangeDb=db(rms(new[onset]))-db(rms(original[onset])),worstActive100msLevel=min(windows,key=lambda w:w['newRmsLevelChangeDb']),worstActive100msError=min(windows,key=lambda w:w['newSourceErrorGainDb'])))
(root/'matched-onset-results.json').write_text(json.dumps(dict(rows=onsets,worstNewFirst100msRmsLevelChangeDb=min(r['newFirst100msRmsLevelChangeDb']for r in onsets),scope='Same8 exposed public clean controls, actual original WASM/quiet protection/DSP. Old failed projection vs new learning experiment and original baseline. No click-benefit or generalization acceptance; no model/threshold selection.'),indent=2),encoding='utf-8')
# The following is a diagnostic on the same fixed train/validation examples;
# event windows are inherited from the existing130ms protocol, not selected wins.
assert not(root/'event-learning-diagnostic.json').exists()
frozen=root/'train-learnability-v1.py';plan=load(root/'plan-before-training.json');assert sha(frozen)==plan['trainerSha256']
tree=ast.parse(frozen.read_text(encoding='utf-8'));defs=[n for n in tree.body if isinstance(n,ast.FunctionDef)and n.name in ['imp','grids','cache_scene','tensors']];exec(compile(ast.Module(body=defs,type_ignores=[]),str(frozen),'exec'),globals())
features_module=imp('conditioned_residual_base',root/'conditioned-residual-model.py');projection=imp('projection_inspection',root/'projective-residual-model.py');synth=imp('synth_inspection',root/'click_peak_loss.py')
sys.path.insert(0,'E:/TarnVeil_GTCRN_Training/smartnet');from smartnet.model import SmartNetConfig,TarnVeilSmartNet
torch.set_num_threads(2);torch.backends.cuda.matmul.allow_tf32=False;torch.backends.cudnn.allow_tf32=False
checkpoint=torch.load('E:/TarnVeil_GTCRN_Training/smartnet/runs/smartnet-v54-psa-long-20260824-173527/checkpoint-80000.pt',map_location='cpu',weights_only=True);teacher=TarnVeilSmartNet(SmartNetConfig(**checkpoint['model_config'])).cuda().eval();teacher.load_state_dict(checkpoint['model'])
model=projection.ProjectiveResidual().cuda().eval();model.load_state_dict(torch.load(root/'projection-3000.pt',map_location='cuda',weights_only=True));events=[]
with torch.no_grad():
    for split in ['train','validation']:
        for scene in load(root/split/'cases.json')['cases']:
            if scene['kind']!='mixture':continue
            c=cache_scene(scene);v=tensors([c]);logits,_=model(v['features'],model.initial_state(1,'cuda'));_,_,candidate,oracle=objectives(logits,v['neural'],v['goal'],v['raw'],v['identity'])
            decode=lambda value:synth.fine_synthesize(value)[0,304:304+480000].cpu().numpy().astype('float64')
            a,b,o,s=[decode(value)for value in [v['neural'],candidate,oracle,v['goal']]];at=scene['eventSample'];section=slice(at-480,at+5760)
            events.append(dict(id=scene['id'],split=split,event=at,voiceRmsDbfs=scene['requestedSpeechRmsDbfs'],noisePeakDbfs=scene['requestedNoisePeakDbfs'],
                fullErrorRmsGainDb=db(rms((a-s)[section]))-db(rms((b-s)[section])),oracleFullErrorRmsGainDb=db(rms((a-s)[section]))-db(rms((o-s)[section])),
                fullErrorPeakGainDb=db(np.max(abs((a-s)[section])))-db(np.max(abs((b-s)[section]))),
                correctionFitGainDb=db(rms((a-o)[section]))-db(rms((b-o)[section]))))
summary={split:{key:float(np.median([r[key]for r in events if r['split']==split]))for key in ['fullErrorRmsGainDb','oracleFullErrorRmsGainDb','fullErrorPeakGainDb','correctionFitGainDb']}for split in ['train','validation']}
(root/'event-learning-diagnostic.json').write_text(json.dumps(dict(summary=summary,rows=events,scope='All24 fixed source-event windows, same130ms span, before quiet guard. Full error includes speech changes; no isolated-click or audible-benefit claim. Diagnostic addition, not replacement for failed frozen learning/quality gates.'),indent=2),encoding='utf-8')
shutil.copyfile(Path(__file__),root/Path(__file__).name)
print(json.dumps(dict(matchedOnsets=onsets,eventSummary=summary),indent=2))
