"""Fixed final native spectral inference plus explicit input/oracle diagnostics."""
import argparse,hashlib,json,time
from pathlib import Path
import numpy as np
import torch
from erb_banded_crn import ErbBandedCRN,oracle_mask,complex_mask

p=argparse.ArgumentParser();p.add_argument('output',type=Path);a=p.parse_args();root=a.output
load=lambda p:json.loads(p.read_text(encoding='utf-8'));sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
training=load(root/'training-result.json');assert sha(root/'erb-crn-1200.pt')==training['checkpointSha256']and not(root/'prediction-run.json').exists()
corpus=load(root/'corpus.json');torch.set_num_threads(2);torch.backends.cuda.matmul.allow_tf32=False;torch.backends.cudnn.allow_tf32=False
checkpoint=torch.load(root/'erb-crn-1200.pt',map_location='cpu',weights_only=True);model=ErbBandedCRN().cuda().eval();model.load_state_dict(checkpoint['state'])
rows=[];folder=root/'spectra';folder.mkdir()
with torch.no_grad():
    for s in corpus['cases']:
        reg=corpus['registry'][s['registry']['input']];targetreg=corpus['registry'][s['registry']['target']]
        assert sha(Path(reg['fine']))==reg['hashes']['fine']and sha(Path(targetreg['fine']))==targetreg['hashes']['fine']
        raw=np.fromfile(reg['fine'],dtype='float32').reshape(2200,257,2);truth=np.fromfile(targetreg['fine'],dtype='float32').reshape(2200,257,2)
        active=np.flatnonzero(np.any(raw!=0,axis=(1,2)));last=int(active[-1])+1 if len(active) else 0
        count=min(2200,max(40,2*int(np.ceil((last+20)/2))))
        x=torch.tensor(raw[None,:count],device='cuda');reference=torch.tensor(truth[None,:count],device='cuda');started=time.perf_counter();y=model(x)[0][0].cpu().numpy();elapsed=(time.perf_counter()-started)*1000
        full=np.zeros_like(raw);full[:count]=y
        ideal=complex_mask(x,oracle_mask(x,reference))[0].cpu().numpy()
        if s['kind']in ['control','silence']:ideal=raw[:count].copy()
        oracle=np.zeros_like(raw);oracle[:count]=ideal
        assert not np.any(raw[count:])and np.isfinite(full).all()and np.isfinite(oracle).all()
        files={}
        for name,values in [('candidate',full),('oracle',oracle)]:
            path=folder/(s['id']+'-'+name+'.f32');path.write_bytes(values.astype('float32').tobytes());files[name]=dict(path=str(path),sha256=sha(path))
        rows.append(dict(id=s['id'],inputFineSha256=reg['hashes']['fine'],inferredFineFrames=count,nativeWholeSequenceMs=elapsed,files=files))
model=model.cpu();torch.set_num_threads(1);times=[];state=None;rng=torch.Generator().manual_seed(2026102409);probe=torch.randn(1,160,257,2,generator=rng)*.02
with torch.no_grad():
    for at in range(160):
        start=time.perf_counter();_,state=model(probe[:,at:at+1],state);elapsed=(time.perf_counter()-start)*1000
        if at>=30:times.append(elapsed)
times=np.asarray(times)
result=dict(complete=len(rows)==72,checkpointSha256=training['checkpointSha256'],modelSourceSha256=sha(Path(__file__).parent/'erb_banded_crn.py'),sourceSha256=sha(Path(__file__)),rows=rows,
    nativeCpuStepMs=dict(threads=1,count=len(times),p50=float(np.median(times)),p95=float(np.percentile(times,95)),maximum=float(times.max()),frameBudgetMs=5),
    boundary='Native PyTorch spectral model only. CPU timings include Python/model state handling but exclude STFT,guard,codec,Worker/WASM,scheduling. Parameter count alone does not establish a lower complete-call cost.')
(root/'prediction-run.json').write_text(json.dumps(result,indent=2),encoding='utf-8');print(json.dumps(dict(complete=True,cases=72,nativeCpuStepMs=result['nativeCpuStepMs']),indent=2))
