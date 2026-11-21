"""Matched source/time/gain listening examples; never normalize A/B separately."""
import hashlib,json
from pathlib import Path
import numpy as np
import soundfile as sf
root=Path(__file__).resolve().parents[3];out=root/'output/voice-robustness-20261018';folder=out/'listening/iteration6';folder.mkdir(parents=True,exist_ok=True)
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
selection=json.loads((out/'iteration6-selection.json').read_text())
plans=[('transition-development','iteration6-replay-v1','sender-paired-20261019-disappears',9.5,13.5,2),('transition-new-voice','iteration6-phase-replay','sender-fast-phase2-20261019-disappears',9.5,13.5,2),('quiet-new-voice','iteration6-phase-replay','sender-fast-phase2-20261019-direct',6.5,10.5,40)]
metadata={'selectionSha256':sha(out/'iteration6-selection.json'),'generatorSha256':sha(Path(__file__)),'format':'48kHz mono PCM16 WAV','normalization':'One fixed gain for every A/B/target in a set, no per-file normalization or processing. Same10ms edge fades only.','labels':{'A':'Previous paired-v5','B':'Faster release v6','target':'Clean synchronous desired voice'},'boundary':'Public corpus voices. Both algorithms are causal offline replays of the SAME actually recorded local-browser sender input/reference after first Opus decode; synthetic echo path. Not physical microphones or a blind listening acceptance.','sets':[]}
for label,replay_name,capture,start,end,gain in plans:
    replay=out/replay_name;result=json.loads((replay/'results.json').read_text());assert result['sources']['fast-return-echo.ts']==selection['sources']['fast-return-echo.ts'] and result['sources']['fast-spectral-return-presence.ts']==selection['sources']['fast-spectral-return-presence.ts']
    pair=next(c for c in result['comparisons'] if c['id']==capture);source_paths={'A':replay/(capture+'--previous.wav'),'B':replay/(capture+'--fast.wav'),'target':root/pair['folder']/'friend-target.wav'}
    for version,tag in [('previous','A'),('fast','B')]:assert sha(source_paths[tag])==pair[version]['sha256']
    assert sha(source_paths['target'])==pair['fast']['targetSha256']
    row={'label':label,'capture':capture,'startSeconds':start,'endSeconds':end,'commonGain':gain,'sourceSha256':{k:sha(p) for k,p in source_paths.items()},'outputs':{}}
    for tag,path in source_paths.items():
        x,sr=sf.read(path,dtype='float64');assert sr==48000 and len(x)>=int(end*48000)
        x=x[int(start*48000):int(end*48000)].copy()*gain
        fade=np.linspace(0,1,480);x[:480]*=fade;x[-480:]*=fade[::-1]
        assert np.isfinite(x).all() and np.max(np.abs(x))<.98,('Potential clipping',label,tag)
        destination=folder/(label+'-'+tag+'.wav');sf.write(destination,x,48000,subtype='PCM_16');decoded,_=sf.read(destination,dtype='float64')
        row['outputs'][tag]={'path':str(destination.relative_to(root)),'sha256':sha(destination),'seconds':len(x)/48000,'peakBeforeQuantization':float(np.max(np.abs(x))),'quantizationRms':float(np.sqrt(np.mean((decoded-x)**2)))}
    metadata['sets'].append(row)
(folder/'examples.json').write_text(json.dumps(metadata,indent=2),encoding='utf-8')
text=['# РЎСЂР°РІРЅРµРЅРёРµ СЃРєРѕСЂРѕСЃС‚Рё СЂРµР°РєС†РёРё','','A вЂ” РїСЂРµРґС‹РґСѓС‰РёР№ С„РёР»СЊС‚СЂ; B вЂ” СѓСЃРєРѕСЂРµРЅРЅС‹Р№; target вЂ” С‡РёСЃС‚С‹Р№ РіРѕР»РѕСЃ. Р’РЅСѓС‚СЂРё РєР°Р¶РґРѕРіРѕ РЅР°Р±РѕСЂР° РѕРґРёРЅ Рё С‚РѕС‚ Р¶Рµ СѓС‡Р°СЃС‚РѕРє Рё РѕР±С‰РµРµ СѓСЃРёР»РµРЅРёРµ. Р­С‚Рѕ С†РёС„СЂРѕРІС‹Рµ СЃС†РµРЅС‹ СЃ РїСѓР±Р»РёС‡РЅС‹РјРё РіРѕР»РѕСЃР°РјРё, РЅРµ Р·Р°РїРёСЃРё РїРѕР»СЊР·РѕРІР°С‚РµР»СЊСЃРєРѕРіРѕ РјРёРєСЂРѕС„РѕРЅР°.','']
for row in metadata['sets']:
    text += [row['label']+f' ({row["startSeconds"]}вЂ“{row["endSeconds"]} СЃ, СѓСЃРёР»РµРЅРёРµ Г—{row["commonGain"]}):','']
    for tag,data in row['outputs'].items():text += [tag, f'![{tag}]({root/data["path"]})','']
(folder/'examples.md').write_text('\n'.join(text),encoding='utf-8');print(json.dumps(metadata,indent=2))
