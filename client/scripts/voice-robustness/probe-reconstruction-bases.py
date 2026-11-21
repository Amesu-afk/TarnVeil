"""Compare attainable reference corrections before choosing a new trainable form."""
import ast,hashlib,importlib.util,json,sys,shutil
from pathlib import Path
import numpy as np
import soundfile as sf
import torch
import torch.nn.functional as F
from safe_projection_loss import feasible_target
base=Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10');parent=base/'voice-learnability-v1-20261023';root=base/'voice-reconstruction-oracle-20261023';root.mkdir()
load=lambda p:json.loads(p.read_text(encoding='utf-8'));sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
frozen=parent/'train-learnability-v1.py';previous=load(parent/'plan-before-training.json');assert sha(frozen)==previous['trainerSha256']
tree=ast.parse(frozen.read_text(encoding='utf-8'));exec(compile(ast.Module(body=[n for n in tree.body if isinstance(n,ast.FunctionDef)and n.name in ['imp','grids']],type_ignores=[]),str(frozen),'exec'),globals())
synth=imp('synthesis_reference',parent/'click_peak_loss.py')
sys.path.insert(0,'E:/TarnVeil_GTCRN_Training/smartnet');from smartnet.model import SmartNetConfig,TarnVeilSmartNet
torch.set_num_threads(2);torch.backends.cuda.matmul.allow_tf32=False;torch.backends.cudnn.allow_tf32=False
checkpoint_path=Path('E:/TarnVeil_GTCRN_Training/smartnet/runs/smartnet-v54-psa-long-20260824-173527/checkpoint-80000.pt');assert sha(checkpoint_path)==previous['primaryCheckpointSha256']
checkpoint=torch.load(checkpoint_path,map_location='cpu',weights_only=True);teacher=TarnVeilSmartNet(SmartNetConfig(**checkpoint['model_config'])).cuda().eval();teacher.load_state_dict(checkpoint['model'])
manifest=load(parent/'train/cases.json')
plan=dict(casesSha256=sha(parent/'train/cases.json'),sourceManifestSha256=sha(parent/'input-sources.json'),scriptSha256=sha(Path(__file__)),
    variants=['bounded-real-post','paired-complex-post-half','physical-pre-half','physical-pre-full'],
    eventWindow=[-480,5760],selection='Training cases only. Inspect representation before any optimizer; no validation/reserved voices opened. Physical-pre-full uses exact known noise and is a feasibility oracle, not an achievable estimator.',
    scope='Frozen original primary, before unchanged quiet guard. True source noise/reference unavailable during a call. Full error and paired effect both include voice changes. No audible or production quality claim.')
(root/'plan-before-replay.json').write_text(json.dumps(plan,indent=2),encoding='utf-8');rows=[];controls=[]
db=lambda v:float(20*np.log10(max(float(v),1e-20)));rms=lambda v:float(np.sqrt(np.mean(np.asarray(v,dtype='float64')**2)))
with torch.no_grad():
    for scene in manifest['cases']:
        arrays=[]
        for key in ['input','target','noise']:
            p=Path(scene[key]);assert sha(p)==scene[key+'Sha256'];x,sr=sf.read(p,dtype='float32');assert sr==48000;arrays.append(x)
        x,s,n=arrays;assert np.max(abs(x-s-n))<1e-7
        inputs=np.stack([x,x-.5*n,x-n,s]);wave=torch.tensor(np.pad(inputs,((0,0),(0,48000))),device='cuda');long,fine,raw=grids(wave);h,q=teacher.initial_state(4,'cuda');neural=teacher(long,h,q,fine_spectrum=fine)[0]
        for i in range(4):
            for j in range(i):
                if np.array_equal(inputs[i],inputs[j]):neural[i].copy_(neural[j]);break
        decode=lambda v:synth.fine_synthesize(v[None])[0,304:304+480000].cpu().numpy().astype('float64')
        original=decode(neural[0]);clean=decode(neural[3]);truth=s.astype('float64');rawtruth=grids(wave[3:4])[2]
        _,real=feasible_target(neural[0:1],rawtruth,raw[0:1],torch.tensor([scene['kind']in ['control','silence']],device='cuda'))
        versions={'bounded-real-post':decode(real[0]),'paired-complex-post-half':decode(.5*(neural[0]+neural[3])),
            'physical-pre-half':decode(neural[1]),'physical-pre-full':decode(neural[2])}
        if scene['kind']in ['control','silence']:
            controls.append(dict(id=scene['id'],maximumDifferences={k:float(abs(v-original).max())for k,v in versions.items()}));continue
        if scene['kind']!='mixture':continue
        at=scene['eventSample'];sl=slice(at-480,at+5760)
        for name,value in versions.items():
            start=round(scene['activeStartSeconds']*48000);end=round(scene['activeEndSeconds']*48000);speech=slice(start,end)
            windows=[]
            for t in range(start,end-4800+1,4800):
                win=slice(t,t+4800)
                if rms(truth[win])<1e-7:continue
                windows.append(db(rms((original-truth)[win]))-db(rms((value-truth)[win])))
            rows.append(dict(id=scene['id'],variant=name,event=at,voiceRmsDbfs=scene['requestedSpeechRmsDbfs'],noisePeakDbfs=scene['requestedNoisePeakDbfs'],
                eventFullErrorRmsGainDb=db(rms((original-truth)[sl]))-db(rms((value-truth)[sl])),
                eventFullErrorPeakGainDb=db(np.max(abs((original-truth)[sl])))-db(np.max(abs((value-truth)[sl]))),
                pairedEffectRmsGainDb=db(rms((original-clean)[sl]))-db(rms((value-clean)[sl])),
                wholeActiveFullErrorGainDb=db(rms((original-truth)[speech]))-db(rms((value-truth)[speech])),worstActive100msErrorGainDb=min(windows)))
summary={name:dict(medianEventFullErrorRmsGainDb=float(np.median([r['eventFullErrorRmsGainDb']for r in rows if r['variant']==name])),medianPairedEffectRmsGainDb=float(np.median([r['pairedEffectRmsGainDb']for r in rows if r['variant']==name])),worstActive100msErrorGainDb=min(r['worstActive100msErrorGainDb']for r in rows if r['variant']==name))for name in plan['variants']}
result=dict(summary=summary,rows=rows,controls=controls,allCleanControlsExact=all(v==0 for r in controls for v in r['maximumDifferences'].values()),planSha256=sha(root/'plan-before-replay.json'),scope=plan['scope'])
(root/'results.json').write_text(json.dumps(result,indent=2),encoding='utf-8');shutil.copyfile(Path(__file__),root/Path(__file__).name);print(json.dumps(dict(summary=summary,allCleanControlsExact=result['allCleanControlsExact']),indent=2))
