import argparse,hashlib,json,time
from pathlib import Path
import numpy as np
import torch
from erb_core_model import ErbCoreCRN
from erb_banded_crn import oracle_mask,complex_mask
p=argparse.ArgumentParser();p.add_argument('output',type=Path);a=p.parse_args();root=a.output
load=lambda p:json.loads(p.read_text(encoding='utf-8'));sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest();training=load(root/'training-result.json');corpus=load(root/'corpus.json')
assert sha(root/'erb-core-8000.pt')==training['checkpointSha256']and not(root/'prediction-run.json').exists()
torch.set_num_threads(2);torch.backends.cuda.matmul.allow_tf32=False;torch.backends.cudnn.allow_tf32=False
model=ErbCoreCRN().cuda().eval();model.load_state_dict(torch.load(root/'erb-core-8000.pt',map_location='cpu',weights_only=True)['state']);out=root/'spectra';out.mkdir();rows=[]
with torch.no_grad():
    for scene in corpus['cases']:
        r=corpus['registry'][scene['registry']['input']];s=corpus['registry'][scene['registry']['target']]
        assert sha(Path(r['fine']))==r['hashes']['fine']and sha(Path(s['fine']))==s['hashes']['fine']
        raw=np.fromfile(r['fine'],dtype='float32').reshape(2200,257,2);clean=np.fromfile(s['fine'],dtype='float32').reshape(2200,257,2);indices=np.flatnonzero(np.any(raw!=0,axis=(1,2)));last=int(indices[-1])+1 if len(indices)else 0;count=min(2200,max(40,2*int(np.ceil((last+20)/2))))
        x=torch.tensor(raw[None,:count],device='cuda');truth=torch.tensor(clean[None,:count],device='cuda');started=time.perf_counter();values=model(x)[0][0].cpu().numpy();elapsed=(time.perf_counter()-started)*1000
        candidate=np.zeros_like(raw);candidate[:count]=values;ideal=complex_mask(x,oracle_mask(x,truth))[0].cpu().numpy()
        if scene['kind']in ['control','silence']:ideal=raw[:count].copy()
        oracle=np.zeros_like(raw);oracle[:count]=ideal;files={}
        for name,y in [('candidate',candidate),('oracle',oracle)]:
            assert np.isfinite(y).all();path=out/(scene['id']+'-'+name+'.f32');path.write_bytes(y.astype('float32').tobytes());files[name]=dict(path=str(path),sha256=sha(path))
        rows.append(dict(id=scene['id'],inferredFineFrames=count,inputFineSha256=r['hashes']['fine'],nativeWholeSequenceMs=elapsed,files=files))
model=model.cpu();torch.set_num_threads(1);torch.manual_seed(2026102414);x=torch.randn(1,160,257,2)*.02;state=None;times=[]
with torch.no_grad():
    for i in range(160):
        start=time.perf_counter();_,state=model(x[:,i:i+1],state)
        if i>=30:times.append((time.perf_counter()-start)*1000)
result=dict(complete=len(rows)==len(corpus['cases']),rows=rows,checkpointSha256=training['checkpointSha256'],corpusSha256=sha(root/'corpus.json'),sourceSha256=sha(Path(__file__)),modelSourceSha256=sha(Path(__file__).parent/'erb_core_model.py'),
    nativeCpuStepMs=dict(threads=1,p50=float(np.median(times)),p95=float(np.percentile(times,95)),maximum=float(np.max(times)),frameBudgetMs=5),boundary='Native PyTorch only; no STFT/guard/codec/Worker/WASM/device deadline claim.')
(root/'prediction-run.json').write_text(json.dumps(result,indent=2),encoding='utf-8');print(json.dumps(dict(cases=len(rows),nativeCpuStepMs=result['nativeCpuStepMs']),indent=2))
