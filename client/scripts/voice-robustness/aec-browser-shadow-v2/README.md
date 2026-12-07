# AEC browser shadow v2 — 30.11.2026

Research only. Production `client/src`, model weights and all v1 artifacts are read-only and preserved. v2 uses a new harness directory and `output/aec-browser-shadow-v2-20261130/`.

## Что исправлено относительно v1

- Capture map строится по `AudioWorklet.currentFrame` и `AudioContext.getOutputTimestamp`; wall-clock sample accumulation не используется.
- Decoded reference lag измеряется cross-correlation sent/decoded reference на общей AudioContext frame grid. Reference-only delay line корректирует лаг и подаёт один и тот же corrected reference в AEC и synthetic echo path.
- Parity arm сохраняет production `pauseSuppression:true` и auxiliary SmartNet speech head, но явно отключает только optional Silero worker в обеих ветках. Отдельная сцена characterizes неизменённый production VAD path.
- Candidate берётся из `shared-selected-delay-return-v2.ts` в AudioWorklet. Browser записывает raw mic, AEC output, corrected reference и per-block candidate evidence. `aec-shadow-current-smartnet-v2.ts` затем детерминированно рендерит dry/AEC SmartNet v2 A/B из этого 3-channel sidechain с выравниванием 304 samples. Realtime production SmartNet остаётся отдельным runtime/soak characterization; target не читается.
- lifecycle — 100 явных remote add/track-replace/remove + mic restart + model reset + dispose циклов с независимым scorer по сохранённым clean-probe samples.

## Frozen identity

- SmartNet: `smartnet-v54-clicks-v1`.
- Profile: `protect12-bounded-v1`, `pauseSuppression:true`.
- Candidate: `shared-selected-delay-return-v2.ts`; SmartNet policy: `aec-shadow-current-smartnet-v2.ts`.
- Fixed AEC bridge: 480 samples / 10 ms.
- Candidate budget: SmartNet playout 2352 + bridge 480 = 2832 samples / 59 ms.
- Gates: `gates.json`, заморожены до inference.

## Команды

Из `D:\RuDiscord_test\client`:

```powershell
node scripts/voice-robustness/aec-browser-shadow-v2/prepare-shadow.mjs
$env:SHADOW_CHROME='C:\Program Files\Google\Chrome\Application\chrome.exe'
node scripts/voice-robustness/aec-browser-shadow-v2/run-shadow.mjs
node scripts/voice-robustness/aec-browser-shadow-v2/score-shadow.mjs
node scripts/voice-robustness/aec-browser-shadow-v2/hash-evidence.mjs
```

Полный прогон включает quality controls, 600-second soak, отдельную production-VAD characterization и 100 lifecycle cycles. Пороги после просмотра результатов не ослабляются.

## Артефакты

- `output/aec-browser-shadow-v2-20261130/frozen-inputs.json`
- `output/aec-browser-shadow-v2-20261130/fixture-manifest.json`
- `output/aec-browser-shadow-v2-20261130/full/`
- `output/aec-browser-shadow-v2-20261130/lifecycle/`
- `output/aec-browser-shadow-v2-20261130/policy-run.json`
- `output/aec-browser-shadow-v2-20261130/policy-lifecycle.json`
- `output/aec-browser-shadow-v2-20261130/policy-audio/`
- `output/aec-browser-shadow-v2-20261130/score.json`
- `output/aec-browser-shadow-v2-20261130/report.md`
- `output/aec-browser-shadow-v2-20261130/evidence-sha256.txt`

Browser-only pass не является production rollout. Physical/listening gates остаются вне этого harness.
