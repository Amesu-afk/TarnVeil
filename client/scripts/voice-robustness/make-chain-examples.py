"""Actual SmartNet browser output; fixed recorded clock compensation only."""
import json,hashlib
from pathlib import Path
import numpy as np
import soundfile as sf
root=Path(__file__).resolve().parents[3];out=root/'output/voice-chain-20261019';folder=out/'listening';folder.mkdir(exist_ok=True)
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
plans=[('disappears',8.5,12.5,2),('direct',6.5,10.5,12),('room',6.5,10.5,12),('no-echo',6.5,10.5,40)]
metadata={'selectionSha256':sha(out/'selection.json'),'generatorSha256':sha(Path(__file__)),'labels':{'A':'Current production SmartNet alone on the synthetic microphone','B':'Frozen fast echo filter before the same SmartNet','target':'Clean desired voice, no denoising'},'normalization':'Same segment and common fixed gain within each triple, identical10ms edge fades and PCM16 quantization. No per-file normalization or target-fitted alignment.','boundary':'Actual pre-encoder browser outputs. Decoded local RTP render and synthetic microphone. Main mixture does not go through native capture AEC. Not a physical call or listening acceptance.','sets':[]}
for profile,start,end,gain in plans:
    capture=root/'output/playwright'/('voice-chain-20261019-'+profile);results=json.loads((capture/'chain-results.json').read_text());meta=json.loads((capture/'chain-metadata.json').read_text());assert all(not meta[k]['failures']for k in ['baseline','chain'])
    row={'profile':profile,'startSeconds':start,'endSeconds':end,'gain':gain,'resultsSha256':sha(capture/'chain-results.json'),'outputs':{}}
    for tag,name,delay in [('A','smartnet-baseline',results['declaredAlignmentSamples']['baseline']),('B','smartnet-chain',results['declaredAlignmentSamples']['chain']),('target','desired-target',0)]:
        source=capture/(name+'.wav');x,sr=sf.read(source,dtype='float64');assert sr==48000
        x=x[int(start*48000)+delay:int(end*48000)+delay].copy()*gain;assert len(x)==int((end-start)*48000)
        fade=np.linspace(0,1,480);x[:480]*=fade;x[-480:]*=fade[::-1];assert np.isfinite(x).all()and max(abs(x))<.98,('Clipping',profile,tag)
        destination=folder/(profile+'-'+tag+'.wav');sf.write(destination,x,48000,subtype='PCM_16');row['outputs'][tag]={'path':str(destination.relative_to(root)),'sourcePath':str(source.relative_to(root)),'sourceSha256':sha(source),'sha256':sha(destination),'declaredAdvanceSamples':delay,'peak':float(max(abs(x))),'seconds':len(x)/48000}
    metadata['sets'].append(row)
(folder/'examples.json').write_text(json.dumps(metadata,indent=2),encoding='utf-8')
lines=['# Каскад со штатным SmartNet','','A — штатный SmartNet; B — новый эхофильтр перед тем же SmartNet; target — чистый голос. В каждой тройке одинаковое усиление, участок и краевые затухания. Браузерные задержки компенсированы только по записанным часам Worklet. Это публичные голоса с цифровым эхом; не физический микрофон и не проверка акустического native AEC.','']
for row in metadata['sets']:
    lines+=[f'{row["profile"]}, {row["startSeconds"]}–{row["endSeconds"]} с, общее усиление ×{row["gain"]}:','']
    for tag,data in row['outputs'].items():lines +=[tag,f'![{tag}]({root/data["path"]})','']
(folder/'examples.md').write_text('\n'.join(lines),encoding='utf-8');print(json.dumps(metadata,indent=2))
