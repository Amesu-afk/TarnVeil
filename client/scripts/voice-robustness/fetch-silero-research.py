"""Download only pinned public model/code/license; never uploads audio."""
import argparse,hashlib,json,re,urllib.request
from pathlib import Path
p=argparse.ArgumentParser();p.add_argument('--root',required=True);a=p.parse_args();root=Path(a.root).resolve();assert not root.exists();root.mkdir()
def fetch(url,limit):
 request=urllib.request.Request(url,headers={'User-Agent':'TarnVeil-local-audio-research','Accept':'application/vnd.github+json' if 'api.github.com' in url else '*/*'})
 with urllib.request.urlopen(request,timeout=45) as response:data=response.read(limit+1)
 assert len(data)<=limit;return data
tag='v6.2.2';metadata=json.loads(fetch('https://api.github.com/repos/snakers4/silero-vad/commits/'+tag,256000));commit=metadata['sha'];assert re.fullmatch('[0-9a-f]{40}',commit);files=[]
for remote,local,limit in [('src/silero_vad/data/silero_vad.onnx','silero_vad.onnx',10*1024**2),('src/silero_vad/utils_vad.py','official-utils_vad.py',256000),('LICENSE','LICENSE',16000)]:
 url='https://raw.githubusercontent.com/snakers4/silero-vad/'+commit+'/'+remote;data=fetch(url,limit);(root/local).write_bytes(data);files.append({'url':url,'file':local,'bytes':len(data),'sha256':hashlib.sha256(data).hexdigest()})
(root/'source.json').write_text(json.dumps({'repository':'https://github.com/snakers4/silero-vad','tag':tag,'commit':commit,'files':files,'scope':'Public read-only downloads for local research, no audio uploads, telemetry or package installation; not integrated into application.'},indent=2),encoding='utf-8');print(json.dumps({'commit':commit,'files':[{k:r[k] for k in ['file','bytes','sha256']}for r in files]}))
