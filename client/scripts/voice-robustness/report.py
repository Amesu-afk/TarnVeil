"""Create a reviewable summary and audio comparisons from completed runs."""
import argparse,json,html,hashlib,re
from pathlib import Path
import numpy as np
import soundfile as sf
p=argparse.ArgumentParser();p.add_argument('--output',required=True);a=p.parse_args();out=Path(a.output).resolve()
load=lambda p:json.loads(p.read_text('utf-8'))
verified=0
for folder in [out/'echo/aec3',out/'echo/aec3-evidence',out/'holdout/echo/aec3-evidence',out/'click/smartnet-v54-psa',out/'click/smartnet-balanced-candidate']:
    identity=load(folder/'run.json')
    assert hashlib.sha256((folder.parent/'cases.json').read_bytes()).hexdigest()==identity['corpusSha256'],'Changed corpus'
    for row in identity['rows']:
        assert hashlib.sha256((folder/(row['id']+'.wav')).read_bytes()).hexdigest()==row['sha256'],'Changed output'
        verified+=1
dev=load(out/'echo/aec3-evidence-results.json');hold=load(out/'holdout/echo/aec3-evidence-results.json');click=load(out/'click/results.json')
run=load(out/'echo/aec3-evidence/run.json');holdrun=load(out/'holdout/echo/aec3-evidence/run.json')
assert run['evidenceSha256']==holdrun['evidenceSha256'],'Gate changed between development and holdout'
controls=[]
for base in [out/'echo',out/'holdout/echo']:
    manifest=load(base/'cases.json');r=load(base/'aec3-evidence/run.json')
    for scene in manifest['cases']:
        if scene['condition']!='no-echo':continue
        before=sf.read(base/scene['input'],dtype='float32')[0];after=sf.read(base/'aec3-evidence'/(scene['id']+'.wav'),dtype='float32')[0]
        active=next(row['activeFrames'] for row in r['rows'] if row['id']==scene['id'])
        controls.append({'id':scene['id'],'activeFrames':active,'bitExactWith431SampleDelay':bool(np.array_equal(after[431:],before[:-431]))})
lines=['# Общий прототип защиты от возврата голоса и стенд кликов','','Статус: локальный эксперимент. В приложение и текущие звонки обработка не подключена. Персонального обучения и привязки к голосу владельца нет.','','## Покрытие','','- Эхо: 45 сцен, 9 дикторов. На первых 6 проверена и уточнена защита; затем параметры заморожены и проверены на 3 других дикторах (15 сцен).','- Клики: 40 сцен, 4 диктора, 4 других исходных записи ESC-50, обычный и тихий уровень, 8 контролей чистой речи. Две модели на одинаковом корпусе.','- Сцены искусственно смешаны из записанных сигналов. Не проверены реальный звонок, устройства, Opus, субъективное качество и долгие сессии.','','## Эхо','','Опора — фактически отправляемый PCM. Экземпляр AEC3 нужен для каждой входящей дорожки. Проверка совпадения сравнивает сами сигналы, а не личности говорящих. Без устойчивого совпадения сохраняется входящий звук.','','| Условие | Эхо в паузах, медиана дБ: разработка / новые голоса | Изменение общей ошибки при одновременной речи на новых голосах, дБ |','|---|---:|---:|']
for condition in ['direct-80ms','room-240ms','changing-delay','nonlinear-drift-900ms']:
    d=dev['conditions'][condition];h=hold['conditions'][condition]
    lines.append(f"| {condition} | {d['echoOnlyErleDb']['median']:.1f} / {h['echoOnlyErleDb']['median']:.1f} | {h['doubleTalkErrorSnrImprovementDb']['median']:.2f} |")
lines+=['','Положительное значение означает улучшение. Ошибка при одновременной речи включает остаток эха и повреждение полезной речи; её ухудшения запрещают считать прототип готовым. Большое подавление в паузах этого ограничения не отменяет.','',f"Без эха: {sum(c['bitExactWith431SampleDelay'] and c['activeFrames']==0 for c in controls)}/{len(controls)} сцен прошли побитовое сравнение после компенсации фиксированной задержки. Это наблюдение на тестовых записях, а не универсальная гарантия.",'','Ограничения прототипа: стартовое накопление истории 1.5 с плюс устойчивость нескольких наблюдений; обход добавляет 431 отсчёт (~9 мс); окно поиска возврата до 1.2 с. При недостаточной уверенности и одновременной речи часть эха сохраняется. Длинный искажённый путь подавляется слабо. Нужны улучшения подавления при одновременной речи, проверки ложных срабатываний, кодека, скачков часов, смены устройств и долгих звонков.','','Исходная WASM-сборка AEC3 без проверки совпадения уменьшала уровень полезной речи даже в части сцен без эха; результаты сохранены в echo/aec3-results.json. Решение не принимать её напрямую в рабочий тракт.','','## Клики','','Сравнение smartnet-balanced-candidate с smartnet-v54-psa. Обе модели используют текущие production STFT/WASM и protect12-bounded-v1.','','| Вход | Изменение медианного подавления в паузах | Изменение оценки кликов поверх речи | Сцен с ухудшением SI-SDR >0.2 дБ |','|---|---:|---:|---:|']
for level in ['0','18']:
    s=click['summary'][level];lines.append(f"| Тише на {level} дБ | {s['pauseMedianDeltaDb']['median']:+.1f} дБ | {s['speechImpactMedianDeltaDb']['median']:+.1f} дБ | {s['siSdrRegressionsOver0_2Db']}/{s['scenes']} |")
