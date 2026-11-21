"""Freeze A=served production, B=repair1600, C=B+fixed pause protection."""
import hashlib,json,shutil
from pathlib import Path
repo=Path('D:/RuDiscord_test');base=Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10');root=base/'voice-production-ab-20261023'
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest();load=lambda p:json.loads(p.read_text(encoding='utf-8-sig'))
production=root/'production-assets/smartnet-v54-psa.onnx';candidate=repo/'output/voice-quiet-click-repair-v2-20261021/encoder-1600.onnx'
assert sha(production)=='37009b8639e3e1eb65d065b4b93e4053bf59485e8baed4e5afe50b4b8cdff5ce'
assert sha(candidate)=='622fcdf43682d3d6a2562360e76a85888e350d391112750ec8a16a9aaeb71d13'
code=load(root/'production-audio-code.json');matching=[]
for row in code['assets']:
    if any(k in Path(row['file']).name for k in ['ExpandableAvatar-','smartnetWorker-','smartnetWorklet-']):
        local=repo/'client/dist/assets'/Path(row['file']).name
        assert sha(local)==row['sha256'];matching.append(dict(file=local.name,servedSha256=row['sha256'],localBuildByteExact=True))
assert len(matching)==3
rows=[];groups=[]
for group,corpus in [('development38',repo/'output/voice-quiet-click-repair-20261021/development/click'),('exposedReserve30',base/'voice-click-fused-reserve-20261022/click')]:
    manifest=load(corpus/'cases.json');br=load(corpus/'quiet-repair1600/run.json')
    assert br.get('complete',True)and br['modelSha256']==sha(candidate)
    assert br['corpusSha256']==sha(corpus/'cases.json')
    assert len(br['rows'])==len(manifest['cases'])and{r['id']for r in br['rows']}=={r['id']for r in manifest['cases']}
    assert br['dspSha256']==sha(repo/'client/src/lib/audio/smartnetDsp.ts')
    assert br['guardSha256']==sha(repo/'client/src/lib/audio/smartnetQuietProtection.ts')
    ar=load(corpus/'smartnet-v54-psa/run.json')if group=='development38'else None
    if ar:
        assert ar['modelSha256']==sha(production)and ar['dspSha256']==br['dspSha256']and ar['guardSha256']==br['guardSha256']and ar['profile']==br['profile']=='protect12-bounded-v1'
        assert ar['corpusSha256']==sha(corpus/'cases.json')and len(ar['rows'])==len(manifest['cases'])
    for scene in manifest['cases']:
        scene=dict(scene)
        for field in ['input','target','noise']:
            if field in scene:scene[field]=str((corpus/scene[field]).resolve())
        ident=scene['id'];record=next(r for r in br['rows']if r['id']==ident)
        before=corpus/'quiet-repair1600'/(ident+'.wav')
        assert sha(Path(scene['input']))==record['inputSha256']and sha(before)==record['sha256']
        scene.update(group=group,candidateCoreFile=str(before.resolve()),candidateCoreRecord=record,sourceCorpus=str(corpus.resolve()))
        if ar:
            record_a=next(r for r in ar['rows']if r['id']==ident);path=corpus/'smartnet-v54-psa'/(ident+'.wav')
            assert sha(path)==record_a['sha256']and record_a['inputSha256']==record['inputSha256']
            scene.update(productionFile=str(path.resolve()),productionRecord=record_a)
        rows.append(scene)
    groups.append(dict(group=group,corpusSha256=sha(corpus/'cases.json'),coreRunSha256=sha(corpus/'quiet-repair1600/run.json'),count=len(manifest['cases']),
                       completionByExactRowSetAndHashes=True,legacyRunLacksCompleteField='complete'not in br))
assert len(rows)==len({r['id']for r in rows})==68
reserve=root/'reserve';reserve.mkdir()
(reserve/'cases.json').write_text(json.dumps(dict(rate=48000,cases=[r for r in rows if r['group']=='exposedReserve30'],boundary='Fixed known public30; current production weights, same local core/guard. Not a fresh holdout, no mic or codec.'),indent=2))
(root/'cases.json').write_text(json.dumps(dict(cases=rows,groups=groups),indent=2))
envelope=base/'voice-click-silero-default05-20261022/gain-envelope.py'
plan=dict(productionModelSha256=sha(production),candidateModelSha256=sha(candidate),pauseEnvelopeSha256=sha(envelope),
    productionServedCodeByteExactWithLocalBuild=matching,groups=groups,scriptSha256=sha(Path(__file__)),
    definitions=dict(A='Current served production v54+protect12-bounded-v1',B='Repair1600, identical original guard/DSP',C='B plus frozen Silero0.5/SmartNet0.1 consecutive2/hold320ms/ramp5ms/outside-18dB'),
    metrics='Per source-event peak error with percentiles and worst cases; pure-pause peak/RMS; clean speech whole and100ms error, absolute levels and target projection. Noise addition counterfactual effect includes speech changes. No single overall percentage.',
    examplePolicy='Use median quiet-pause scene, fixed quiet-speech overlap and worst clean speech case; one shared gain per A/B/C from clean target only, no separate normalization or hidden noise boost.',
    boundary='68 previously exposed constructed public scenes; no new holdout/model/parameter selection, no device count inferred from files. Actual served weights and byte-matching frontend/Worker/Worklet checked. Offline neural/guard stage excludes captureAEC, post-leveler, comfort noise, RTP and browser scheduling; call superiority cannot be claimed.')
(root/'comparison-plan.json').write_text(json.dumps(plan,indent=2));print(json.dumps(dict(scenes=len(rows),groups=groups,verifiedServedAudioAssets=matching),indent=2))
