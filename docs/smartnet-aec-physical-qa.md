# SmartNet AEC physical QA — протокол

Production AEC не подключён. Физический тест выполняется только после прохождения offline и browser shadow gates.

## Подготовка

- Явное согласие владельца на запись и анализ.
- Два device-профиля: например, встроенный микрофон + ноутбук и внешний микрофон + динамики.
- Зафиксировать `rig_id`, микрофон, динамики, комнату, расстояние, ОС/браузер, sample rate, AEC/NS/AGC, громкость far-end и near-end.
- Наушники — отдельный контроль: возврата через динамики быть не должно.
- Один remote microphone track, volume=1, без deafen/feedback duck, без screenAudio.

## Сценарии

1. Только far-end речь, near-end молчит — измеримый возврат.
2. Far-end молчит, near-end говорит — no-echo control.
3. Оба говорят одновременно — double-talk.
4. Far-end резко замолкает, near-end продолжает — disappearance.
5. Тихий near-end при громком far-end.
6. Колорный шум/fan/soft+strong clicks без far-end.
7. Смена remote track, microphone, output device, model reset — reset/dispose.
8. Длительный звонок 10+ минут.

## Запись

- Сохранять raw mic, decoded far-end reference, dry SmartNet output и shadow AEC->SmartNet output на общей временной сетке.
- Не нормализовать ветки раздельно; один общий gain для прослушивания.
- Хеши исходников, скриптов, модели и конфигов фиксируются до inference.
- Нет измеримого возврата в сценарии 1 — тест invalid, не pass.

## Критерии

- Near-speech на слух не хуже baseline, ни одного потерянного начала слова.
- Double-talk остаётся разборчивым, без «зачернения» близкого голоса.
- Возврат заметно меньше, чем в baseline.
- После исчезновения far-end нет старого эха и фантомного bursts.
- Нет роста шума/щелчков в no-echo и noise-only controls.
- 0 runtime failures/reset loops; задержка и CPU в пределах `docs/smartnet-aec-shadow-v1.md`.
- Результат повторяется на обоих device-профилях.

Любой провал оставляет кандидат research-only. Даже полный pass требует независимого повторного браузерного/устройственного тестирования перед production.