lines+=['','Кандидат лучше подавляет тихие клики в паузах, но не принят: есть ухудшения речи и отдельных кликов. Оценка поверх речи использует f(s+n)-f(s) и включает вызванные шумом изменения голоса; это не чистый выделенный шум.','','## Воспроизводимость и материалы','','- listen.html — пары WAV до/после без нормализации громкости.','- echo/*-results.json, holdout/echo/*-results.json — метрики каждой сцены.','- click/results.json — обе модели и попарные изменения.','- */cases.json — исходники, хеши, параметры и состав сцен.','- */*/run.json — хеши WASM/моделей, корпуса и результатов.','- vendor/provenance.json — версия и SHA-512 зависимости.','- scripts: client/scripts/voice-robustness/README.md.','','## Источники','','AEC3: https://github.com/ennuicastr/webrtcaec3.js (0.3.0, BSD-3-Clause WebRTC и Apache-2.0 компоненты; лицензии сохранены в vendor/package/license.js). Голоса: VCTK, https://datashare.ed.ac.uk/handle/10283/3443 . Шумы: ESC-50, https://github.com/karolpiczak/ESC-50 . Атрибуция и лицензии исходных шумов находятся в корпусе проекта. Раздел test локального корпуса не доказывает отсутствие этих записей в исходном обучении v54; это диагностический стенд, а не сертификация обобщения модели.']
(out/'report.md').write_text('\n'.join(lines)+'\n',encoding='utf-8')
evidence={'echoScenes':len(dev['rows'])+len(hold['rows']),'echoSpeakers':9,'clickScenes':len(click['models']['smartnet-v54-psa']['rows']),'verifiedOutputHashes':verified,'noEchoControls':controls,'evidenceSourceFrozenAcrossSplits':True,'productionIntegrated':False,'acceptance':'not-ready-double-talk-and-click-regressions'}
(out/'summary.json').write_text(json.dumps(evidence,indent=2),encoding='utf-8')
page=['<!doctype html><meta charset="utf-8"><title>Общий аудиопрототип</title><style>body{font:16px system-ui;max-width:980px;margin:30px auto;padding:0 15px;background:#15171b;color:#eee}section{padding:16px;background:#23262c;margin:16px 0}audio{width:450px;max-width:100%}p{color:#ccd0d8}h2{margin-top:36px}h3{font-size:16px}a{color:#9ac7ff}</style><h1>Возврат голоса и клики</h1><p>Локальный прототип без персонального обучения. Громкость до/после не нормализована. Есть ограничения при одновременной речи: прототип не подключён к звонкам.</p><p><a href="report.md">Полный отчёт и ограничения</a></p><h2>Эхо: новые голоса</h2><p>0–6 с — только эхо; 6–14 с — одновременная речь; 14–17 с — снова эхо; далее — одновременная речь. Первые секунды нужны для накопления истории.</p>']
for c in load(out/'holdout/echo/cases.json')['cases']:
    key=html.escape(c['id']);page.append(f'<section><h3>{key}</h3><div>До</div><audio controls preload="none" src="holdout/echo/{key}-input.wav"></audio><div>После</div><audio controls preload="none" src="holdout/echo/aec3-evidence/{key}.wav"></audio></section>')
page+=['<h2>Клики: несколько голосов и записей мыши</h2><p>1–3 с — клики, 3–7 с — речь с кликами, 7–9 с — клики. a18 — весь вход тише на 18 дБ. Кандидат не выбран для замены текущей модели.</p>']
for c in load(out/'click/cases.json')['cases']:
    if c['kind']!='mixture':continue
    key=html.escape(c['id']);page.append(f'<section><h3>{key}</h3><div>До</div><audio controls preload="none" src="click/{key}-input.wav"></audio><div>Текущий SmartNet</div><audio controls preload="none" src="click/smartnet-v54-psa/{key}.wav"></audio><div>Экспериментальный кандидат</div><audio controls preload="none" src="click/smartnet-balanced-candidate/{key}.wav"></audio></section>')
(out/'listen.html').write_text('\n'.join(page),encoding='utf-8')
links=re.findall(r'(?:src|href)="([^"]+)"','\n'.join(page))
assert all((out/link).is_file() for link in links),'Missing playback file'
print(json.dumps(evidence,indent=2))
