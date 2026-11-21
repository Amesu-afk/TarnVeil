"""Post-run diagnostics. No fitting, voice capture, source changes or promotion."""
import argparse
import json
from pathlib import Path
import shutil
import time

import numpy as np
import soundfile as sf
import torch
import torch.nn.functional as F

from erb_core_model import ErbCoreCRN
from erb_banded_crn import complex_mask, oracle_mask
from erb_expanded_training import Sampler, save_json, sha, spectrum
from click_peak_loss import fine_synthesize


def db(value):
    return float(10 * np.log10(max(float(value), 1e-30)))


def pcm_metrics(output, target, raw):
    output, target, raw = [np.asarray(v, dtype='float64') for v in [output, target, raw]]
    power = float(np.sum(target * target))
    error = float(np.sum((output - target) ** 2))
    raw_error = float(np.sum((raw - target) ** 2))
    result = dict(errorEnergy=error, rawErrorEnergy=raw_error,
                  errorGainVsRawDb=db(raw_error) - db(error) if raw_error > 1e-20 else None)
    if power > 1e-12:
        projection = float(np.dot(output, target)) / power
        result.update(errorToSpeechDb=db(error / power),
            projectionDb=20 * np.log10(max(abs(projection), 1e-20)))
    return result


def main():
    p = argparse.ArgumentParser()
    p.add_argument('output', type=Path)
    p.add_argument('--study', type=Path, required=True)
    args = p.parse_args()
    root, study = args.output, args.study
    root.mkdir(exist_ok=False)
    plan = json.loads((study / 'plan-before-training.json').read_text())
    corpus = json.loads((study / 'corpus.json').read_text())
    checkpoint = study / 'checkpoint-20000.pt'
    prediction = json.loads((study / 'evaluation-20000/prediction-run.json').read_text())
    assert prediction['checkpointSha256'] == sha(checkpoint)
    protocol = dict(checkpointSha256=sha(checkpoint),
        corpusSha256=sha(study / 'corpus.json'),
        sourceSha256=sha(Path(__file__)),
        hypotheses=['Training torch STFT vs actual JS input mismatch',
            'Internal state after pure silence differs from cold-start training',
            'GPU whole sequence vs CPU streaming mismatch',
            'Loss/control error on ordinary-energy speech versus near-silent tails'],
        coldCounterfactual='Discard only exactly-zero leading spectral frames for neural inference; '
            'place predictions back on identical full source clock. Diagnostic only,not a VAD/runtime proposal.',
        prefixSweep='Same fixed training-only six-track batch under0/0.1/1/3/6s pure-zero pre-roll. No fitting.',
        boundary='Existing120cases are reused development. Existing strict gates and failures remain. '
            'No claim that a counterfactual reset removes actual noise or is a deployable filter.')
    save_json(root / 'diagnostic-plan-before-running.json', protocol)
    save_json(root / 'plan-before-training.json', plan)
    save_json(root / 'corpus.json', corpus)
    save_json(root / 'training-result.json', dict(checkpointSha256=sha(checkpoint), didTrain=False))
    for name in ['erb_core_model.py', 'erb_banded_crn.py', 'erb_recipe_losses.py',
                 'erb_expanded_training.py', 'click_peak_loss.py', Path(__file__).name]:
        shutil.copyfile(Path(__file__).parent / name, root / name)
    torch.set_num_threads(2)
    torch.manual_seed(2026102451)
    torch.backends.cuda.matmul.allow_tf32 = False
    torch.backends.cudnn.allow_tf32 = False
    model = ErbCoreCRN().cuda().eval()
    model.load_state_dict(torch.load(checkpoint, map_location='cpu', weights_only=False)['state'])
    folder = root / 'spectra'
    folder.mkdir()
    rows, parity, state_effect = [], [], []
    with torch.no_grad():
        for i, scene in enumerate(corpus['cases']):
            r = corpus['registry'][scene['registry']['input']]
            t = corpus['registry'][scene['registry']['target']]
            assert sha(Path(r['fine'])) == r['hashes']['fine']
            raw = np.fromfile(r['fine'], dtype='float32').reshape(2200, 257, 2)
            clean = np.fromfile(t['fine'], dtype='float32').reshape(2200, 257, 2)
            indices = np.flatnonzero(np.any(raw != 0, axis=(1, 2)))
            first = int(indices[0]) if len(indices) else 0
            last = int(indices[-1]) + 1 if len(indices) else 0
            count = min(2200, max(40, 2 * int(np.ceil((last + 20) / 2))))
            x = torch.as_tensor(raw[None, first:count], device='cuda')
            candidate = np.zeros_like(raw)
            candidate[first:count] = model(x)[0][0].cpu().numpy()
            original = next(v for v in prediction['rows'] if v['id'] == scene['id'])
            warm = np.fromfile(original['files']['candidate']['path'], dtype='float32').reshape(raw.shape)
            state_effect.append(dict(id=scene['id'], exactZeroPrefixFrames=first,
                relativeOutputDifferenceDb=db(float(np.sum((candidate - warm).astype('float64') ** 2)) /
                    max(float(np.sum(clean.astype('float64') ** 2)), 1e-20))))
            files = {}
            # The mask oracle is unchanged from the completed run.
            for name, value in [('candidate', candidate)]:
                path = folder / (scene['id'] + '-' + name + '.f32')
                value.tofile(path)
                files[name] = dict(path=str(path), sha256=sha(path))
            files['oracle'] = original['files']['oracle']
            rows.append(dict(id=scene['id'], files=files, firstActiveFineFrame=first))
            if i < 4 or scene['id'] in ['train-control-07', 'fresh-keyboard-control-02']:
                wave, rate = sf.read(scene['input'], dtype='float32')
                assert rate == 48000
                tensor = torch.as_tensor(wave[None], device='cuda')
                window = torch.hann_window(480, device='cuda')
                generated = torch.view_as_real(torch.stft(F.pad(tensor, (304, 48000)),
                    512, 240, 480, window, center=False, return_complex=True).transpose(1, 2))[0].cpu().numpy()
                difference = generated - raw
                parity.append(dict(id=scene['id'], maxAbsoluteSpectrumDifference=float(abs(difference).max()),
                    relativeSpectrumRms=float(np.sqrt(np.sum(difference.astype('float64') ** 2) /
                        max(np.sum(raw.astype('float64') ** 2), 1e-30)))))
            if (i + 1) % 30 == 0:
                print(json.dumps(dict(stage='cold-counterfactual', cases=i + 1)), flush=True)
        sources = json.loads((study / 'training-sources.json').read_text())
        batch = Sampler(sources, 2026102451, 4).batch()
        raw_pcm, target_pcm = batch[:2]
        grid = spectrum(torch.as_tensor(raw_pcm, device='cuda'), torch.hann_window(480, device='cuda'))
        prefix_sweep = []
        for seconds in [0., .1, 1., 3., 6.]:
            n = round(seconds * 200)
            zero = grid.new_zeros(grid.shape[0], n, 257, 2)
            enhanced = model(torch.cat([zero, grid], 1))[0][:, n:]
            pcm = fine_synthesize(enhanced)[:, 304:304 + raw_pcm.shape[-1]].cpu().numpy()
            prefix_sweep.append(dict(prefixSeconds=seconds,
                tracks=[dict(index=j, kind='mixture' if j < 4 else 'clean' if j == 4 else 'noise-only',
                    **pcm_metrics(pcm[j], target_pcm[j], raw_pcm[j])) for j in range(6)]))
    model = model.cpu()
    torch.set_num_threads(1)
    streaming = []
    with torch.no_grad():
        for ident in ['train-control-07', 'fresh-keyboard-control-02']:
            scene = next(s for s in corpus['cases'] if s['id'] == ident)
            raw = np.fromfile(corpus['registry'][scene['registry']['input']]['fine'], dtype='float32').reshape(2200, 257, 2)
            x = torch.as_tensor(raw[None])
            whole = model(x)[0]
            state = None
            output = []
            for i in range(len(raw)):
                y, state = model(x[:, i:i + 1], state)
                output.append(y)
            sequential = torch.cat(output, 1)
            difference = (sequential - whole).numpy()
            original = next(v for v in prediction['rows'] if v['id'] == ident)
            gpu = np.fromfile(original['files']['candidate']['path'], dtype='float32').reshape(raw.shape)
            cpu = whole[0].numpy()
            norm = max(float(np.sum(cpu.astype('float64') ** 2)), 1e-30)
            streaming.append(dict(id=ident, wholeVsStreamMaxAbsolute=float(abs(difference).max()),
                wholeVsStreamRelativeRms=float(np.sqrt(np.sum(difference.astype('float64') ** 2) / norm)),
                cpuVsGpuRelativeRms=float(np.sqrt(np.sum((gpu - cpu).astype('float64') ** 2) / norm))))
    save_json(root / 'prediction-run.json', dict(complete=len(rows) == len(corpus['cases']), rows=rows,
        checkpointSha256=sha(checkpoint), diagnostic='exact-zero-prefix-state-reset-counterfactual'))
    result = dict(fftParity=parity, prefixSweep=prefix_sweep, streaming=streaming,
        stateEffects=state_effect, checkpointSha256=sha(checkpoint),
        protocolSha256=sha(root / 'diagnostic-plan-before-running.json'), didTrain=False,
        boundary=protocol['boundary'])
    save_json(root / 'diagnostic-results.json', result)
    print(json.dumps(dict(fftParity=parity, prefixSweep=prefix_sweep, streaming=streaming), indent=2), flush=True)


if __name__ == '__main__':
    main()
