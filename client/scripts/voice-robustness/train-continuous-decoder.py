"""One fixed decoder fit to continuous oracle attenuation, full source history."""
import argparse, hashlib, json, shutil, sys, time
from pathlib import Path
import numpy as np
import torch
import torch.nn.functional as F
import onnx
import onnxruntime as ort

p=argparse.ArgumentParser();p.add_argument('output',type=Path);a=p.parse_args();root=a.output;out=root/'decoder-continuous-800';out.mkdir()
scripts=Path(__file__).parent;load=lambda p:json.loads(p.read_text(encoding='utf-8'));sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
plan=load(root/'plan-before-render.json');cached=load(root/'cache-run.json');grid=load(root/'training-grid.json');assert grid['complete']and load(root/'oracle-results.json')['gatePassed']
sys.path.insert(0,'E:/TarnVeil_GTCRN_Training/smartnet')
from smartnet.model import SmartNetConfig,TarnVeilSmartNet
from smartnet.export_onnx import SubframeExport
torch.set_num_threads(2);torch.manual_seed(2026102403);rng=np.random.default_rng(2026102403)
torch.backends.cuda.matmul.allow_tf32=False;torch.backends.cudnn.allow_tf32=False
checkpoint_path=Path('output/voice-quiet-click-repair-v2-20261021/encoder-1600.pt');checkpoint=torch.load(checkpoint_path,map_location='cpu',weights_only=True)
assert sha(checkpoint_path)=='51c55868bbccf29bff950bd8a5648ac7f0239d26fc75de2d1b29189633086748'
model=TarnVeilSmartNet(SmartNetConfig(**checkpoint['model_config'])).cuda().eval();model.load_state_dict(checkpoint['model'])
trainable=[]
for name,param in model.named_parameters():
    param.requires_grad_(name.startswith(('decoder1.','decoder2.','decoder3.','mask_head.')))
    if param.requires_grad:trainable.append(name)
training_plan=dict(seed=2026102403,steps=800,snapshots=[800],parentCheckpointSha256=sha(checkpoint_path),sourceManifestSha256=plan['sourceManifestSha256'],
    cacheRunSha256=sha(root/'cache-run.json'),trainingGridSha256=sha(root/'training-grid.json'),trainerSha256=sha(Path(__file__)),
    trainableNames=trainable,architectureChanged=False,encoderMemoryAuxiliaryFrozen=True,extraLookaheadSamples=0,runtimeModels=1,
    loss='Balanced positive/negative weighted Huber to continuous attenuation logits; original non-attenuation head logits retained at.25weight. No teacher-on-noisy-foreground output anchor. Separate clean controls remain mandatory.',
    optimizer=dict(kind='AdamW',decoderLearningRate=3e-5,headLearningRate=1e-4,weightDecay=0,gradientClip=3),
    sampling='One full11s sequence per step with original0.1/1/3/6s prefixes and flush.8-step strata normalMouse,quietMouse,normalKeyboard,quietKeyboard,clean,clean,noiseOnly,mixture. No carried-state truncation.',
    source='Existing public48-train/24-known-development scenes. Train only48. Every training spectrum produced by actual JavaScript DSP, every target from original streaming WASM.',
    stageGates=dict(trainMedianComplexCorrectionFitMinDb=3,cleanWholeRegressionMaxDb=.2,clean100msRegressionMaxDb=1,quietWholeMixtureRegressionMaxDb=.2,overlapMedianErrorGainMinDb=1),
    boundary='One final800-step snapshot. Known development is not fresh acceptance. This changes decoder features, unlike the preceding482-parameter frozen-feature fits. No new personal data, mic, reserved voices, product wiring or deployment.')
(out/'plan-before-training.json').write_text(json.dumps(training_plan,indent=2),encoding='utf-8');shutil.copyfile(Path(__file__),out/Path(__file__).name)
row_map={r['id']:r for r in cached['rows']};grid_map={r['id']:r for r in grid['rows']};records=[]
for scene in plan['cases']:
    if scene['split']!='train' or scene['kind']=='silence':continue
    r=row_map[scene['id']];folder=root/'cache'/scene['id'];n=len(r['frames'])
    def data(name,shape,expected):
        path=folder/name;assert sha(path)==expected;return torch.from_numpy(np.fromfile(path,dtype='float32').reshape(shape))
    long=data('full-long.f32',(1,1100,513,2),grid_map[scene['id']]['hashes']['long'])
    fine=data('full-fine.f32',(1,1100,2,257,2),grid_map[scene['id']]['hashes']['fine'])
    old=data('logits.f32',(n,6,257),r['hashes']['logits']);targets=data('targets.f32',(n,2,257),r['hashes']['targets']);weights=data('weights.f32',(n,2,257),r['hashes']['weights'])
    records.append(dict(scene=scene,long=long,fine=fine,old=old.cuda(),targets=targets.cuda(),weights=weights.cuda(),frames=torch.tensor(r['frames'],device='cuda')))
