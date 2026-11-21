"""Current public-only research results and completed disk recovery evidence."""
import hashlib,json,shutil
from pathlib import Path
base=Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10')
root=base/'voice-public-overlap-followup-20261022';root.mkdir()
load=lambda p:json.loads(p.read_text(encoding='utf-8-sig'));sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
decoder=base/'voice-overlap-decoder-20261022';general=base/'voice-overlap-general-20261022/run-v2';adaptive=base/'voice-adaptive-click-reference-20261022';guard=base/'voice-overlap-guard-audit-20261022';disk=base/'disk-audit-20261022'
d,g,a=load(decoder/'screen-results.json'),load(general/'screen-results.json'),load(adaptive/'results.json')
assert not d['allPassed']and not g['allPassed']and not a['allPassed']
exports=[load(p/'export-checks.json')for p in [decoder,general]]
assert all(x['futureDoesNotChangePrefix']and x['maxStreamingNativeOnnxDifference']<1e-4 for x in exports)
ablation=load(guard/'results.json');assert load(guard/'run.json')['allGuardedReferencesExact']
sources=load(general/'training-sources.json');speakers=sorted({r['speaker']for r in sources['speech']})
assert len(speakers)==44 and len(sources['speech'])==444 and len(sources['noise'])==139
decision=load(base/'voice-mic-overlap-check-20261022/user-decision.json');assert not decision['captureAuthorized']
assert not Path('D:/RuDiscord_test/output/voice-mic-overlap-check-20261022/raw.wav').exists()
cleanup=load(disk/'final-verification.json');assert cleanup['allVerifiedWavContentsUnchanged']and cleanup['verifiedUnchangedWavFiles']==9947
assert sha(Path('D:/RuDiscord_test/client/smartnet-assets/smartnet-v54-psa.onnx'))=='37009b8639e3e1eb65d065b4b93e4053bf59485e8baed4e5afe50b4b8cdff5ce'
summary=dict(status='PUBLIC_ONLY_RESEARCH_CONTINUES_NO_NEW_QUALITY_CANDIDATE_ACCEPTED',
             newMicrophoneCapture=False,privateVoiceUsedForTraining=False,
             publicTrainingSpeechFiles=444,publicTrainingSpeakers=44,publicTrainingNoiseFiles=139,
             decoderOnly=d['summary'],fullModelWithWiderPublicSpeech=g['summary'],
             adaptiveReferences=a['summary'],quietGuardAblation=ablation,
             exportChecks=exports,diskRecovery=cleanup,
             newModelPromotion=False,freshReservedVoicesGeneratedOrScored=False,
             evidenceHashes={str(p):sha(p)for p in [decoder/'screen-results.json',general/'screen-results.json',adaptive/'results.json',guard/'results.json',disk/'final-verification.json']})
