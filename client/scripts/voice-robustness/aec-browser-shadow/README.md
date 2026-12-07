# AEC browser shadow v1 — resume 30.11.2026

Research only. Production `client/src`, model weights and application defaults не изменялись. Старых артефактов `output/aec-browser-shadow-v1-20261129` не существовало; все попытки resume сохранены в `output/aec-browser-shadow-v1-20261130-resume/`.

## Frozen identity

- SmartNet: `smartnet-v54-clicks-v1`, SHA-256 `622fcdf43682d3d6a2562360e76a85888e350d391112750ec8a16a9aaeb71d13`.
- Profile: `protect12-bounded-v1`; `pauseSuppression: true`.
- Candidate: `shared-selected-delay-return.ts`, SHA-256 `916159208fee12910cb73cf0d35ba63b2adfd4839b5b81c9725242d59a95b9a3`.
- Research FFT: `aecFft.ts`, SHA-256 `cd8abb0b32d4edd891e79462343ced85fa29c2797c29af40ef5dd79432b68338`.
- Gates/freeze: `output/aec-browser-shadow-v1-20261130-resume/gates` embedded in `frozen-inputs.json`; freeze SHA-256 `c0843ac5df0be8089798756b94328a59593b37e23f050c27daaf58f8934831ec`.

## Exact commands

From `D:\RuDiscord_test\client`:

```powershell
node scripts/voice-robustness/aec-browser-shadow/prepare-shadow.mjs
$env:SHADOW_CHROME='C:\Program Files\Google\Chrome\Application\chrome.exe'
node scripts/voice-robustness/aec-browser-shadow/run-shadow.mjs --captures output/aec-browser-shadow-v1-20261130-resume/full
node scripts/voice-robustness/aec-browser-shadow/score-shadow.mjs --captures output/aec-browser-shadow-v1-20261130-resume/full
node scripts/voice-robustness/aec-browser-shadow/reference-lag-audit.mjs
node scripts/voice-robustness/aec-browser-shadow/hash-evidence.mjs
```

Полный прогон: Chrome `158.0.8127.38`, Playwright `1.65.1`, 17/17 сцен, запланировано 818 секунд. 10-минутный soak выполнен, а не помечен unverified.

## Main artifacts

- `output/aec-browser-shadow-v1-20261130-resume/frozen-inputs.json`
- `output/aec-browser-shadow-v1-20261130-resume/fixture-manifest.json`
- `output/aec-browser-shadow-v1-20261130-resume/full/score.json`
- `output/aec-browser-shadow-v1-20261130-resume/full/report.md`
- `output/aec-browser-shadow-v1-20261130-resume/full/playwright-result.json`
- `output/aec-browser-shadow-v1-20261130-resume/full/served-source.json`
- `output/aec-browser-shadow-v1-20261130-resume/full/reference-lag-audit.json`
- `output/aec-browser-shadow-v1-20261130-resume/full/reference-lag-audit.md`
- `output/aec-browser-shadow-v1-20261130-resume/full/*.capture.f32`
- `output/aec-browser-shadow-v1-20261130-resume/full/soak-10m.snapshots.f32`
- `output/aec-browser-shadow-v1-20261130-resume/evidence-sha256.txt`

## Result: NO-GO

| Gate | Result |
|---|---|
| Frozen identity / wiring / reference post-gain | PASS |
| No-echo AEC output, exact 480-sample lag | PASS |
| No-echo SmartNet A/B bit-exact | FAIL |
| Near-speech | PASS |
| Double-talk direct / room | FAIL / PASS |
| Echo-only ERLE | PASS |
| Echo disappearance | PASS |
| Noise-only growth | PASS |
| AEC p95/p99 | FAIL |
| SmartNet p95 relative to dry | PASS |
| Zero underrun/late/bypass/failure | FAIL |
| Fixed 480 samples / 2832-sample candidate budget | PASS |
| 10-minute AudioContext clock | FAIL |
| Decoded reference lag drift | FAIL |
| Reset/dispose stale echo | FAIL (combined SmartNet exact gate) |
| 100 lifecycle cycles | UNVERIFIED |
| Physical/listening | UNVERIFIED |

## Key metrics

- AEC no-echo: lag **480 samples / 10 ms**, **0 bit mismatches** в normal/quiet/silence/dispose-recreate.
- SmartNet A/B no-echo: silence и dispose-recreate exact; normal/quiet имеют **357359 / 372723 bit mismatches** после выравнивания. Optional VAD активен и асинхронен; поэтому combined exact gate не пройден.
- Double-talk full-error improvement: direct **11.536 dB** (<15), room **11.812 dB** (≥10); projected voice gain **−0.153 / −0.149 dB**.
- Echo-only ERLE: direct **133.482 / 132.115 / 131.577 dB**; room **24.585 / 44.140 / 64.691 dB**.
- Disappearance: release lag **0.100 s**, post ERLE **87.459 dB**, max window growth **0 dB**.
- Noise-only colored/fan/clicks/nonlinear: max RMS/peak growth **0.000 dB**.
- AEC 480-sample block: p95 **6 ms**, p99 **10 ms**, max **28 ms**, 84220 blocks.
- Runtime totals: SmartNet underruns **36**, underrun samples **4192**, late **0**, bypass **0**, failures **0**; AEC late blocks **330**, bypass **0**, failures **0**.
- SmartNet internal playout **2352 samples** в обеих ветках; измеренная добавленная задержка контента **480 samples**; candidate budget **2832 samples / 59 ms**.
- 10-minute AudioContext clock drift **−243.2 samples / −29.262 ppm**.
- Decoded reference lag: **3607 → 4087 samples** (+480 / +10 ms), correlations ≈0.985; отдельный audit исключает silent alias.
- Reset: AEC stale echo **0 samples**, post-dispose messages **0**; SmartNet A/B после reset не exact. Выполнено **17** add/remove/dispose циклов и **19** resets вместо required 100.

Решение относится только к browser shadow evidence. Физическая акустика, внешний звонок, listening acceptance и production rollout остаются неавторизованными.
