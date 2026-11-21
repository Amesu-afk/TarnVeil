"""Check streaming/chunked and native/ONNX state contracts for a local candidate."""
import argparse
import json
from pathlib import Path
import sys
import numpy as np
import onnxruntime as ort
import torch

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--project-root', required=True)
parser.add_argument('--checkpoint', required=True)
parser.add_argument('--onnx', required=True)
parser.add_argument('--cache', required=True)
parser.add_argument('--output', required=True)
args = parser.parse_args()
sys.path.insert(0, str(Path(args.project_root).resolve()))
from smartnet.model import SmartNetConfig
from quiet_input_model import LevelConditionedSmartNet, apply_feature_config, create_conditioned_model
torch.set_num_threads(2)
checkpoint = torch.load(args.checkpoint, map_location='cpu', weights_only=True)
model = create_conditioned_model(SmartNetConfig(**checkpoint['model_config']), checkpoint).eval()
apply_feature_config(model, checkpoint)
model.load_state_dict(checkpoint['model'])
options = ort.SessionOptions()
options.intra_op_num_threads = options.inter_op_num_threads = 1
session = ort.InferenceSession(args.onnx, options, providers=['CPUExecutionProvider'])
cache = Path(args.cache)
scene = json.loads((cache / 'frames.json').read_text('utf8'))['cases'][0]
long = np.fromfile(cache / f"{scene['id']}-long.f32", 'float32').reshape(1, -1, 513, 2)[:, :96]
fine = np.fromfile(cache / f"{scene['id']}-fine.f32", 'float32').reshape(1, -1, 2, 257, 2)[:, :96]
rows = []
for level in [1., 10 ** (-15 / 20), 10 ** (-30 / 20), 0.]:
    h, p = model.initial_state(1)
    state, previous = h.numpy().copy(), p.numpy().copy()
    chunks, streamed, graph = [], [], []
    with torch.inference_mode():
        # Different chunk boundaries must carry the exact same causal envelope.
        hc, pc = model.initial_state(1)
        for at in range(0, 96, 24):
            y, hc, pc, _ = model(torch.from_numpy(long[:, at:at + 24] * level), hc, pc,
                                 fine_spectrum=torch.from_numpy(fine[:, at:at + 24] * level))
            chunks.append(y.numpy())
        for at in range(96):
            x, f = long[:, at:at + 1] * level, fine[:, at:at + 1] * level
            y, h, p, _ = model(torch.from_numpy(x), h, p, fine_spectrum=torch.from_numpy(f))
            result = session.run(None, {'spectrum': x, 'fine_spectrum': f,
                                       'hidden': state, 'previous_log_magnitude': previous})
            filtered, state, previous = result[:3]
            if not all(np.isfinite(a).all() for a in result) or state.shape != h.shape:
                raise RuntimeError('Invalid ONNX output/state')
            if at == 0 and not np.array_equal(filtered, f.reshape(1, 2, 257, 2)):
                raise RuntimeError('Startup passthrough failed')
            if isinstance(model, LevelConditionedSmartNet):
                energy = np.sqrt((x * x).sum(-1).mean(-1))[0, 0]
                held = max(float(energy), float(previous_held) * model.level_decay) if at else float(energy)
                level_index = model.config.hidden_size
                if abs(float(state[0, 0, level_index]) - held) > 1e-5:
                    raise RuntimeError('Causal level state mismatch')
                previous_held = state[0, 0, level_index]
            streamed.append(y.numpy())
            graph.append(filtered)
    chunk_error = float(np.max(abs(np.concatenate(chunks, 1) - np.concatenate(streamed, 1))))
    graph_error = float(np.max(abs(np.concatenate(graph, 1) - np.concatenate(streamed, 1))))
    if chunk_error > 2e-4 or graph_error > 2e-4:
        raise RuntimeError(f'Streaming/export divergence: {chunk_error}, {graph_error}')
    rows.append({'level': level, 'frames': 96, 'chunkMaxAbsError': chunk_error,
                 'onnxMaxAbsError': graph_error, 'hiddenShape': list(state.shape), 'finite': True})
Path(args.output).write_text(json.dumps({'rows': rows, 'passed': True,
    'boundary': 'State and numerical export checks; not listening or browser timing'}, indent=2), encoding='utf8')
print(json.dumps({'passed': True, 'rows': rows}))
