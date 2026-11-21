"""Solve a fixed linear-head diagnostic on exact frozen WASM decoder features."""
import argparse, hashlib, json, shutil, time
from pathlib import Path
import numpy as np
import onnx
from onnx import numpy_helper
import soundfile as sf
import torch
import torch.nn.functional as F

p=argparse.ArgumentParser();p.add_argument('output',type=Path);a=p.parse_args();root=a.output;scripts=Path(__file__).parent
load=lambda p:json.loads(p.read_text(encoding='utf-8'));sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
plan=load(root/'plan-before-render.json');run=load(root/'cache-run.json');assert run['complete']and run['planSha256']==sha(root/'plan-before-render.json')
assert not(root/'learning-plan-before-fit.json').exists()
torch.set_num_threads(2);torch.backends.cuda.matmul.allow_tf32=False;torch.backends.cudnn.allow_tf32=False
rows={r['id']:r for r in run['rows']};cache=[];oracle_rows=[]
db=lambda x:float(20*np.log10(max(float(x),1e-20)));rms=lambda x:float(np.sqrt(np.mean(np.asarray(x,dtype='float64')**2)))
for s in plan['cases']:
    r=rows[s['id']];base,sr=sf.read(root/(s['id']+'.wav'));oracle,_=sf.read(root/(s['id']+'-oracle.wav'));truth,_=sf.read(s['target']);assert sr==48000
    assert sha(root/(s['id']+'.wav'))==r['baselineSha256']and sha(root/(s['id']+'-oracle.wav'))==r['oracleSha256']
    result=dict(id=s['id'],split=s['split'],kind=s['kind'],family=s['family'],maximumDifference=float(abs(base-oracle).max()))
    if s['kind']=='mixture':
        e=s['eventSample'];sl=slice(e-480,e+5760);result['eventFullErrorRmsGainDb']=db(rms((base-truth)[sl]))-db(rms((oracle-truth)[sl]))
    oracle_rows.append(result)
    n=len(r['frames'])
    if not n:continue
    def array(name,shape):
        path=root/'cache'/s['id']/(name+'.f32');assert sha(path)==r['hashes'][name];return np.fromfile(path,dtype='float32').reshape(shape)
    features=torch.from_numpy(array('features',(n,48,257))).cuda()
    logits=array('logits',(n,6,257));base_a=torch.from_numpy(logits[:,[0,3]]).cuda()
    target=torch.from_numpy(array('targets',(n,2,257))).cuda();weights=torch.from_numpy(array('weights',(n,2,257))).cuda()
    x=F.unfold(features.unsqueeze(2),(1,5),padding=(0,2)).transpose(1,2).reshape(-1,240)
    x=torch.cat([x,torch.ones(len(x),1,device='cuda')],-1).to(torch.float64)
    cache.append(dict(scene=s,record=r,features=features,x=x,base_a=base_a,target=target,weights=weights,
                      fine=array('fine',(n,2,257,2)),enhanced=array('enhanced',(n,2,257,2))))
oracle_summary={}
for split in ['train','development']:
    mix=[r for r in oracle_rows if r['split']==split and r['kind']=='mixture']
    oracle_summary[split]=dict(medianEventFullErrorRmsGainDb=float(np.median([r['eventFullErrorRmsGainDb']for r in mix])),
                               mouseMedianGainDb=float(np.median([r['eventFullErrorRmsGainDb']for r in mix if r['family']=='mouse'])),
                               keyboardMedianGainDb=float(np.median([r['eventFullErrorRmsGainDb']for r in mix if r['family']=='keyboard'])))
oracle_gate=oracle_summary['train']['medianEventFullErrorRmsGainDb']>=1 and all(r['maximumDifference']==0 for r in oracle_rows if r['kind']in ['control','silence'])
(root/'oracle-results.json').write_text(json.dumps(dict(summary=oracle_summary,gatePassed=oracle_gate,rows=oracle_rows,boundary='Uses unavailable separate clean speech/noise; not an estimated mask or accepted suppressor. Original neural stage plus quiet guard, without integrated pause envelope.'),indent=2),encoding='utf-8')
if not oracle_gate:print(json.dumps(dict(stopped='Oracle gate failed',summary=oracle_summary),indent=2));raise SystemExit(0)

# The runtime head is linear in these already-computed features. A direct convex
# fit removes learning-rate/epoch ambiguity in this restricted diagnostic.
# This refinement is recorded before any fit; the provisional1600-step SGD in
# the render plan is not executed and is not reported as training.
learning_plan=dict(algorithm='Two fixed float64 standardized ridge normal-equation fits of attenuation-logit delta,lambda=.001. Both reported; no checkpoint/threshold selection.',
    replacesProvisionalRenderPlanSGD=True,sgdStepsActuallyExecuted=0,
    purpose='Determine what the frozen current decoder features and original linear head can represent; this is not a proof about the capacity of a retrained full SmartNet.',
    arms=['correction-only','balanced-controls'],trainableRows=[0,3],parameters=482,
    correctionOnly='Weights only at bins with nontrivial oracle logit delta; clean controls omitted. Diagnostic availability test, not a safe candidate.',
    balancedControls='Four equal-total-weight strata: mouse,keyboard,clean,noise-only; each scene/frame equal inside stratum, quarter-power raw-spectrum bin weights. Clean/outside-noise target delta zero.',
    regularization=.001,cacheRunSha256=sha(root/'cache-run.json'),sourceSha256=sha(Path(__file__)),
    learningGateMedianComplexCorrectionFitGainMinDb=3,qualityGatesUnchanged=plan['gates'],
    boundary='Fits use train only. Development is already exposed. Fixed two diagnostics; no closed voices or private audio. No claim that standardized ridge optimum minimizes speech error or has perceptual value.')
