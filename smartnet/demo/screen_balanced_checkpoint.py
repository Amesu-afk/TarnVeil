"""GPU checkpoint screening on cached production spectra, not a runtime gate."""
import argparse
import json
from pathlib import Path
import sys
import time
import subprocess
import numpy as np
import torch

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--project-root', required=True)
parser.add_argument('--checkpoint', required=True)
parser.add_argument('--cache', required=True)
parser.add_argument('--output', required=True)
parser.add_argument('--conditioned', action='store_true')
parser.add_argument('--pause-merge', type=float)
parser.add_argument('--levels', default='0,15,30')
parser.add_argument('--compact-waves', action='store_true', help='Synthesize and discard generated spectra one scene at a time')
parser.add_argument('--refiner-activation-floor', type=float, help='Research-only post-training correction dead zone')
args = parser.parse_args()
attenuations = [float(v) for v in args.levels.split(',')]
if not attenuations or any(not np.isfinite(v) or not 0 <= v <= 60 for v in attenuations) or len(set(attenuations)) != len(attenuations):
    parser.error('--levels must be unique finite attenuations between 0 and 60')
sys.path.insert(0, str(Path(args.project_root).resolve()))
from smartnet.model import SmartNetConfig, TarnVeilSmartNet
from quiet_input_model import apply_feature_config, create_conditioned_model
torch.set_num_threads(2)
torch.backends.cuda.matmul.allow_tf32 = False
torch.backends.cudnn.allow_tf32 = False
checkpoint = torch.load(args.checkpoint, map_location='cpu', weights_only=True)
config = SmartNetConfig(**checkpoint['model_config'])
model = (create_conditioned_model(config, checkpoint) if args.conditioned else TarnVeilSmartNet(config)).cuda().eval()
if args.conditioned:
    apply_feature_config(model, checkpoint)
model.load_state_dict(checkpoint['model'])
if args.refiner_activation_floor is not None:
    if not hasattr(model, 'activation_floor') or not np.isfinite(args.refiner_activation_floor) or not 0 <= args.refiner_activation_floor <= .5:
        parser.error('Activity floor requires a refiner and a finite value in 0..0.5')
    model.activation_floor = args.refiner_activation_floor
cache, out = Path(args.cache).resolve(), Path(args.output).resolve()
out.mkdir(parents=True, exist_ok=True)
manifest = json.loads((cache / 'frames.json').read_text('utf8'))
started = time.monotonic()
with torch.inference_mode():
    for scene in manifest['cases']:
        scene_cache = Path(scene.get('cacheDir', cache))
        long = np.fromfile(scene_cache / f"{scene['id']}-long.f32", dtype='float32').reshape(1, scene['frames'], 513, 2)
        fine = np.fromfile(scene_cache / f"{scene['id']}-fine.f32", dtype='float32').reshape(1, scene['frames'], 2, 257, 2)
        for attenuation in attenuations:
            attenuation = int(attenuation) if attenuation.is_integer() else attenuation
            level = 10 ** (-attenuation / 20)
            h, p = model.initial_state(1, 'cuda')
            enhanced = []
            chunk = scene['frames'] if getattr(model, 'future_frames', 0) else 96
            for at in range(0, scene['frames'], chunk):
                x = torch.from_numpy(long[:, at:at + chunk] * level).cuda()
                f = torch.from_numpy(fine[:, at:at + chunk] * level).cuda()
                y, h, p, _ = model(x, h, p, fine_spectrum=f, pause_merge=args.pause_merge)
                if not torch.isfinite(y).all():
                    raise RuntimeError('Nonfinite checkpoint output')
                enhanced.append(y.cpu().numpy())
            np.concatenate(enhanced, axis=1).astype('float32').tofile(out / f"{scene['id']}-{attenuation}.f32")
        if args.compact_waves:
            case_path = out / '.synthesis-case.json'
            case_path.write_text(json.dumps({'cases': [scene]}), encoding='utf8')
            subprocess.run(['node', str(Path(__file__).resolve().parents[2] / 'client/scripts/smartnet-frame-cache.mjs'),
                            '--mode', 'synthesize', '--cases', str(case_path), '--spectra', str(out), '--out', str(out),
                            '--levels', args.levels, '--remove-spectra', 'true'], check=True, capture_output=True,
                            text=True, creationflags=subprocess.CREATE_NO_WINDOW if sys.platform == 'win32' else 0)
            case_path.unlink()
        print(json.dumps({'scene': scene['id'], 'seconds': time.monotonic() - started}), flush=True)
(out / 'screening.json').write_text(json.dumps({'checkpoint': str(Path(args.checkpoint).resolve()),
    'boundary': 'GPU chunked screening; chosen graph still requires streaming WASM validation',
    'offlineFutureFineFrames': getattr(model, 'future_frames', 0),
    'seconds': time.monotonic() - started, 'pauseMerge': args.pause_merge,
    'cases': len(manifest['cases']) * len(attenuations), 'attenuations': attenuations,
    'compactWaves': args.compact_waves,
    'refinerActivationFloor': getattr(model, 'activation_floor', 0.)}, indent=2), encoding='utf8')
