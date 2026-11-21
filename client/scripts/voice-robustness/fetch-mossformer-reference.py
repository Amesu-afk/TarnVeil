"""Fetch pinned public code/weights for local evaluation;no user audio is sent."""
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
from pathlib import Path
import tarfile
import time
import urllib.request

ROOT=Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10/voice-pretrained-mossformer-reference-20261025')
CODE='6b3774dc79c46ae8bed2a4fa5f706f0ac8c75c61'
MODEL='eff8c97925c8bec812af707814b3e5d777fd4503'
WEIGHT_SHA='03692b9f773bbd6bb43b9c5a41f96b1e28affd66e13796b7bec66ad3d8b227c6'
assert not ROOT.exists(),'Do not overwrite research artifacts'
ROOT.mkdir();(ROOT/'downloads').mkdir();(ROOT/'vendor').mkdir()


def fetch(name,url,size=None,digest=None):
    final=ROOT/'downloads'/name;temporary=final.with_suffix(final.suffix+'.partial')
    request=urllib.request.Request(url,headers={'User-Agent':'TarnVeil-local-audio-research'})
    h=hashlib.sha256();count=0;last=0;started=time.time()
    with urllib.request.urlopen(request,timeout=90)as response,temporary.open('wb')as stream:
        resolved=response.url
        while block:=response.read(1024**2):
            stream.write(block);h.update(block);count+=len(block)
            if count-last>=50*1024**2:
                print(json.dumps(dict(file=name,downloadedMiB=count/1024**2)),flush=True);last=count
    assert size is None or count==size,(name,count,size)
    assert digest is None or h.hexdigest()==digest,(name,h.hexdigest())
    temporary.replace(final)
    return dict(path=str(final),url=url,resolvedHost=urllib.request.urlparse(resolved).hostname,
        bytes=count,sha256=h.hexdigest(),seconds=time.time()-started)


with ThreadPoolExecutor(max_workers=2)as pool:
    code=pool.submit(fetch,'clearervoice-source.tar.gz',f'https://api.github.com/repos/modelscope/ClearerVoice-Studio/tarball/{CODE}')
    weights=pool.submit(fetch,'mossformer2-se-48k.pt',f'https://huggingface.co/alibabasglab/MossFormer2_SE_48K/resolve/{MODEL}/last_best_checkpoint.pt?download=true',221552019,WEIGHT_SHA)
    code_result,weight_result=code.result(),weights.result()
with tarfile.open(code_result['path'],'r:gz')as archive:
    selected=[]
    for m in archive:
        parts=Path(m.name).parts
        if len(parts)>1 and(parts[1]=='clearvoice'or parts[1]in ['LICENSE','README.md']):selected.append(m)
    archive.extractall(ROOT/'vendor',members=selected,filter='data')
top=[p for p in(ROOT/'vendor').iterdir()if p.is_dir()]
assert len(top)==1 and(top[0]/'LICENSE').is_file()
metadata=dict(codeCommit=CODE,modelCommit=MODEL,modelId='alibabasglab/MossFormer2_SE_48K',
    weights=weight_result,code=code_result,repository=str(top[0]),
    codeLicense='Apache-2.0',modelCardLicense='apache-2.0',
    privateAudioUploaded=False,modelInferencePerformed=False,trainingPerformed=False)
(ROOT/'download-provenance.json').write_text(json.dumps(metadata,indent=2),encoding='utf-8')
print(json.dumps(dict(downloaded=True,repository=str(top[0]),weightSha256=weight_result['sha256'])),flush=True)