(root/'learning-plan-before-fit.json').write_text(json.dumps(learning_plan,indent=2),encoding='utf-8');shutil.copyfile(Path(__file__),root/Path(__file__).name)
original_path=Path('client/smartnet-assets/smartnet-v54-clicks-v1.onnx');model=onnx.load(original_path)
weight_name=next(w.name for w in model.graph.initializer if w.name.endswith('mask_head.weight'));bias_name=next(w.name for w in model.graph.initializer if w.name.endswith('mask_head.bias'))
weights0=numpy_helper.to_array(next(w for w in model.graph.initializer if w.name==weight_name)).copy();bias0=numpy_helper.to_array(next(w for w in model.graph.initializer if w.name==bias_name)).copy()
train=[c for c in cache if c['scene']['split']=='train']
stratum=lambda c:c['scene']['family']if c['scene']['kind']=='mixture'else c['scene']['kind']
groups={g:[c for c in train if stratum(c)==g]for g in ['mouse','keyboard','control','noise-only']}
outputs=[];started=time.monotonic()
for arm in learning_plan['arms']:
    solutions=[]
    for sub in range(2):
        gram=torch.zeros(241,241,dtype=torch.float64,device='cuda');rhs=torch.zeros(241,dtype=torch.float64,device='cuda');total=0.
        for c in train:
            x=c['x'];delta=(c['target'][:,sub]-c['base_a'][:,sub]).reshape(-1).to(torch.float64)
            w=c['weights'][:,sub];w=w/w.sum(-1,keepdim=True).clamp_min(1e-20);w=w.reshape(-1).to(torch.float64)
            if arm=='correction-only':w=w*(delta.abs()>.001)
            else:w=w/(len(groups[stratum(c)])*len(c['features']))
            if not w.any():continue
            gram+=x.T@(x*w[:,None]);rhs+=x.T@(delta*w);total+=float(w.sum())
        scale=gram.diag().clamp_min(1e-20).sqrt();normalized=gram/scale[:,None]/scale[None,:]
        solution=torch.linalg.solve(normalized+.001*torch.eye(241,device='cuda',dtype=torch.float64),rhs/scale)/scale
        assert torch.isfinite(solution).all();solutions.append(solution)
    delta=torch.stack(solutions).float();updated=weights0.copy();bias=bias0.copy()
    updated[[0,3]]+=delta[:,:240].reshape(2,48,5).cpu().numpy();bias[[0,3]]+=delta[:,240].cpu().numpy()
    candidate=onnx.load(original_path)
    for initializer in candidate.graph.initializer:
        if initializer.name==weight_name:initializer.CopyFrom(numpy_helper.from_array(updated,weight_name))
        if initializer.name==bias_name:initializer.CopyFrom(numpy_helper.from_array(bias,bias_name))
    onnx.checker.check_model(candidate);folder=root/arm;folder.mkdir();onnx.save(candidate,folder/'candidate.onnx')
    report=[]
    for c in cache:
        with torch.no_grad():pred=F.conv1d(c['features'],torch.tensor(updated[[0,3]],device='cuda'),torch.tensor(bias[[0,3]],device='cuda'),padding=2)
        old_q=torch.sigmoid(6-c['base_a']);q=torch.sigmoid(6-pred);desired_q=torch.sigmoid(6-c['target'])
        raw=torch.tensor(c['fine'],device='cuda');ideal=raw*(desired_q-old_q)[...,None];estimate=raw*(q-old_q)[...,None]
        ideal_norm=float(torch.linalg.vector_norm(ideal));error_norm=float(torch.linalg.vector_norm(ideal-estimate))
        s=c['scene'];report.append(dict(id=s['id'],split=s['split'],kind=s['kind'],family=s['family'],complexCorrectionFitGainDb=db(ideal_norm)-db(error_norm),
            predictedCorrectionNorm=float(torch.linalg.vector_norm(estimate)),oracleCorrectionNorm=ideal_norm))
        fine=c['enhanced']+estimate.cpu().numpy();data=fine.astype('float32').tobytes();path=folder/(s['id']+'.f32');path.write_bytes(data);report[-1]['fineSha256']=sha(path)
    summary={}
    for split in ['train','development']:
        mix=[r for r in report if r['split']==split and r['kind']=='mixture'];summary[split]=dict(medianComplexCorrectionFitGainDb=float(np.median([r['complexCorrectionFitGainDb']for r in mix])))
    out=dict(arm=arm,summary=summary,rows=report,modelSha256=sha(folder/'candidate.onnx'),
             fitGatePassed=summary['train']['medianComplexCorrectionFitGainDb']>=3,parameters=482,
             allOtherInitializersUnchanged=all(np.array_equal(numpy_helper.to_array(o),numpy_helper.to_array(n))for o,n in zip(model.graph.initializer,candidate.graph.initializer)if o.name not in [weight_name,bias_name]),
             nonAttenuationHeadRowsUnchanged=np.array_equal(weights0[[1,2,4,5]],updated[[1,2,4,5]])and np.array_equal(bias0[[1,2,4,5]],bias[[1,2,4,5]]))
    assert out['allOtherInitializersUnchanged']and out['nonAttenuationHeadRowsUnchanged']
    (folder/'fit-results.json').write_text(json.dumps(out,indent=2),encoding='utf-8');outputs.append(dict(arm=arm,summary=summary,fitGatePassed=out['fitGatePassed']))
result=dict(oracleSummary=oracle_summary,arms=outputs,seconds=time.monotonic()-started,learningPlanSha256=sha(root/'learning-plan-before-fit.json'),acceptedImprovement=False)
(root/'learning-results.json').write_text(json.dumps(result,indent=2),encoding='utf-8');print(json.dumps(result,indent=2),flush=True)
