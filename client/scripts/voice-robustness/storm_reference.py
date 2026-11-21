"""Inference-only adapter for pinned sp-uhh/storm; upstream math stays intact.

No Lightning trainer, data loader, telemetry, user-audio upload or weight fitting.
The author's native PyTorch FIR implementation also runs on CUDA, avoiding a
local C++/CUDA extension build. Checkpoint loading remains weights_only=True.
"""
import ast
from math import ceil
from pathlib import Path
import sys
import time
import types

import numpy as np
import torch
from torch.nn import functional as F


COMMIT = '257e9636a7251ca40aa200753d5c0fe918e31879'


def functions(path, names, namespace):
    tree = ast.parse(Path(path).read_text(encoding='utf-8-sig'))
    nodes = [n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name in names]
    assert {n.name for n in nodes} == set(names), (str(path), names)
    exec(compile(ast.Module(body=nodes, type_ignores=[]), str(path), 'exec'), namespace)


def selected_class(path, name, methods, base, namespace):
    tree = ast.parse(Path(path).read_text(encoding='utf-8-sig'))
    source = next(n for n in tree.body if isinstance(n, ast.ClassDef) and n.name == name)
    nodes = [n for n in source.body if isinstance(n, ast.FunctionDef) and n.name in methods]
    assert {n.name for n in nodes} == set(methods), (name, methods)
    source.body = nodes
    source.bases = [ast.Name(id='_InferenceBase', ctx=ast.Load())]
    namespace['_InferenceBase'] = base
    exec(compile(ast.fix_missing_locations(ast.Module(body=[source], type_ignores=[])),
                 str(path), 'exec'), namespace)
    return namespace[name]


def runtime(repo):
    """Select only published inference functions; never import training modules."""
    repo = Path(repo)
    assert 'sgmse' not in sys.modules, 'Run each adapter in a dedicated process'
    sys.path.insert(0, str(repo))
    other = types.ModuleType('sgmse.util.other')
    functions(repo/'sgmse/util/other.py', ['pad_spec'], dict_target := other.__dict__)
    dict_target['torch'] = torch
    sys.modules[other.__name__] = other

    # Avoid backbones/__init__.py importing unused ConvTasNet/GaGNet dependencies.
    backbones = types.ModuleType('sgmse.backbones')
    backbones.__path__ = [str(repo/'sgmse/backbones')]
    sys.modules[backbones.__name__] = backbones
    op = types.ModuleType('sgmse.backbones.ncsnpp_utils.op')
    ns = dict(torch=torch, F=F)
    functions(repo/'sgmse/backbones/ncsnpp_utils/op/upfirdn2d.py',
              ['upfirdn2d_native'], ns)
    native = ns['upfirdn2d_native']

    def upfirdn2d(x, kernel, up=1, down=1, pad=(0, 0)):
        return native(x, kernel, up, up, down, down, pad[0], pad[1], pad[0], pad[1])

    op.upfirdn2d = upfirdn2d
    op.upfirdn2d_native = native
    sys.modules[op.__name__] = op
    from sgmse.backbones.ncsnpp import NCSNpp  # noqa: F401
    from sgmse.backbones.shared import BackboneRegistry
    from sgmse.sdes import SDERegistry
    from sgmse import sampling
    from torch_ema import ExponentialMovingAverage

    data_ns = dict(torch=torch, __name__='tarnveil_storm_data_inference')
    functions(repo/'sgmse/data_module.py', ['get_window'], data_ns)
    data = selected_class(repo/'sgmse/data_module.py', 'SpecsDataModule',
        ['__init__', 'spec_fwd', 'spec_back', 'stft_kwargs', 'istft_kwargs',
         '_get_window', 'stft', 'istft'], object, data_ns)

    class InferenceModule(torch.nn.Module):
        def save_hyperparameters(self, *args, **kwargs):
            # Only Lightning's training metadata hook; no inference computation.
            pass

    model_ns = dict(torch=torch, np=np, time=time, ceil=ceil, sampling=sampling,
        BackboneRegistry=BackboneRegistry, SDERegistry=SDERegistry,
        ExponentialMovingAverage=ExponentialMovingAverage, pad_spec=other.pad_spec,
        __name__='tarnveil_storm_model_inference')
    model = selected_class(repo/'sgmse/model.py', 'StochasticRegenerationModel',
        ['__init__', 'configure_losses', 'on_load_checkpoint', 'train', 'eval', 'to',
         'forward_score', 'forward_denoiser', 'get_pc_sampler', 'to_audio',
         '_forward_transform', '_backward_transform', '_stft', '_istft', 'enhance'],
        InferenceModule, model_ns)
    return model, data, op


def load_model(repo, checkpoint, device='cuda'):
    model_cls, data_cls, op = runtime(repo)
    safe = [(data_cls, 'sgmse.data_module.SpecsDataModule')]
    with torch.serialization.safe_globals(safe):
        checkpoint_data = torch.load(checkpoint, map_location='cpu', weights_only=True)
    params = dict(checkpoint_data['hyper_parameters'])
    params.update(data_module_cls=data_cls, base_dir='', batch_size=1, num_workers=0,
                  gpus=0, nolog=True)
    model = model_cls(**params)
    model.load_state_dict(checkpoint_data['state_dict'], strict=True)
    model.on_load_checkpoint(checkpoint_data)
    assert not model._error_loading_ema
    shadows = checkpoint_data['ema']['shadow_params']
    assert len(shadows) == len(list(model.parameters()))
    model.eval(no_ema=False)
    assert all(torch.equal(p, s) for p, s in zip(model.parameters(), shadows))
    count = sum(p.numel() for p in model.parameters())
    model.requires_grad_(False).to(device)
    metadata = dict(parameters=count, strictLoad=True, emaExact=True,
        checkpointHyperparameters={k:v for k,v in checkpoint_data['hyper_parameters'].items()
                                  if isinstance(v, (str, int, float, bool, type(None), list, tuple))},
        unsafeGlobalsReviewed=torch.serialization.get_unsafe_globals_in_checkpoint(checkpoint),
        weightLoad='weights_only=True;only reviewed SpecsDataModule global allowed',
        firBackend='Unchanged author upfirdn2d_native on CUDA;no compiled extension',
        modelSampleRate=16000)
    return model, metadata, op


def resample(x, up, down):
    from scipy.signal import resample_poly
    return np.asarray(resample_poly(np.asarray(x, dtype='float32'), up, down,
                                   window=('kaiser', 5.0)), dtype='float32')


def bandlimit(x):
    return resample(resample(x, 1, 3), 3, 1)[:len(x)]


def enhance(model, audio48, seed, options):
    x = np.asarray(audio48, dtype='float32')
    assert x.ndim == 1 and len(x) > 1000 and np.isfinite(x).all()
    # Author enhance divides by peak; digital zero has an explicit wrapper bypass.
    # This is not a claim that the neural model naturally outputs exact silence.
    if not np.count_nonzero(x):
        return np.zeros_like(x)
    low = resample(x, 1, 3)
    torch.manual_seed(seed)
    torch.cuda.manual_seed_all(seed)
    with torch.inference_mode():
        out = model.enhance(torch.from_numpy(low[None]), **options).numpy()
    assert out.shape == low.shape and np.isfinite(out).all()
    full = resample(out, 3, 1)[:len(x)]
    assert full.shape == x.shape and np.isfinite(full).all()
    return full
