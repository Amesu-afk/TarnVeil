"""Prepare a reviewable16s protocol without launching a browser or microphone."""
import hashlib,json
from pathlib import Path
base=Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10')
root=base/'voice-mic-overlap-check-20261022';root.mkdir()
plan=json.loads((base/'voice-click-invariant-browser-20261022/plan.json').read_text())
plan['cases']=[];plan['browserEntry']='mic-fused-capture-browser.mjs';plan['captureConsentRequired']=True;plan['frames']=768000;plan['scope']='Prepared only. One separately consented16s Razer capture with raw/model/gated/gain/unknown on same clock. Private local evaluation, never training. No far-end playback or AEC efficacy claim.'
plan['captureDirectory']='D:/RuDiscord_test/output/voice-mic-overlap-check-20261022'
(root/'plan.json').write_text(json.dumps(plan,indent=2))
html='''<!doctype html><meta charset="utf-8"><title>Проверка тихой речи и мыши</title><style>body{font:22px system-ui;background:#101827;color:#eef2ff;max-width:960px;margin:32px auto;padding:20px}button{font:700 28px system-ui;padding:20px;background:#a9c8ff;border:0;border-radius:8px;cursor:pointer}button:disabled{opacity:.5}#signal{font-size:34px;min-height:100px;color:#b9d1ff}pre{white-space:pre-wrap;font:17px system-ui}</style><h1>Тихая речь и клики: 16 секунд</h1><p>Нажми кнопку сам, когда будешь готов. Микрофон включится после подготовки и отсчёта 3–2–1.</p><p><b>0–2 с:</b> тишина<br><b>2–6 с:</b> тихая фраза без кликов<br><b>6–10 с:</b> только клики мыши<br><b>10–14 с:</b> та же тихая фраза с кликами<br><b>14–16 с:</b> тишина</p><p>Фраза: <b>«Тихо. Пять. Шесть. Начало и конец слов слышны».</b></p><p>Запись остаётся на этом ПК для проверки. В обучение она не попадёт.</p><button id="start">Начать 16-секундную запись</button><p id="signal">Микрофон выключен</p><pre id="status">Запуск только по твоей кнопке.</pre><script type="module" src="/mic-fused-capture-browser.mjs"></script>'''
(root/'index.html').write_text(html,encoding='utf-8')
(root/'capture-protocol.json').write_text(json.dumps(dict(status='PREPARED_AWAITING_NEW_EXPLICIT_CAPTURE_CONSENT',durationSeconds=16,saveDirectory=plan['captureDirectory'],microphone='exact Razer USB Sound Card mono',browserAEC=True,browserNS=False,browserAGC=False,manualStart=True,phrase='Тихо. Пять. Шесть. Начало и конец слов слышны',channels=['raw','model','gated','gain','unknown'],use='Private local evaluation only, no training',rejectedOverlapExperimentsExcluded=True),ensure_ascii=False,indent=2),encoding='utf-8')
print(root)
