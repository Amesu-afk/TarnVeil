"""One public-only noise reconstruction trial; no shipping model is replaced."""
import argparse,ast,hashlib,importlib.util,json,shutil,time
from pathlib import Path
import numpy as np
import soundfile as sf
import torch
import torch.nn.functional as F
parser=argparse.ArgumentParser();parser.add_argument('--tail',action='store_true');args=parser.parse_args()
repo=Path('D:/RuDiscord_test');scripts=repo/'client/scripts/voice-robustness';base=Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10')
steps=4000 if args.tail else 2000;seed=2026102311 if args.tail else 2026102307
out=base/('voice-noise-component-tail-20261023'if args.tail else'voice-noise-component-20261023');out.mkdir()
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest();load=lambda p:json.loads(p.read_text(encoding='utf-8'))
spec=importlib.util.spec_from_file_location('noise_component',scripts/'noise-component-model.py');module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
torch.set_num_threads(2);checked=module.checks();torch.manual_seed(seed);rng=np.random.default_rng(seed)
torch.backends.cuda.matmul.allow_tf32=False;torch.backends.cudnn.allow_tf32=False
sources=load(base/'voice-overlap-general-20261022/input-sources.json');frozen=base/'voice-overlap-decoder-20261022/train-overlap-decoder.py'
assert sha(frozen)==load(frozen.parent/'plan-before-training.json')['trainerSha256']
plan=dict(steps=steps,snapshots=[steps],seed=seed,architectureChecks=checked,
    modelSourceSha256=sha(scripts/'noise-component-model.py'),trainerSha256=sha(Path(__file__)),
    sourceManifestSha256=sha(base/'voice-overlap-general-20261022/input-sources.json'),batchHelperSha256=sha(frozen),
    targets='Actual separated public mechanical noise complex spectrum. Network estimates a complex component, not an event-wide speech attenuation gain.',
    loss=('Per-fine-frame component MSE normalized by local noise+.01raw power, plus2*local paired-clean component-to-zero and.5*10ms waveform RMS residual. Quiet frame denominator floor=1e-5scene power. No peak-only objective or clean reference at inference.'if args.tail else'Mean normalized complex component MSE +2*paired-clean component-to-zero. Positive scale=noisePower+.01*rawPower; paired-clean scale=cleanPower. No clean reference at inference.'),
    inferenceContract=dict(location='before unchanged production v54/quiet guard',
        eventDetector=('Frozen spectral400Hz GRU8000 at.5 plus independent estimated-noise/raw power fraction>.5, union over known fine analysis support.2.5ms ramps, no posthold. Post-model signed PCM cap retained.'if args.tail else'Frozen spectral400Hz GRU8000; same external.5 threshold,2.5ms ramps, no posthold. Only the estimated component is masked; raw speech is never multiplied by an event-wide gain.'),
        detectorOnnxSha256=load(base/'voice-spectral-click-detector-20261023/training-result.json')['onnxSha256']),
    development='Known16 first, reference=current production. No reserve consumption unless development passes. This is exploratory development, not calibrated classifier acceptance.',
    gates=dict(cleanWholeRegressionMaxDb=.2,clean100msRegressionMaxDb=1,quietMixtureRegressionMaxDb=.2,
        overlapMedianGainMinDb=1,overlapP10RegressionMaxDb=.2,pausePeakRegressionMaxDb=.2),
    boundary='Public444 speech/44 speakers/139 recordings, source-disjoint from known9 voices for this training. No private voice, new capture or deployment. Model and detector need joint validation; existing classifier strict.99 failure retained.')
