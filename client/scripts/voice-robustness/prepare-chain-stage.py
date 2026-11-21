"""Add quiet copies without changing paths or fitting any processing."""
import hashlib,json
from pathlib import Path
import soundfile as sf
root=Path(__file__).resolve().parents[3];out=root/'output/voice-chain-20261019';folder=out/'fresh/echo';p=folder/'cases.json';manifest=json.loads(p.read_text(encoding='utf-8'));selection=json.loads((out/'selection.json').read_text(encoding='utf-8'))
if any('quiet' in c['id'] for c in manifest['cases']):raise RuntimeError('Quiet scenes already added')
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
original=p.read_bytes();(folder/'base-cases.json').write_bytes(original);copies=[]
for c in list(manifest['cases']):
    if c['condition'] not in selection['extraQuietConditions']:continue
    item=dict(c);item['id']=c['id']+'-quiet';item['desiredScale']=selection['quietScale'];item['condition']=c['condition']+'-quiet'
    target,sr=sf.read(folder/c['target'],dtype='float32');echo,_=sf.read(folder/c['echo'],dtype='float32');reference,_=sf.read(folder/c['reference'],dtype='float32');target*=selection['quietScale']
    for key,x in [('target',target),('input',target+echo),('reference',reference),('echo',echo)]:
        item[key]=item['id']+'-'+key+'.wav';sf.write(folder/item[key],x,sr,subtype='FLOAT')
    copies.append(item)
manifest['cases']+=copies;manifest['quietScale']=selection['quietScale'];manifest['baseManifestSha256']=sha(folder/'base-cases.json');manifest['selectionSha256']=sha(out/'selection.json');p.write_text(json.dumps(manifest,indent=2),encoding='utf-8')
configs=out/'browser-cases';configs.mkdir(exist_ok=True)
for reference,desired,scale,profile in selection['browserCases']:
    prefix='output/voice-chain-20261019/fresh/echo/'+reference+'-from-'+desired+'-no-echo'
    (configs/(profile+'.json')).write_text(json.dumps({'reference':prefix+'-reference.wav','desired':prefix+'-target.wav','desiredScale':scale,'echoProfile':profile,'nativeSmokeEnabled':profile=='no-echo'},indent=2),encoding='utf-8')
print(json.dumps({'scenes':len(manifest['cases']),'quietScenes':len(copies)}))