groups={(family,level):[c for c in records if c['scene']['kind']=='mixture'and c['scene']['family']==family and c['scene']['requestedSpeechRmsDbfs']==level]for family in ['mouse','keyboard']for level in [-24,-42]}
groups['clean']=[c for c in records if c['scene']['kind']=='control'];groups['noise']=[c for c in records if c['scene']['kind']=='noise-only'];groups['mixture']=[c for c in records if c['scene']['kind']=='mixture']
schedule=[('mouse',-24),('mouse',-42),('keyboard',-24),('keyboard',-42),'clean','clean','noise','mixture']
tap={};handle=model.mask_head.register_forward_hook(lambda _m,_i,output:tap.update(logits=output))
optimizer=torch.optim.AdamW([dict(params=[v for k,v in model.named_parameters()if v.requires_grad and k.startswith('decoder')],lr=3e-5),dict(params=list(model.mask_head.parameters()),lr=1e-4)],weight_decay=0)
weighted=lambda loss,w:(loss*w).sum()/w.sum().clamp_min(1e-20)
history=[];started=time.monotonic();print(json.dumps(dict(stage='training',cases=len(records),steps=800,parameters=sum(p.numel()for p in model.parameters()if p.requires_grad))),flush=True)
model.train()
for step in range(1,801):
    group=groups[schedule[(step-1)%8]];c=group[int(rng.integers(len(group)))];long=c['long'].cuda();fine=c['fine'].cuda();h,q=model.initial_state(1,'cuda')
    model(long,h,q,fine_spectrum=fine);raw=tap['logits'][c['frames']];pred=raw[:,[0,3]]
    old_a=c['old'][:,[0,3]];positive=(c['targets']-old_a).abs()>.001;w=c['weights'];w=w/w.sum(-1,keepdim=True).clamp_min(1e-20)
    error=F.smooth_l1_loss(pred,c['targets'],beta=2,reduction='none')
    correct=weighted(error,w*positive);preserve=weighted(error,w*~positive)
    residual=weighted(F.smooth_l1_loss(raw[:,[1,2,4,5]],c['old'][:,[1,2,4,5]],beta=.5,reduction='none'),torch.cat([w[:,0:1].expand(-1,2,-1),w[:,1:2].expand(-1,2,-1)],1))
    loss=correct+preserve+.25*residual;assert torch.isfinite(loss)
    optimizer.zero_grad(set_to_none=True);loss.backward();norm=torch.nn.utils.clip_grad_norm_([p for p in model.parameters()if p.requires_grad],3);assert torch.isfinite(norm);optimizer.step()
    if step%100==0:
        row=dict(step=step,seconds=time.monotonic()-started,case=c['scene']['id'],loss=float(loss.detach()),positive=float(correct.detach()),preserve=float(preserve.detach()),residual=float(residual.detach()),gradientNorm=float(norm))
        history.append(row);(out/'training-progress.json').write_text(json.dumps(dict(history=history),indent=2),encoding='utf-8');print(json.dumps(row),flush=True)
handle.remove();model.eval();state={k:v.detach().cpu()for k,v in model.state_dict().items()}
assert all(torch.equal(v,checkpoint['model'][k])for k,v in state.items()if not k.startswith(('decoder1.','decoder2.','decoder3.','mask_head.')))
torch.save(dict(model_config=checkpoint['model_config'],model=state,production_candidate=False),out/'decoder-800.pt')
model=model.cpu();wrapper=SubframeExport(model,None);h,q=model.initial_state(1)
torch.onnx.export(wrapper,(torch.randn(1,1,513,2),h,q,torch.randn(1,1,2,257,2)),str(out/'decoder-800.onnx'),
    input_names=['spectrum','hidden','previous_log_magnitude','fine_spectrum'],output_names=['enhanced','hidden_out','log_magnitude_out','auxiliary_logits'],opset_version=18,dynamo=False)
onnx.checker.check_model(onnx.load(out/'decoder-800.onnx'))
# Export contract on independent random inputs and recurrent state, not quality.
opts=ort.SessionOptions();opts.intra_op_num_threads=1;opts.inter_op_num_threads=1;session=ort.InferenceSession(str(out/'decoder-800.onnx'),opts,providers=['CPUExecutionProvider']);maximum=0.
for level in [0.,.001,.1]:
    spectrum=torch.randn(1,1,513,2)*level;fine=torch.randn(1,1,2,257,2)*level;h,q=model.initial_state(1)
    with torch.no_grad():expected=wrapper(spectrum,h,q,fine)[0].numpy()
    actual=session.run(['enhanced'],dict(spectrum=spectrum.numpy(),fine_spectrum=fine.numpy(),hidden=h.numpy(),previous_log_magnitude=q.numpy()))[0]
    maximum=max(maximum,float(abs(actual-expected).max()))
assert maximum<1e-5
result=dict(history=history,seconds=time.monotonic()-started,planSha256=sha(out/'plan-before-training.json'),checkpointSha256=sha(out/'decoder-800.pt'),onnxSha256=sha(out/'decoder-800.onnx'),
    frozenEncoderMemoryAuxiliaryExact=True,nativeExportMaximumSpectrumDifference=maximum,acceptedImprovement=False,productChanged=False)
(out/'training-result.json').write_text(json.dumps(result,indent=2),encoding='utf-8');print(json.dumps(dict(stage='complete',seconds=result['seconds'],nativeExportMaximumSpectrumDifference=maximum)),flush=True)
