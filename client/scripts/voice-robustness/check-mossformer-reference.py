"""Check the selected upstream DSP/feature path before any real evaluation."""
import argparse
import json
from pathlib import Path
import sys
from types import SimpleNamespace

import numpy as np
import torch

from erb_expanded_training import save_json,sha
from mossformer_reference import author_decoder,decode_padded


class IdentityMask(torch.nn.Module):
    def forward(self,x):return [torch.ones(x.shape[0],x.shape[1],961,device=x.device)]


p=argparse.ArgumentParser();p.add_argument('root',type=Path);a=p.parse_args();root=a.root
meta=json.loads((root/'download-provenance.json').read_text(encoding='utf-8'));repo=Path(meta['repository'])
sys.path.insert(0,str(root/'optional-runtime'));sys.path.insert(0,str(repo/'clearvoice/clearvoice'))
torch.set_num_threads(2);torch.manual_seed(2026102510)
torch.backends.cuda.matmul.allow_tf32=False;torch.backends.cudnn.allow_tf32=False
decoder,ta=author_decoder(root,repo)
args=SimpleNamespace(sampling_rate=48000,decode_window=4,one_time_decode_length=0,
    win_type='hamming',win_len=1920,win_inc=384,fft_len=1920,num_mels=60)
constant=ta.functional.compute_deltas(torch.ones(60,30));assert torch.count_nonzero(constant)==0
ramp=torch.arange(30.).repeat(60,1);delta=ta.functional.compute_deltas(ramp)
torch.testing.assert_close(delta[:,2:-2],torch.ones_like(delta[:,2:-2]),rtol=0,atol=1e-6)
rng=np.random.default_rng(2026102510)
rows=[]
for length in [12347,48000*7,48000*9+113]:
    x=(rng.standard_normal(length)*.01).astype('float32');x[0]=.1;x[-1]=-.1
    y=decode_padded(IdentityMask(),decoder,args,x,torch.device('cpu'))
    maximum=float(np.max(np.abs(y-x)));relative=float(np.linalg.norm((y-x).astype('float64'))/np.linalg.norm(x.astype('float64')))
    assert maximum<=2e-6 and relative<=1e-5,(length,maximum,relative)
    rows.append(dict(samples=length,maxPcmDifference=maximum,relativeRmsDifference=relative))
from models.mossformer2_se.mossformer2_se_wrapper import TestNet
model=TestNet();state=torch.load(root/'downloads/mossformer2-se-48k.pt',map_location='cpu',weights_only=True)
model.load_state_dict(state,strict=True);model.eval().requires_grad_(False)
assert all(torch.equal(v,model.state_dict()[k])for k,v in state.items())
model.cuda();torch.cuda.reset_peak_memory_stats()
zero=decode_padded(model,decoder,args,np.zeros(12347,dtype='float32'),torch.device('cuda'))
assert np.count_nonzero(zero)==0
assert not any(p.requires_grad for p in model.parameters())
result=dict(passed=True,identityRoundtrips=rows,zeroModelOutputExact=True,
    parameters=sum(p.numel()for p in model.parameters()),peakAllocatedBytes=torch.cuda.max_memory_allocated(),
    weightsStrictlyLoaded=True,weightsSha256=sha(root/'downloads/mossformer2-se-48k.pt'),
    featureBinaryExtensionLoaded=False,trainingPerformed=False,sourceSha256=sha(Path(__file__)),
    boundary='Author4s segmented decode with4s zero flush and source-clock crop. '
        'Official pure-Torch Kaldi/delta sources were selected without loading an incompatible Torchaudio binary. '
        'No manual gain fitting,per-file peak normalization or target-fitted alignment. Not a live-call certification.')
save_json(root/'preflight.json',result)
print(json.dumps(result),flush=True)
