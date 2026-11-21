"""Repeat the frozen final evaluation after a JSON scalar-type write error, no training."""
import ast,hashlib,importlib.util,json,sys,shutil
from pathlib import Path
import numpy as np
import soundfile as sf
import torch
import torch.nn.functional as F
import onnxruntime as ort
from safe_projection_loss import objectives,applied_gain
base=Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10');root=base/'voice-learnability-v1-20261023'
load=lambda p:json.loads(p.read_text(encoding='utf-8'));sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
assert not(root/'learnability-results.json').exists()
plan=load(root/'plan-before-training.json');training_result=load(root/'training-result.json');frozen=root/'train-learnability-v1.py'
assert sha(frozen)==plan['trainerSha256']and sha(root/'projection-3000.pt')==training_result['checkpointSha256']and sha(root/'projection-3000.onnx')==training_result['onnxSha256']
tree=ast.parse(frozen.read_text(encoding='utf-8'));functions=[n for n in tree.body if isinstance(n,ast.FunctionDef)and n.name in ['imp','grids','cache_scene','tensors','evaluate']]
exec(compile(ast.Module(body=functions,type_ignores=[]),str(frozen),'exec'),globals())
features_module=imp('conditioned_residual_base',root/'conditioned-residual-model.py');projection=imp('projection_recovery',root/'projective-residual-model.py');synth=imp('synth_recovery',root/'click_peak_loss.py')
sys.path.insert(0,'E:/TarnVeil_GTCRN_Training/smartnet');from smartnet.model import SmartNetConfig,TarnVeilSmartNet
torch.set_num_threads(2);torch.backends.cuda.matmul.allow_tf32=False;torch.backends.cudnn.allow_tf32=False
checkpoint_path=Path('E:/TarnVeil_GTCRN_Training/smartnet/runs/smartnet-v54-psa-long-20260824-173527/checkpoint-80000.pt');assert sha(checkpoint_path)==plan['primaryCheckpointSha256']
checkpoint=torch.load(checkpoint_path,map_location='cpu',weights_only=True);teacher=TarnVeilSmartNet(SmartNetConfig(**checkpoint['model_config'])).cuda().eval();teacher.load_state_dict(checkpoint['model'])
model=projection.ProjectiveResidual().cuda().eval();model.load_state_dict(torch.load(root/'projection-3000.pt',map_location='cuda',weights_only=True))
db=lambda v:float(20*np.log10(max(float(v),1e-20)));rms=lambda v:float(np.sqrt(np.mean(np.asarray(v,dtype='float64')**2)));rows=[]
with torch.no_grad():
    for split in ['train','validation']:
        for scene in load(root/split/'cases.json')['cases']:rows.append(evaluate(cache_scene(scene),split))
    logits,_=model(torch.zeros(1,8,257,2400,device='cuda'),model.initial_state(1,'cuda'));gain=applied_gain(logits)
    zero=dict(seconds=12,maximumPredictedRemovalFraction=float(logits.sigmoid().max()),appliedBins=int((gain<1).sum()),minimumGain=float(gain.min()))
# Execute the exact frozen summary and gate expressions, with only JSON scalar conversion.
tail=[n for n in tree.body if isinstance(n,ast.Assign)and any(isinstance(t,ast.Name)and t.id in ['summary','gates']for t in n.targets)or isinstance(n,ast.For)and isinstance(n.target,ast.Name)and n.target.id=='split']
exec(compile(ast.Module(body=tail,type_ignores=[]),str(frozen),'exec'),globals())
def scalar(value):
    if isinstance(value,np.generic):return value.item()
    raise TypeError(type(value).__name__)
result=dict(summary=summary,zeroInput=zero,gates=gates,allLearningGatesPassed=all(gates.values()),rows=rows,
    recovery=dict(frozenTrainerSha256=sha(frozen),scriptSha256=sha(Path(__file__)),modelUnchanged=True,optimizerExecuted=False),
    boundary='Exact frozen final calculation repeated after scalar JSON write failure, no retraining or threshold changes. Frozen-primary GPU replay before quiet guard; learning/internal-validation only, no production or audible quality acceptance.')
(root/'learnability-results.json').write_text(json.dumps(result,indent=2,default=scalar),encoding='utf-8')
model=model.cpu();fixture=root/'feature-fixture';fixture.mkdir();rng2=np.random.default_rng(2026102334)
raw=rng2.normal(0,.02,(1,40,257,2)).astype('float32');raw[:,:4]=0;neural=raw*rng2.uniform(.01,1,raw.shape).astype('float32')
with torch.no_grad():features=features_module.features(torch.from_numpy(raw),torch.from_numpy(neural));expected=model(features,model.initial_state())[0].numpy()
opts=ort.SessionOptions();opts.intra_op_num_threads=1;opts.inter_op_num_threads=1;session=ort.InferenceSession(str(root/'projection-3000.onnx'),opts,providers=['CPUExecutionProvider']);h=np.zeros((1,1,96),dtype='float32');parts=[]
for at in range(0,40,2):
    a,h=session.run(None,dict(features=features[...,at:at+2].numpy().copy(),hidden=h));parts.append(a)
maximum=float(abs(np.concatenate(parts,1)-expected).max());assert maximum<1e-5
features.numpy().tofile(fixture/'expected.f32');np.concatenate(parts,1).tofile(fixture/'native-logits.f32');h.tofile(fixture/'native-hidden.f32');raw[0].tofile(fixture/'raw.f32');neural[0].tofile(fixture/'neural.f32')
(root/'export-checks.json').write_text(json.dumps(dict(trainedPytorchNativeStreamingMaxDifference=maximum,modelSha256=sha(root/'projection-3000.onnx')),indent=2),encoding='utf-8')
shutil.copyfile(Path(__file__),root/Path(__file__).name);print(json.dumps(dict(summary=summary,zeroInput=zero,gates=gates),indent=2,default=scalar))