(out/'plan-before-training.json').write_text(json.dumps(plan,indent=2));(out/'training-sources.json').write_text(json.dumps(sources,indent=2))
for p in [Path(__file__),scripts/'noise-component-model.py',scripts/'click_peak_loss.py',frozen]:shutil.copyfile(p,out/p.name)
spec_synth=importlib.util.spec_from_file_location('component_synthesis',out/'click_peak_loss.py');synth=importlib.util.module_from_spec(spec_synth);spec_synth.loader.exec_module(synth)
tree=ast.parse(frozen.read_text(encoding='utf-8'));exec(compile(ast.Module(body=[n for n in tree.body if isinstance(n,ast.FunctionDef)and n.name in {'read','excerpt','batch'}],type_ignores=[]),str(frozen),'exec'),globals())
speech=[read(r)for r in sources['speech']];noises=[read(r)[:480000]for r in sources['noise']];mouse=[i for i,r in enumerate(sources['noise'])if r['kind']in ['real_mouse','real_trackpad','mouse_click']];length=57600
model=module.NoiseComponent().cuda().train();optimizer=torch.optim.Adam(model.parameters(),lr=3e-4);history=[];started=time.monotonic()
print(json.dumps(dict(steps=steps,parameters=sum(p.numel()for p in model.parameters()),scope='True noise-component estimation, local-tail objective'if args.tail else'True noise-component estimation, public sources only')),flush=True)
for step in range(1,steps+1):
    x,s=batch();raw=module.spectrum(x);target=module.spectrum(x-s);clean=module.spectrum(s)
    mask=model(module.features(raw),model.initial_state(4,'cuda'))[0];estimate=module.component(raw,mask)
    clean_mask=model(module.features(clean),model.initial_state(4,'cuda'))[0];clean_estimate=module.component(clean,clean_mask)
    power=lambda t:t.square().sum(-1).mean((1,2))
    if args.tail:
        frame=lambda t:t.square().sum(-1).mean(-1)
        target_frame,raw_frame,clean_frame=frame(target),frame(raw),frame(clean)
        positive_scale=(target_frame+.01*raw_frame+1e-5*power(target)[:,None]).clamp_min(1e-15)
        clean_scale=(clean_frame+1e-5*power(clean)[:,None]).clamp_min(1e-15)
        noise_error=(frame(estimate-target)/positive_scale).mean();clean_error=(frame(clean_estimate)/clean_scale).mean()
        wave=synth.fine_synthesize(estimate-target)[:,304:];n=(wave.shape[-1]//480)*480
        block=lambda t:F.avg_pool1d(t[:,:n,None].transpose(1,2).square(),480,stride=240)[:,0]
        time_error=torch.log1p(block(wave)/(block(x-s)+.01*block(x)+1e-5*(x-s).square().mean(-1,keepdim=True)).clamp_min(1e-15)).mean()
        loss=noise_error+2*clean_error+.5*time_error
    else:
        scale=(power(target)+.01*power(raw)).clamp_min(1e-12)
        noise_error=(power(estimate-target)/scale).mean();clean_error=(power(clean_estimate)/power(clean).clamp_min(1e-12)).mean()
        loss=noise_error+2*clean_error
    assert torch.isfinite(loss)
    optimizer.zero_grad(set_to_none=True);loss.backward();torch.nn.utils.clip_grad_norm_(model.parameters(),3);optimizer.step()
    if step%250==0:
        row=dict(step=step,seconds=time.monotonic()-started,loss=float(loss.detach()),noiseError=float(noise_error.detach()),cleanError=float(clean_error.detach()));history.append(row);print(json.dumps(row),flush=True)
stem='component-'+str(steps);model=model.cpu().eval();torch.save(model.state_dict(),out/(stem+'.pt'))
torch.onnx.export(model,(torch.randn(1,4,257,2),model.initial_state()),str(out/(stem+'.onnx')),
    input_names=['features','hidden'],output_names=['noise_mask','hidden_out'],opset_version=18,dynamo=False)
(out/'training-result.json').write_text(json.dumps(dict(history=history,seconds=time.monotonic()-started,
    onnxSha256=sha(out/(stem+'.onnx')),checkpointSha256=sha(out/(stem+'.pt')),planSha256=sha(out/'plan-before-training.json'),
    runtimeMainModelSha256='37009b8639e3e1eb65d065b4b93e4053bf59485e8baed4e5afe50b4b8cdff5ce'),indent=2))
print('TRAINING COMPLETE',flush=True)
