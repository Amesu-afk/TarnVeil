"""Test locally decoded transmitted audio as reference, not remote mic audio."""
import argparse,hashlib,io,json,struct
from pathlib import Path
import numpy as np
import soundfile as sf
p=argparse.ArgumentParser();p.add_argument('--source',required=True);p.add_argument('--output',required=True);a=p.parse_args();source=Path(a.source).resolve();out=Path(a.output).resolve()/'echo';out.mkdir(parents=True,exist_ok=True)
if (out/'cases.json').exists():raise RuntimeError('Use a fresh output directory')
manifest=json.loads((source/'cases.json').read_text('utf-8'));rows=[];cache={};metadata=[]
for scene in manifest['cases']:
    raw_path=(source/scene['reference']).resolve();key=hashlib.sha256(raw_path.read_bytes()).hexdigest()
    if key not in cache:
        raw,sr=sf.read(raw_path,dtype='float32');assert sr==48000
        encoded=io.BytesIO();sf.write(encoded,raw,sr,format='OGG',subtype='OPUS');size=encoded.tell();encoded.seek(0);decoded,rate=sf.read(encoded,dtype='float32');assert rate==sr and len(decoded)==len(raw)
        body=np.asarray(decoded,dtype='<f4').tobytes();header=struct.pack('<4sI4s4sIHHIIHH4sI',b'RIFF',36+len(body),b'WAVE',b'fmt ',16,3,1,sr,sr*4,4,32,b'data',len(body))
        path=out/('transmitted-'+key[:16]+'.wav');path.write_bytes(header+body);cache[key]=path
        metadata.append({'sourceSha256':key,'decodedSha256':hashlib.sha256(path.read_bytes()).hexdigest(),'effectiveOggBitrate':size*8/(len(raw)/sr)})
    changed={**scene,'id':'wire-'+scene['id'],'reference':cache[key].name,'input':str((source/scene['input']).resolve()),'target':str((source/scene['target']).resolve()),'echo':str((source/scene['echo']).resolve())}
    rows.append(changed)
result={'cases':rows,'rate':48000,'sourceCorpusSha256':hashlib.sha256((source/'cases.json').read_bytes()).hexdigest(),'references':metadata,'boundary':'Same frozen coded incoming audio and target as the source corpus. Reference is decoded locally transmitted audio, not remote microphone output. Assumes access to outgoing Opus payload/local decoder; this reference is NOT wired into the application. Reproduces the first codec stage used by this synthetic corpus, not a browser/RTP validation.'}
(out/'cases.json').write_text(json.dumps(result,indent=2),encoding='utf-8');print(json.dumps({'wireReferenceCases':len(rows),'referenceVariants':len(cache),'references':metadata},indent=2))
