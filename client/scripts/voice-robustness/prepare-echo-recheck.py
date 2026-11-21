"""Freeze a read-only recheck of the reference echo filter on existing public scenes."""
import hashlib,json,shutil
from pathlib import Path
repo=Path('D:/RuDiscord_test');base=Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10');root=base/'voice-echo-recheck-20261023';root.mkdir()
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest();load=lambda p:json.loads(p.read_text(encoding='utf-8'))
scripts=repo/'client/scripts/voice-robustness';rows=[];origins=[]
for corpus in [repo/'output/voice-residual-reference-20261021/fresh/echo',repo/'output/voice-quiet-20261019/negative']:
    manifest=load(corpus/'cases.json');origins.append(dict(path=str(corpus),sha256=sha(corpus/'cases.json')))
    for scene in manifest['cases']:
        row=dict(scene)
        for name in ['input','reference','target','echo']:
            if name in row:row[name]=str((corpus/row[name]).resolve())
        row['sourceHashes']={name:sha(Path(row[name]))for name in ['input','reference','target']}
        rows.append(row)
assert len(rows)==len({r['id']for r in rows})==27
sources=['shared-selected-delay-return.ts','shared-echo-core.ts','selected-delay-return.ts','reliable-delay-echo.ts','reliable-delay-return.ts','fast-return-echo.ts','stable-return-echo.ts','return-presence.ts','fast-spectral-return-presence.ts','reference-evidence.ts']
plan=dict(scriptSha256=sha(Path(__file__)),origins=origins,sourceSha256={n:sha(scripts/n)for n in sources},
    scope='27 known public scenes:21 previously exposed echo conditions/quiet mixtures and6 negative controls. Raw reference-aware stage only, fixed48k/480sample source clocks, no target fitting. Production relies on browser captureAEC; this research filter is not wired into calls. No new mic, speaker test, codec, live call or personal voice.',
    gates=dict(noEchoRawIdentity=True,speechWholeErrorRegressionMaxDb=.2,noiseOnlyRmsPeakRegressionMaxDb=.2))
(root/'plan.json').write_text(json.dumps(plan,indent=2));(root/'cases.json').write_text(json.dumps(dict(cases=rows),indent=2))
physical=repo/'output/playwright/voice-quiet-20261019-runtime/physical/results.json';saved=load(physical)
sanitized=dict(sourceReportSha256=sha(physical),nativeSettings=saved['nativeSettings'],
    filterStats=saved['filterStats'],routeVerified=saved['route']['outputSinkVerified'],
    boundary='Existing Razer headset take only. No measured return path was learned; absence of detected echo is not AEC effectiveness proof. AEC-off/on channel counts differ2vs1. No fresh capture.')
(root/'saved-physical-evidence.json').write_text(json.dumps(sanitized,indent=2))
shutil.copyfile(Path(__file__),root/Path(__file__).name);print(json.dumps(dict(scenes=len(rows),root=str(root),savedPhysicalAecSettings=saved['nativeSettings']),indent=2))
