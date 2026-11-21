"""Fetch a pinned public research model/source allowlist; no package installs."""
import argparse,hashlib,json,urllib.request
from pathlib import Path
p=argparse.ArgumentParser();p.add_argument('--output',required=True);a=p.parse_args();out=Path(a.output).resolve();out.mkdir(parents=True,exist_ok=True)
commit='f53063c9eb2a85f96479867d1dd911dc3bf6319b';weights_commit='29ca38495cba9d6393a92a4dd890f28dd81f758d'
paths=['LICENSE','README.md','pytorch/configs/default.yaml','pytorch/localvqe/__init__.py','pytorch/localvqe/align.py','pytorch/localvqe/blocks.py','pytorch/localvqe/ccm.py','pytorch/localvqe/model.py']
files=[(path,'https://raw.githubusercontent.com/localai-org/LocalVQE/'+commit+'/'+path,None,1_000_000) for path in paths]
files.append(('localvqe-v1.2-1.3M.pt','https://huggingface.co/LocalAI-io/LocalVQE/resolve/'+weights_commit+'/localvqe-v1.2-1.3M.pt','ff6885e7c8d7d29a8ce963303dcd668ae0f2a7bdafae28631292fe6f06f7cd77',11_453_482))
rows=[]
for name,url,expected,limit in files:
    target=out/name
    if target.exists():data=target.read_bytes()
    else:
        with urllib.request.urlopen(url,timeout=45) as response:data=response.read(limit+1)
        if len(data)>limit:raise RuntimeError('Size limit: '+name)
    sha=hashlib.sha256(data).hexdigest()
    if expected and sha!=expected:raise RuntimeError('Published model digest mismatch')
    target.parent.mkdir(parents=True,exist_ok=True)
    if not target.exists():temp=target.with_suffix(target.suffix+'.tmp');temp.write_bytes(data);temp.replace(target)
    rows.append({'path':name,'url':url,'bytes':len(data),'sha256':sha})
    print(name,len(data),sha,flush=True)
manifest={'upstream':'https://github.com/localai-org/LocalVQE','sourceCommit':commit,'weightsCommit':weights_commit,'files':rows,'fetcherSha256':hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),'boundary':'Public allowlist only, no installation scripts. Model hash checked against publisher README. Code must be reviewed before importing. Research only.'}
(out/'research-provenance.json').write_text(json.dumps(manifest,indent=2),encoding='utf-8')
