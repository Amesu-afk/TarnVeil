"""Link fresh raw reference replay to prior full-chain evidence, without recapture."""
import hashlib,json
from pathlib import Path
import numpy as np
import soundfile as sf
repo=Path('D:/RuDiscord_test');base=Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10');root=base/'voice-echo-recheck-20261023'
load=lambda p:json.loads(p.read_text(encoding='utf-8'));sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
manifest=load(root/'cases.json');run=load(root/'results.json');rows=[]
def read(p):
    x,sr=sf.read(p,dtype='float32');assert sr==48000;return x
for scene in manifest['cases']:
    speaker=scene.get('referenceSpeaker')
    if speaker not in ['p261','p262','p263']:continue
    archive=repo/'output/voice-residual-reference-20261021/fresh-results'/speaker
    old=load(archive/'run.json');record=next(r for r in old['rows']if r['sceneId']==scene['id'])
    assert old['modelSha256']==sha(repo/'client/smartnet-assets/smartnet-v54-psa.onnx')
    for name in ['smartnetDsp.ts','smartnetQuietProtection.ts','gtcrnDsp.ts']:
        assert old['sources'][name]==sha(repo/'client/src/lib/audio'/name)
    assert old['sources']['residual-speech-protection.ts']==sha(repo/'client/scripts/voice-robustness/residual-speech-protection.ts')
    assert record['inputSha256']==scene['sourceHashes']['input']and record['referenceSha256']==scene['sourceHashes']['reference']
    raw_name=scene['id']+'--fast-selectedDelay.wav';full_name=scene['id']+'--selectedDelay.wav'
    assert sha(archive/raw_name)==record['files'][raw_name]and sha(archive/full_name)==record['files'][full_name]
    fresh=read(root/'raw-reference-output'/(scene['id']+'.wav'));old_pcm=read(archive/raw_name)
    assert np.array_equal(fresh.view('uint32'),old_pcm.view('uint32'))
    rows.append(dict(id=scene['id'],freshRawMatchesArchivedRawExactly=True,archivedFullChainFile=str(archive/full_name),archivedFullChainSha256=record['files'][full_name]))
assert len(rows)==21
prior=load(repo/'output/voice-residual-reference-20261021/summary.json')
silent=[w['errorGainDb']for r in run['rows']for w in r['windows']if w['targetExactlyZero']and w['inputErrorRmsDbfs']>-120]
result=dict(rows=rows,rawParityCases=len(rows),materialEchoOrNoiseOnlyWindows=len(silent),rawStageMedianErrorReductionDb=float(np.median(silent)),
    archivedFullChainSummary=prior,scope='Fresh27 raw replay;21 outputs equal archived raw sample for sample, with same full-chain model/DSP/guards. Historical full-chain regression/listening evidence remains relevant but is not a fresh browser/capture test. Filter remains research-only; requested browser AEC is not measured effectiveness.')
(root/'archive-parity.json').write_text(json.dumps(result,indent=2));print(json.dumps(dict(rawParityCases=21,rawStageMedianErrorReductionDb=result['rawStageMedianErrorReductionDb'],newPhysicalCapture=False)))
