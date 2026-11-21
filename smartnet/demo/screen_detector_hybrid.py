"""Offline prototype: localized interpolation between frozen V5 and production."""
import argparse
import json
import math
from pathlib import Path
import subprocess
import sys
import time
import numpy as np
import torch
import torch.nn.functional as F

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--project-root', required=True)
parser.add_argument('--detector', required=True)
parser.add_argument('--production', required=True)
parser.add_argument('--cache', required=True)
parser.add_argument('--output', required=True)
parser.add_argument('--gate-floor', type=float, required=True)
parser.add_argument('--gate-ceiling', type=float, required=True)
args = parser.parse_args()
if not (math.isfinite(args.gate_floor) and math.isfinite(args.gate_ceiling) and 0 <= args.gate_floor < args.gate_ceiling <= 1):
    parser.error('Gate range must lie in 0..1')
sys.path.insert(0, args.project_root)
from smartnet.model import SmartNetConfig, TarnVeilSmartNet
from quiet_input_model import create_conditioned_model, apply_feature_config

torch.set_num_threads(2)
torch.backends.cuda.matmul.allow_tf32 = False
torch.backends.cudnn.allow_tf32 = False
source = torch.load(args.detector, map_location='cpu', weights_only=True)
model = apply_feature_config(create_conditioned_model(SmartNetConfig(**source['model_config']), source), source).cuda().eval()
model.load_state_dict(source['model'])
if not model.localized_gate or any(torch.count_nonzero(source['model'][k][1]) != 0 for k in ['refiner.4.weight', 'refiner.4.bias']):
    raise ValueError('Expected an independent pretraining result with exactly zero audio correction')
old = torch.load(args.production, map_location='cpu', weights_only=True)
production = TarnVeilSmartNet(SmartNetConfig(**old['model_config'])).cuda().eval()
production.load_state_dict(old['model'])
cache, out = Path(args.cache), Path(args.output)
out.mkdir(parents=True, exist_ok=True)
manifest = json.loads((cache/'frames.json').read_text('utf8'))
started = time.monotonic()
checks = {'gateZeroExactlyV5': True, 'gateOneProductionWindowMaxError': 0., 'convexWindowBound': True,
          'coldStartupExactlyRaw': True}
with torch.inference_mode():
    for scene in manifest['cases']:
        scene_cache = Path(scene.get('cacheDir', cache))
        long = np.fromfile(scene_cache/f"{scene['id']}-long.f32", 'float32').reshape(1, scene['frames'], 513, 2)
        fine = np.fromfile(scene_cache/f"{scene['id']}-fine.f32", 'float32').reshape(1, scene['frames'], 2, 257, 2)
        for attenuation in [0, 15, 30]:
            level = 10**(-attenuation/20)
            h, p = model.initial_state(1, 'cuda')
            ho, po = production.initial_state(1, 'cuda')
            enhanced = []
            for at in range(0, scene['frames'], 96):
                x, f = torch.from_numpy(long[:, at:at+96]*level).cuda(), torch.from_numpy(fine[:, at:at+96]*level).cuda()
                y, h, p, _ = model(x, h, p, fine_spectrum=f)
                yo, ho, po, _ = production(x, ho, po, fine_spectrum=f)
                before = F.linear(y.flatten(-2), model.ifft_basis)
                stronger = F.linear(yo.flatten(-2), model.ifft_basis)
                gate = ((torch.sigmoid(model.local_click_logits)-args.gate_floor)/(args.gate_ceiling-args.gate_floor)).clamp(0, 1)
                gate = gate.square()*(3-2*gate)  # Smooth transition; scores are not calibrated probabilities.
                delta = F.linear(gate*(stronger-before), model.fft_basis).reshape_as(y)
                mixed = y+delta
                if at == 0:
                    # V5 initializes both recurrent models normally, but sends
                    # the original first hop to the unfilled overlap buffer.
                    mixed[:, :2] = f[:, 0].reshape(1, 2, 257, 2)
                    zero = y+F.linear(torch.zeros_like(gate)*(stronger-before), model.fft_basis).reshape_as(y)
                    if not torch.equal(zero, y):
                        raise RuntimeError('Zero gate differs from V5')
                    if not torch.equal(mixed[:, :2], f[:, 0].reshape(1, 2, 257, 2)):
                        raise RuntimeError('Cold startup changed')
                    one = y+F.linear(stronger-before, model.fft_basis).reshape_as(y)
                    # DC/Nyquist imaginary predictions are discarded by real
                    # synthesis. Check the actual window, not those unused bins.
                    reconstructed = F.linear(one.flatten(-2), model.ifft_basis)
                    checks['gateOneProductionWindowMaxError'] = max(checks['gateOneProductionWindowMaxError'], float((reconstructed-stronger).abs().max()))
                    assert checks['gateOneProductionWindowMaxError'] < 2e-4
                wave = before+gate*(stronger-before)
                if (wave.abs() > torch.maximum(before.abs(), stronger.abs())+1e-6).any():
                    raise RuntimeError('Non-convex window interpolation')
                if not torch.isfinite(mixed).all():
                    raise RuntimeError('Nonfinite hybrid output')
                enhanced.append(mixed.cpu().numpy())
            np.concatenate(enhanced, 1).astype('float32').tofile(out/f"{scene['id']}-{attenuation}.f32")
        path = out/'.synthesis-case.json'
        path.write_text(json.dumps({'cases': [scene]}), encoding='utf8')
        subprocess.run(['node', str(Path(__file__).resolve().parents[2]/'client/scripts/smartnet-frame-cache.mjs'),
                        '--mode', 'synthesize', '--cases', str(path), '--spectra', str(out), '--out', str(out),
                        '--remove-spectra', 'true'], check=True, capture_output=True, text=True,
                       creationflags=subprocess.CREATE_NO_WINDOW if sys.platform == 'win32' else 0)
        path.unlink()
        print(json.dumps({'scene': scene['id'], 'seconds': time.monotonic()-started}), flush=True)
result = {'seconds': time.monotonic()-started, 'gateFloor': args.gate_floor, 'gateCeiling': args.gate_ceiling,
          'checks': checks, 'extraLookaheadSamples': 0, 'modelPassesPerBlock': 2,
          'startupPolicy': 'Original first 10 ms, same as V5; both model states initialized normally',
          'productionCandidate': False, 'boundary': 'Offline native prototype; no exported runtime graph or browser/call timing validation'}
(out/'screening.json').write_text(json.dumps(result, indent=2), encoding='utf8')
