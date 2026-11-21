"""Freeze research sources before previously unused voices/browser captures."""
import hashlib,json
from datetime import datetime,timezone
from pathlib import Path
root=Path(__file__).resolve().parents[3]
scripts=Path(__file__).resolve().parent
out=root/'output/voice-robustness-20261018'
destination=out/'iteration5-selection.json'
if destination.exists():raise RuntimeError('Selection already frozen')
names=['paired-return-echo.ts','stable-return-echo.ts','return-presence.ts','spectral-return-presence.ts','sender-return-echo.ts','linear-return-echo.ts','reference-evidence.ts','paired-aec-worklet.mjs','serve-paired-aec.mjs','sender-aec-browser.mjs','checkpoint.mjs','run-linear-echo.mjs','replay-sender.mjs','score.py','score-sender-aec.py','prepare.py']
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
data={'frozenAtUtc':datetime.now(timezone.utc).isoformat(),'mode':'linear-reference-paired-v5','sources':{name:sha(scripts/name) for name in names},'dspSha256':sha(root/'client/src/lib/audio/gtcrnDsp.ts'),'freshSpeakers':['p249','p250','p251'],'freshConditions':['no-echo','direct-80ms','room-240ms','echo-disappears','double-talk-start','dense-room','gain-change','changing-delay'],'browserCases':[['p249','p250',.03,'direct'],['p250','p251',.03,'room'],['p251','p249',1,'disappears'],['p249','p250',.03,'no-echo']],'checks':{'regressionThresholdDb':-.2,'directDoubleTalkErrorImprovementDb':15,'roomDoubleTalkErrorImprovementDb':10,'quietProjectedGainMinDb':-1,'noEcho':'bit-exact synchronous sender/input output after fixed480sample buffering','disappearsPostVoiceWindowSeconds':[10.5,13.5],'disappearsPostVoiceErrorImprovementDb':20},'knownReplayLimitation':'Late room p247/p248 has 3.696dB more total error than accepted-v2 at 17.5-19.5s (2.91e-5 RMS, still39.35dB better than raw). Not hidden by projected gain.','boundary':'Research prototype only. Freeze precedes preparation and evaluation of these three new local test voices. No guarantee of non-exposure in historical SmartNet training. No physical microphone or production acceptance.'}
destination.write_text(json.dumps(data,indent=2),encoding='utf-8')
print(destination)
