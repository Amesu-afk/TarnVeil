"""Read-only public asset identity for a matched production/candidate comparison."""
import datetime,hashlib,json,re,urllib.request
from pathlib import Path
from urllib.parse import urljoin

base=Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10')
root=base/'voice-production-ab-20261023';root.mkdir();out=root/'production-assets';out.mkdir()
rows=[]
def fetch(url,name):
    request=urllib.request.Request(url,headers={'User-Agent':'TarnVeil-read-only-audio-comparison/1.0','Cache-Control':'no-cache','Pragma':'no-cache'})
    with urllib.request.urlopen(request,timeout=40)as response:
        body=response.read();headers=dict(response.headers);status=response.status;final=response.url
    destination=out/name;destination.write_bytes(body)
    row=dict(url=url,finalUrl=final,status=status,bytes=len(body),sha256=hashlib.sha256(body).hexdigest(),file=str(destination),headers=headers)
    rows.append(row);print(json.dumps({k:row[k]for k in ['url','status','bytes','sha256','file']}),flush=True)
    return body
html=fetch('https://tarnveil.ru/','index.html').decode('utf-8')
entries=re.findall(r'<script[^>]*\bsrc=["\']([^"\']+)["\']',html)
for index,entry in enumerate(entries):
    if not entry.endswith('.js'):continue
    text=fetch(urljoin('https://tarnveil.ru/',entry),'entry-'+str(index)+'.js').decode('utf-8')
    chunks=sorted(set(re.findall(r'["\']([^"\']*smartnet[^"\']*\.js)["\']',text,re.I)))
    for i,chunk in enumerate(chunks):fetch(urljoin(urljoin('https://tarnveil.ru/',entry),chunk),'smartnet-chunk-'+str(index)+'-'+str(i)+'.js')
fetch('https://tarnveil.ru/smartnet/smartnet-v54-psa.onnx','smartnet-v54-psa.onnx')
(root/'production-identity.json').write_text(json.dumps(dict(fetchedAtUtc=datetime.datetime.now(datetime.timezone.utc).isoformat(),
    indexScripts=entries,assets=rows,scope='Public HTTP GET only, no login, call, microphone or deployment. Asset hashes and code signatures establish served version; actual end-user cached tab/device state is separate.'),indent=2))
print('PRODUCTION ASSETS SAVED',flush=True)
