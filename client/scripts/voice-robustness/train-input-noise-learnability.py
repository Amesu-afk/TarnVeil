"""Fixed learnability pilot: actual mouse/keyboard noise before the main model."""
import argparse
import hashlib
import importlib.util
import json
import shutil
import time
from pathlib import Path

import numpy as np
import soundfile as sf
import torch
import torch.nn.functional as F

from voice_training_cases import place, scale_noise
from voice_source_contract import canonical_family, reject_overlap

parser = argparse.ArgumentParser()
parser.add_argument('lab', type=Path)
parser.add_argument('output', type=Path)
parser.add_argument('--event-balanced', action='store_true')
args = parser.parse_args()
lab, root = args.lab, args.output
root.mkdir()
scripts = Path(__file__).parent
load = lambda p: json.loads(p.read_text(encoding='utf-8'))
sha = lambda p: hashlib.sha256(p.read_bytes()).hexdigest()
sources = load(lab/'voice-learnability-v1-20261023/input-sources.json')
reject_overlap(sources['noise'], sources['validation']['noise'])
spec = importlib.util.spec_from_file_location('physical_noise', scripts/'noise-component-model.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
spec_synth = importlib.util.spec_from_file_location('fine_synthesis', scripts/'click_peak_loss.py')
synthesis = importlib.util.module_from_spec(spec_synth)
spec_synth.loader.exec_module(synthesis)
torch.set_num_threads(2)
torch.manual_seed(2026102401)
rng = np.random.default_rng(2026102401)
torch.backends.cuda.matmul.allow_tf32 = False
torch.backends.cudnn.allow_tf32 = False

def read(path, expected=None):
    if expected:
        assert sha(Path(path)) == expected
    x, sr = sf.read(path, dtype='float32', always_2d=True)
    assert sr == 48000 and np.isfinite(x).all()
    return x.mean(1)

cases = []
for split, part in [('train', sources), ('development', sources['validation'])]:
    frozen_path = lab/'voice-learnability-v1-20261023'/('train' if split == 'train' else 'validation')/'cases.json'
    old = load(frozen_path)['cases']
    keyboard = sorted((r for r in part['noise'] if r['kind'] in ['computer_keyboard', 'typing']), key=lambda r: (canonical_family(r), r['path']))
    assert keyboard
    for s in old:
        cases.append(dict(s, split=split, family='mouse' if s['kind'] == 'mixture' else s['kind']))
    # Same speech/levels, a distinct actual keyboard recording selected before
    # training. No source event/clean track is supplied to the network.
    for i, s in enumerate(s for s in old if s['kind'] == 'mixture'):
        row = keyboard[i % len(keyboard)]
        source = read(row['path'], row['sha256'])[:480000]
        n = round((s['activeEndSeconds']-s['activeStartSeconds'])*48000)
        event = s['eventSample']-round(s['activeStartSeconds']*48000)
        peak = int(np.argmax(abs(source)))
        start, placement = max(0, peak-event), max(0, event-peak)
        noise = np.zeros(n, dtype='float32')
        size = min(len(source)-start, n-placement)
        noise[placement:placement+size] = source[start:start+size]
        noise = place(scale_noise(noise, s['requestedNoisePeakDbfs']), 480000, round(s['activeStartSeconds']*48000))
        speech = read(s['target'], s['targetSha256'])
        raw = speech+noise
        assert abs(raw).max() < .98
        folder = root/split
        folder.mkdir(exist_ok=True)
        ident = s['id'].replace('-mixture-', '-keyboard-')
        input_path, noise_path = folder/(ident+'-input.wav'), folder/(ident+'-noise.wav')
        sf.write(input_path, raw, 48000, subtype='FLOAT')
        sf.write(noise_path, noise, 48000, subtype='FLOAT')
        cases.append(dict(s, id=ident, split=split, family='keyboard', input=str(input_path), noise=str(noise_path),
                          inputSha256=sha(input_path), noiseSha256=sha(noise_path), noiseSource=row))

plan = dict(seed=2026102401, steps=1200, snapshots=[1200], sourceManifestSha256=sha(lab/'voice-learnability-v1-20261023/input-sources.json'),
            mainModelSha256=sha(Path('client/smartnet-assets/smartnet-v54-clicks-v1.onnx')),
            modelSourceSha256=sha(scripts/'noise-component-model.py'), trainerSha256=sha(Path(__file__)),
            synthesisSourceSha256=sha(scripts/'click_peak_loss.py'), architectureChecks=module.checks(),
            target='Actual physical public source-noise complex spectrum before SmartNet; zero on clean speech. Signed complex mask bounded to+-2, with exact-zero component on zero input.',
            input='Raw microphone fine spectrum, causal past20-frame level normalization and log flux only. No clean track, event times, source ID, primary-model output or future frames at inference.',
            sampling='8 sequences: normal/quiet mouse and keyboard,2 clean speech,1 noise-only,1 silence.64 fine frames warmup plus256 supervised frames. GRU reset for each crop; evaluate full carried10s state. This truncated training context is explicit.',
            loss=('Positive noise-support frame component error divided by actual target-noise energy; separate negative-frame and clean-speech penalties normalized by raw energy. Known target support used only in the training loss. No processed-output difference target.' if args.event_balanced else 'Per20ms physical-noise component MSE normalized by noise power+.05raw power plus.1 differentiable waveform error. Clean-speech component-to-zero counted at2x; no processing-output difference target.'),
            learningGates=dict(trainMedianNoiseFitMinDb=3, developmentMedianNoiseFitMinDb=1, cleanCorrectionToSpeechRmsMaxDb=-35, zeroExact=True),
            boundary='Small already exposed development pilot. Speaker/recording-family split preserved from existing manifests; no reserved speakers, new mic, personal audio, production integration or subjective quality claim. Extra FFT/synthesis and compute timing not integrated or certified.')
(root/'cases.json').write_text(json.dumps(dict(cases=cases), indent=2), encoding='utf-8')
(root/'plan-before-training.json').write_text(json.dumps(plan, indent=2), encoding='utf-8')
for name in [Path(__file__).name, 'noise-component-model.py', 'click_peak_loss.py', 'voice_training_cases.py', 'voice_source_contract.py']:
    shutil.copyfile(scripts/name, root/name)

cache = []
for s in cases:
    raw = read(s['input'], s['inputSha256'])
    noise = read(s['noise'], s['noiseSha256'])
    assert raw.shape == noise.shape == (480000,)
    with torch.no_grad():
        r = module.spectrum(torch.tensor(np.pad(raw, (0,960)))[None])
        target = module.spectrum(torch.tensor(np.pad(noise, (0,960)))[None])
        feat = module.features(r)
    cache.append(dict(scene=s, raw=r[0].cuda(), target=target[0].cuda(), features=feat[0].cuda(), noise=noise))
train = [c for c in cache if c['scene']['split'] == 'train']
groups = {}
for family in ['mouse', 'keyboard']:
    for level in [-24, -42]:
        groups[(family, level)] = [c for c in train if c['scene']['family'] == family and c['scene']['requestedSpeechRmsDbfs'] == level]
for kind in ['control', 'noise-only', 'silence']:
    groups[kind] = [c for c in train if c['scene']['kind'] == kind]
model = module.NoiseComponent().cuda().train()
optimizer = torch.optim.Adam(model.parameters(), lr=3e-4)
steps, warm, count = 1200, 64, 320
history, started = [], time.monotonic()
print(json.dumps(dict(stage='prepared', scenes=len(cases), train=len(train), parameters=sum(p.numel() for p in model.parameters()), gpuAllocatedBytes=torch.cuda.memory_allocated())), flush=True)

def pick(group):
    return group[int(rng.integers(len(group)))]

for step in range(1, steps+1):
    chosen = [pick(groups[(f, l)]) for f in ['mouse', 'keyboard'] for l in [-24, -42]] + [pick(groups['control']) for _ in range(2)] + [pick(groups['noise-only']), pick(groups['silence'])]
    xx, rr, tt = [], [], []
    for c in chosen:
        s = c['scene']
        center = s.get('eventSample', round(s['activeStartSeconds']*48000)+24000)//240
        at = max(0, min(c['raw'].shape[0]-count, center-int(rng.integers(warm+16, count-16))))
        xx.append(c['features'][..., at:at+count])
        rr.append(c['raw'][at:at+count])
        tt.append(c['target'][at:at+count])
    x, raw, target = torch.stack(xx), torch.stack(rr), torch.stack(tt)
    mask = 2*model(x, model.initial_state(8, 'cuda'))[0]
    estimate = module.component(raw, mask)
    per_frame = lambda a: a.square().sum(-1).mean(-1)
    smooth = lambda a: F.avg_pool1d(F.pad(a[:,None], (3,0)), 4, stride=1)[:,0]
    scale = smooth(per_frame(target)+.05*per_frame(raw)).clamp_min(1e-12)
    spectral = (per_frame(estimate-target)[:,warm:]/scale[:,warm:]).mean(-1)
    # Linear synthesis of the residual; no target alignment optimization.
    residual = synthesis.fine_synthesize(estimate-target)[:, warm*240:]
    time_loss = residual.square().mean(-1)/(scale[:,warm:].mean(-1)/512).clamp_min(1e-12)
    weights = torch.tensor([1,1,1,1,2,2,1,1], device='cuda')
    if args.event_balanced:
        target_power = per_frame(target)[:,warm:]
        raw_power = per_frame(raw)[:,warm:]
        error_power = per_frame(estimate-target)[:,warm:]
        support = (target_power >= target_power.amax(-1,keepdim=True)*.001) & (target_power > 1e-18)
        fit = (error_power*support).sum(-1)/(target_power*support).sum(-1).clamp_min(1e-12)
        negative = ~support
        preserve = (error_power*negative).sum(-1)/(raw_power*negative).sum(-1).clamp_min(1e-12)
        loss = fit[:4].mean()+.5*fit[6]+preserve.mean()
    else:
        loss = ((spectral+.1*time_loss)*weights).mean()
    assert torch.isfinite(loss)
    optimizer.zero_grad(set_to_none=True)
    loss.backward()
    norm = torch.nn.utils.clip_grad_norm_(model.parameters(), 3)
    assert torch.isfinite(norm)
    optimizer.step()
    if step % 100 == 0:
        row = dict(step=step, seconds=time.monotonic()-started, loss=float(loss.detach()), spectral=[float(v) for v in spectral.detach()], gradientNorm=float(norm))
        history.append(row)
        (root/'training-progress.json').write_text(json.dumps(dict(history=history), indent=2), encoding='utf-8')
        print(json.dumps(row), flush=True)

model.eval()
torch.save({k:v.cpu() for k,v in model.state_dict().items()}, root/'input-noise-1200.pt')
rows = []
with torch.no_grad():
    for c in cache:
        s = c['scene']
        raw, target = c['raw'][None], c['target'][None]
        estimate = module.component(raw, 2*model(c['features'][None], model.initial_state(1,'cuda'))[0])
        delta = synthesis.fine_synthesize(estimate)[0,304:304+480000].cpu().numpy()
        source = read(s['input'], s['inputSha256'])
        row = dict(id=s['id'], split=s['split'], kind=s['kind'], family=s['family'],
                   predictedNoisePeak=float(abs(delta).max()), correctionToRawRmsDb=20*np.log10(max(float(np.linalg.norm(delta)),1e-20)/max(float(np.linalg.norm(source)),1e-20)))
        if s['kind'] == 'mixture':
            event=s['eventSample']; sl=slice(event-480,event+5760)
            truth=c['noise'][sl].astype('float64'); error=delta[sl].astype('float64')-truth
            row['physicalNoiseFitGainDb']=float(20*np.log10(max(float(np.linalg.norm(truth)),1e-20)/max(float(np.linalg.norm(error)),1e-20)))
        rows.append(row)
        folder=root/'preprocessed';folder.mkdir(exist_ok=True)
        sf.write(folder/(s['id']+'.wav'), source-.5*delta, 48000, subtype='FLOAT')
        row['preprocessedSha256']=sha(folder/(s['id']+'.wav'))
summary={}
for split in ['train','development']:
    part=[r for r in rows if r['split']==split]
    mix=[r for r in part if r['kind']=='mixture']; clean=[r for r in part if r['kind']=='control']
    summary[split]=dict(medianNoiseFitGainDb=float(np.median([r['physicalNoiseFitGainDb']for r in mix])),
                        worstCleanCorrectionToRawRmsDb=max(r['correctionToRawRmsDb']for r in clean),
                        mouseMedianNoiseFitGainDb=float(np.median([r['physicalNoiseFitGainDb']for r in mix if r['family']=='mouse'])),
                        keyboardMedianNoiseFitGainDb=float(np.median([r['physicalNoiseFitGainDb']for r in mix if r['family']=='keyboard'])))
gates=dict(trainFit=summary['train']['medianNoiseFitGainDb']>=3,developmentFit=summary['development']['medianNoiseFitGainDb']>=1,
           cleanProtection=all(s['worstCleanCorrectionToRawRmsDb']<=-35 for s in summary.values()),
           zeroExact=all(r['predictedNoisePeak']==0 for r in rows if r['kind']=='silence'))
result=dict(summary=summary,gates=gates,allLearningGatesPassed=all(gates.values()),rows=rows,history=history,
            checkpointSha256=sha(root/'input-noise-1200.pt'),planSha256=sha(root/'plan-before-training.json'),
            seconds=time.monotonic()-started,acceptedImprovement=False,productChanged=False,
            boundary=plan['boundary']+' Physical-noise fit measures the estimator before SmartNet, not final call quality. Saved half-strength outputs are diagnostic, not accepted audio.')
(root/'results.json').write_text(json.dumps(result,indent=2),encoding='utf-8')
print(json.dumps(dict(summary=summary,gates=gates),indent=2),flush=True)
