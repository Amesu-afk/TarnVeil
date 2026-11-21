"""One fixed public-only spectral classification run; no audio modification."""
import ast,hashlib,importlib.util,json,shutil,time
from pathlib import Path
import numpy as np
import soundfile as sf
import torch
import torch.nn.functional as F

repo=Path('D:/RuDiscord_test');scripts=repo/'client/scripts/voice-robustness'
base=Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10')
out=base/'voice-spectral-click-detector-20261023';out.mkdir()
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest();load=lambda p:json.loads(p.read_text(encoding='utf-8'))
spec=importlib.util.spec_from_file_location('spectral_detector',scripts/'spectral-click-detector.py')
module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
torch.set_num_threads(2);checked=module.checks();torch.manual_seed(2026102304);rng=np.random.default_rng(2026102304)
torch.backends.cuda.matmul.allow_tf32=False;torch.backends.cudnn.allow_tf32=False
sources=load(base/'voice-overlap-general-20261022/input-sources.json')
frozen=base/'voice-overlap-decoder-20261022/train-overlap-decoder.py'
assert sha(frozen)==load(frozen.parent/'plan-before-training.json')['trainerSha256']
plan=dict(seed=2026102304,steps=8000,snapshots=[8000],architectureChecks=checked,
          sourceManifestSha256=sha(base/'voice-overlap-general-20261022/input-sources.json'),
          trainerSha256=sha(Path(__file__)),modelSourceSha256=sha(scripts/'spectral-click-detector.py'),batchHelperSha256=sha(frozen),
          labels=dict(relativeNoisePeak=.15,postSupportSamples=384,frameSamples=120,outputLookaheadSamples=480),
          loss='Positive BCE mean + half negative mean/top10percent BCE + half paired-clean mean/top1percent BCE. Balanced class terms.',
          thresholdsToReport=[.5,.9,.99,.999],fixedHighThreshold=.99,
          developmentGates=dict(cleanFalsePositiveSampleFractionMax=.001,cleanFalseAlarmClustersMax=0,speechClickEventRecallMin=.8),
          eventWindowSamples=[-48,480],falseAlarmClusterGapSamples=960,
          scope='Same disjoint public444 speech/139 noise. One final8000 model,16 known development only; reserved voices untouched. Raw-only spectral classifier,10ms output lookahead, no denoise quality or browser timing claim, no private capture.')
(out/'plan-before-training.json').write_text(json.dumps(plan,indent=2));(out/'training-sources.json').write_text(json.dumps(sources,indent=2))
for path in [Path(__file__),scripts/'spectral-click-detector.py',frozen]:shutil.copyfile(path,out/path.name)
tree=ast.parse(frozen.read_text(encoding='utf-8'))
exec(compile(ast.Module(body=[n for n in tree.body if isinstance(n,ast.FunctionDef)and n.name in {'read','excerpt','batch'}],type_ignores=[]),str(frozen),'exec'),globals())
speech=[read(r)for r in sources['speech']];noises=[read(r)[:480000]for r in sources['noise']]
mouse=[i for i,r in enumerate(sources['noise'])if r['kind']in ['real_mouse','real_trackpad','mouse_click']];length=57600
model=module.SpectralDetector().cuda().train();optimizer=torch.optim.Adam(model.parameters(),lr=3e-4)
history=[];started=time.monotonic();print(json.dumps(dict(steps=8000,parameters=sum(p.numel()for p in model.parameters()),publicSpeechFiles=len(speech),noiseFiles=len(noises),scope='Detector only, no audio changed')),flush=True)
def hard_negative(logits,fraction):
    loss=F.softplus(logits).flatten();return .5*loss.mean()+.5*loss.topk(max(1,int(len(loss)*fraction))).values.mean()
for step in range(1,8001):
    x,s=batch();logits=model(module.features(x),model.initial_state(4,'cuda'))[0]
    clean=model(module.features(s),model.initial_state(4,'cuda'))[0];target=module.labels(x-s)>0
    positive=(F.softplus(-logits)*target).sum()/target.sum().clamp_min(1)
    negative=hard_negative(logits[~target],.1);preserve=hard_negative(clean,.01)
    loss=positive+negative+preserve;assert torch.isfinite(loss)
    optimizer.zero_grad(set_to_none=True);loss.backward();torch.nn.utils.clip_grad_norm_(model.parameters(),3);optimizer.step()
    if step%1000==0:
        row=dict(step=step,seconds=time.monotonic()-started,loss=float(loss.detach()),positive=float(positive.detach()),negative=float(negative.detach()),clean=float(preserve.detach()));history.append(row);print(json.dumps(row),flush=True)
model=model.cpu().eval();torch.save(model.state_dict(),out/'detector-8000.pt')
torch.onnx.export(model,(torch.randn(1,4,129),model.initial_state()),str(out/'detector-8000.onnx'),
                  input_names=['features','hidden'],output_names=['click_logits','hidden_out'],opset_version=18,dynamo=False)
(out/'training-result.json').write_text(json.dumps(dict(history=history,seconds=time.monotonic()-started,
    onnxSha256=sha(out/'detector-8000.onnx'),checkpointSha256=sha(out/'detector-8000.pt'),planSha256=sha(out/'plan-before-training.json')),indent=2))
print('TRAINING COMPLETE',flush=True)