(root/'stage-summary.json').write_text(json.dumps(summary,indent=2))
report=f'''# Публичные голоса и клики: продолжение 22 октября 2026

По просьбе пользователя новая запись микрофона отложена. Работа продолжена на публичных голосах и записях механических шумов. Очистка D завершена, содержимое аудиофайлов сохранено. Нового прошедшего отбор варианта подавления кликов поверх речи пока нет; поставляемая модель и приложение не менялись.

## Диск

Свободное место выросло с {cleanup['initialFreeBytes']/1e9:.3f} до {cleanup['finalFreeBytes']/1e9:.3f} ГБ. Чистый прирост {cleanup['netFreeIncreaseBytes']/1e9:.3f} ГБ. Удалены7 проверенных воспроизводимых кэшей Rust/Go; пути, отсутствие reparse points/активных бинарников, маркеры и Git проверены. Модели, датасеты, записи, релизные сборки и отчёты не удалялись.

В старых проверках output/playwright применено стандартное обратимое NTFS-сжатие к WAV. Это не перекодирование: для всех9947 файлов SHA-256 до и после совпал. Все пути сохранены. Подробный отчёт: ../disk-audit-20261022/report.md; полный журнал: wav-compression-hashes.jsonl. Новые модели, протоколы и выходы текущих экспериментов хранятся на C; исходный публичный корпус используется по существующим путям без копирования на D.

## Расширение общих данных

Речевой набор расширен с60 до444 файлов: добавлены32 диктора из уже имеющегося публичного VCTK-корпуса, всего44 обучающих диктора. Использованы139 ранее подготовленных записей шумов, включая записанную мышь и тачпад. Голоса известных16/68 проверочных сцен исключены из этого нового обучения. Ещё три голоса оставлены отдельно и не генерировались/не оценивались, поскольку этап разработки не пройден. Это исключение из новых fine-tune, а не доказательство неэкспонированности исходному v54 или иным старым экспериментам. Группы записей мыши не следует считать подтверждённым количеством разных устройств.

Твоя запись и новые микрофонные данные в обучение не попадали. Скачивания не понадобились: расширение сделано из существующего публичного корпуса.

## Проверенные варианты

| Вариант | Публичная проверка | Медианный выигрыш пика полной ошибки на кликах поверх речи | Худшее ухудшение ошибки чистого100мс | Результат |
| --- | --- | ---: | ---: | --- |
| Выходные слои и комплексная коррекция; энкодер/память заморожены | 16 известных сцен,21 речевое событие | {d['summary']['speechClickPeakGainMedianDb']:.3f} дБ | {-d['summary']['cleanWorst100msErrorGainDb']:.3f} дБ | Речь прошла, выигрыш недостаточен; отдельная пауза хуже2,35дБ |
| Признаки фазы короткого кадра, полный контекст и широкий речевой набор; один финальный2000-шаговый снимок | те же16 сцен | {g['summary']['speechClickPeakGainMedianDb']:.3f} дБ | {-g['summary']['cleanWorst100msErrorGainDb']:.3f} дБ | Не прошёл речь/клики/паузы |
| Акустическая опора повторного щелчка только из уверенных пауз того же потока | 68 известных сцен | {a['summary']['speechClickPeakGainMedianDb']:.3f} дБ | {-a['summary']['cleanWorst100msErrorGainDb']:.3f} дБ |0 фактически применённых исправлений, эффективности нет |

Все результаты сохранены, пороги не ослаблялись и ни один новый вариант не принят. Полная ошибка содержит повреждение речи наряду с остатком клика; это не измерение изолированного источника клика. Сохранение речи у нулевого по воздействию акустического прототипа не подтверждает полезность метода. Синтетический набор местами повторяет короткие дорожки через np.resize, поэтому возможный успех сопоставления потребовал бы отдельной проверки на последовательных разных реальных щелчках.

Экспорт проверен отдельно: максимальное отличие PyTorch/native-ONNX {max(x['maxStreamingNativeOnnxDifference']for x in exports):.3g} при установленном пороге1e−4, будущие кадры не меняют прошлый выход. Это исключает заметную ошибку экспорта как объяснение данных отрицательных результатов; браузерную производительность/гарнитуры эти тесты не сертифицируют. Для нового полного варианта речевые вероятности меняются; это отражено в screen-results.json и потребовало бы отдельной проверки дополнительной защиты, если бы качество основной ветки прошло отбор.

Первый запуск широкого тренера остановился на импорте до инициализации модели/обучения из-за пути файла в папке артефактов. Исправлены только пути, сохранён initialization-repair.json, затем выполнен единственный заданный2000-шаговый запуск с теми же данными/seed/целями. Параметры не подбирались по нескольким checkpoint. Унаследованный заголовок замороженного тренера описывает исходный decoder-only шаблон; для широкого варианта фактические trainableNames и encoderAndMemoryFrozen=false указаны в plan-before-training.json, они являются контрактом этого запуска.

## Защита тихой речи не выключалась

В отдельной диагностике для трёх публичных голосов сравнивались защищённые и незащищённые выходы одной исходной repair1600 модели. Защищённая ветка на всех6 сценах в точности воспроизвела прежние WAV. Удаление защиты не дало медианного выигрыша по пику полной ошибки на речевых кликах, а ошибку речи на чистых контролях увеличило. Оснований убирать её по этим данным нет. Вывод относится к выбранным сценам, не ко всем устройствам или условиям.

## Текущее состояние

Подавление остаточных кликов поверх речи и спорные самые тихие короткие фрагменты остаются открытыми. Улучшенная ранее логика готовности решений и безопасного пропуска звука сохраняется отдельно; текущие неудачные изменения качества её не заменяли. Новой физической записи, обучения на голосе пользователя, изменений поставляемых весов или публикации в этом этапе не было. Общность по микрофонам нельзя подтверждать только синтетическими смесями — дальнейшие проверки здесь должны использовать разные публичные источники с сохранением речи и затем независимую проверку готового кандидата.
'''
(root/'report.md').write_text(report,encoding='utf-8');print(json.dumps(dict(report=str(root/'report.md'),freeD=cleanup['finalFreeBytes'],netFreedD=cleanup['netFreeIncreaseBytes'],newQualityCandidateAccepted=False,publicTrainingSpeakers=44,publicSpeechFiles=444),indent=2))
