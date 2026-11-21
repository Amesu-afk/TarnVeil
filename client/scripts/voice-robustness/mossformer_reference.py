"""Pinned ClearerVoice network and selected author decoder/official TA source functions."""
import ast
import importlib.machinery
import importlib.util
from pathlib import Path
import sys
import types

import numpy as np
import torch


def extract_functions(path,names,namespace):
    tree=ast.parse(Path(path).read_text(encoding='utf-8'))
    nodes=[n for n in tree.body if isinstance(n,ast.FunctionDef)and n.name in names]
    assert {n.name for n in nodes}==set(names),(path,names)
    exec(compile(ast.Module(body=nodes,type_ignores=[]),str(path),'exec'),namespace)
    return namespace


def feature_runtime(root):
    # Do not load a Torchaudio binary built for a different installed Torch.
    ta=types.ModuleType('torchaudio');ta.__spec__=importlib.machinery.ModuleSpec('torchaudio',loader=None)
    functional=types.ModuleType('torchaudio.functional')
    functional.__spec__=importlib.machinery.ModuleSpec('torchaudio.functional',loader=None)
    ns=extract_functions(root/'feature-source/functional.py',['compute_deltas'],
        dict(torch=torch,Tensor=torch.Tensor,__name__='tarnveil_official_ta_functional_source'))
    functional.compute_deltas=ns['compute_deltas'];ta.functional=functional
    assert 'torchaudio'not in sys.modules,'Use a dedicated feature process'
    sys.modules['torchaudio']=ta;sys.modules['torchaudio.functional']=functional
    spec=importlib.util.spec_from_file_location('tarnveil_official_kaldi_source',root/'feature-source/kaldi.py')
    kaldi=importlib.util.module_from_spec(spec);spec.loader.exec_module(kaldi)
    ta.compliance=types.SimpleNamespace(kaldi=kaldi)
    return ta


def author_decoder(root,repo):
    ta=feature_runtime(root)
    ns=dict(torch=torch,np=np,torchaudio=ta,MAX_WAV_VALUE=32768.,__name__='tarnveil_selected_clearvoice_decoder')
    extract_functions(repo/'clearvoice/clearvoice/utils/misc.py',['stft','istft','compute_fbank'],ns)
    extract_functions(repo/'clearvoice/clearvoice/utils/decode.py',['decode_one_audio_mossformer2_se_48k'],ns)
    return ns['decode_one_audio_mossformer2_se_48k'],ta


def decode_padded(model,decoder,args,audio,device):
    audio=np.asarray(audio,dtype='float32');assert audio.ndim==1 and len(audio)>0 and np.isfinite(audio).all()
    length=len(audio)
    # The author's segmented decoder discards0.5s at the last window and may
    # leave a zero tail. Explicitly flush one full4s window,then crop by clock.
    padded=np.pad(audio,(0,args.sampling_rate*args.decode_window))
    with torch.no_grad():output=decoder(model,device,padded[None],args)
    assert len(output)>=length
    output=np.asarray(output[:length],dtype='float32')
    assert output.shape==audio.shape and np.isfinite(output).all()
    return output
