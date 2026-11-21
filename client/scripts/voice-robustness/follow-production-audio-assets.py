"""Resolve current public audio chunks without logging in or changing the site."""
import datetime,hashlib,json,re,urllib.request
from pathlib import Path
from urllib.parse import urljoin,urlparse
root=Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10/voice-production-ab-20261023')
out=root/'production-assets';identity=json.loads((root/'production-identity.json').read_text());rows=[]
entry=next(r for r in identity['assets']if '/assets/index-'in r['url'])
text=Path(entry['file']).read_text(encoding='utf-8')
names=sorted(set(re.findall(r'["\x27\x60]([^"\x27\x60]+\.js)["\x27\x60]',text)))
queue=[urljoin(entry['url'],n)for n in names if any(k in n for k in ['AppData-','Voice-','ExpandableAvatar-'])];seen=set()
while queue:
    url=queue.pop(0)
    if url in seen:continue
    assert urlparse(url).netloc=='tarnveil.ru'and urlparse(url).path.startswith('/assets/')
    seen.add(url);request=urllib.request.Request(url,headers={'Cache-Control':'no-cache','User-Agent':'TarnVeil-read-only-audio-comparison/1.0'})
    with urllib.request.urlopen(request,timeout=40)as response:body=response.read();headers=dict(response.headers);status=response.status
    path=out/Path(urlparse(url).path).name;path.write_bytes(body);s=body.decode('utf-8')
    signatures={k:s.count(k)for k in ['smartnet-v54-psa','protect12-bounded-v1','silero','SmartNet','speechProbability','quietProtection']}
    row=dict(url=url,file=str(path),sha256=hashlib.sha256(body).hexdigest(),bytes=len(body),headers=headers,status=status,signatures=signatures);rows.append(row)
    deps=sorted(set(re.findall(r'["\x27\x60]([^"\x27\x60]+\.js)["\x27\x60]',s)))
    row['audioDependencyUrls']=[urljoin(url,d)for d in deps if any(k.lower()in d.lower()for k in ['smartnet','audio','ort.wasm','gtcrn'])]
    queue.extend(row['audioDependencyUrls'])
    print(json.dumps({k:row[k]for k in ['url','file','bytes','sha256','signatures','audioDependencyUrls']}),flush=True)
(root/'production-audio-code.json').write_text(json.dumps(dict(fetchedAtUtc=datetime.datetime.now(datetime.timezone.utc).isoformat(),assets=rows),indent=2))
