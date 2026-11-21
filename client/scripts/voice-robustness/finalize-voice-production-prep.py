"""Reviewable product patch plus bounded research findings, without publication."""
import datetime,hashlib,json,shutil,subprocess
from pathlib import Path
import numpy as np
import soundfile as sf
repo=Path('D:/RuDiscord_test');base=Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10');root=base/'voice-production-prep-20261023'
load=lambda p:json.loads(p.read_text(encoding='utf-8-sig'));sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
tests=load(root/'audio-tests.json');browser=load(root/'browser-check/result.json')
assert tests['success']and tests['numFailedTests']==0 and tests['numPassedTests']==342
assert browser['passed']and browser['sourceSha256']==sha(repo/'client/src/lib/audio/comfortNoise.ts')
pre=load(base/'voice-noise-component-20261023/screen-results.json');post_root=base/'voice-noise-component-post-20261023';post=load(post_root/'screen-results.json')
assert not pre['allPassed']and not post['allPassed']
post_run=load(post_root/'screen/component-post/run.json');assert all(r['frozenPrimaryPcmMaxDifference']==0 for r in post_run['rows'])
mixtures=[r for r in post['rows']if r['kind']=='mixture'];worst=min(mixtures,key=lambda r:r['worstActive100ms']['errorGainDb'])
extra=dict(worstMixture100ms=dict(id=worst['id'],**worst['worstActive100ms']),passed=worst['worstActive100ms']['errorGainDb']>=-1,
    scope='Additional predeclared mixed-speech100ms gate; original quality gates preserved.')
(post_root/'mixture-short-results.json').write_text(json.dumps(extra,indent=2));assert not extra['passed']
files=['client/src/lib/audio/comfortNoise.ts','client/src/lib/audio/comfortNoise.test.ts','client/src/lib/net/tarnMediaTransport.ts','client/src/lib/net/tarnMediaTransport.test.ts']
command=['git','-c','safe.directory=D:/RuDiscord_test','-c','core.fsmonitor=false']
patch=subprocess.run(command+['diff','--binary','--']+files,cwd=repo,capture_output=True,check=True).stdout
(root/'comfort-floor-only.patch').write_bytes(patch)
head=subprocess.run(command+['rev-parse','HEAD'],cwd=repo,capture_output=True,check=True,text=True).stdout.strip()
snapshots=root/'source-snapshot';snapshots.mkdir()
for path in files:
    dest=snapshots/path;dest.parent.mkdir(parents=True,exist_ok=True);shutil.copyfile(repo/path,dest)
build=root/'web-build';production_assets=base/'voice-production-ab-20261023/production-assets'
unchanged=[]
for name in ['smartnetWorker-B0zfaTob.js','smartnetWorklet-2j5Wy0Ie.js']:
    assert sha(build/'assets'/name)==sha(production_assets/name)
    unchanged.append(dict(name=name,sha256=sha(build/'assets'/name),sameAsInspectedProduction=True))
shipping=repo/'client/smartnet-assets/smartnet-v54-psa.onnx';assert sha(shipping)=='37009b8639e3e1eb65d065b4b93e4053bf59485e8baed4e5afe50b4b8cdff5ce'
gains=[r['peakErrorGainDb']for r in post['events']]
readiness=dict(savedAtUtc=datetime.datetime.now(datetime.timezone.utc).isoformat(),baseHead=head,
    productChange='SmartNet-only additive comfort floor minus12dB; same quiet-signal activity threshold, smoothing, voice path and primary model.',
    productPatch=str(root/'comfort-floor-only.patch'),productPatchSha256=sha(root/'comfort-floor-only.patch'),
    sourceSha256={p:sha(repo/p)for p in files},buildDirectory=str(build),buildIndexSha256=sha(build/'index.html'),
    checks=dict(audioTestsPassed=342,typecheckPassed=True,changedFilesEslintPassed=True,productionViteBuildPassed=True,
        realBrowserOfflineAudio=browser,unchangedPrimaryRuntimeAssets=unchanged),
    research=dict(preComponentSummary=pre['summary'],postComponentSummary=post['summary'],postMixed100ms=extra,
        eventsImprovedOverPoint2Db=sum(g>.2 for g in gains),eventsRegressedOverPoint2Db=sum(g<-.2 for g in gains),
        frozenPrimaryPcmExactInAll16=True,eligibleForDefault=False),
    shippingPrimaryModelSha256=sha(shipping),newModelPromoted=False,siteDeployed=False,newMicrophoneCapture=False,privateVoiceTraining=False,
    boundary='Local reviewable subset only. Full repair1600/pause fusion and component experiments are excluded from product build. Live multi-device/capture/AEC checks were not performed; current microphone deferral retained.')
(root/'release-readiness.json').write_text(json.dumps(readiness,indent=2))

# Two diagnostics: one selected numeric peak change and worst short-speech risk.
# A reduced peak is not a listening acceptance or an audible click reduction.
listening=post_root/'listening';listening.mkdir();manifest=load(post_root/'screen/cases.json');examples=[]
def read(p):
    x,sr=sf.read(p,dtype='float64');assert sr==48000;return x
best=max(post['events'],key=lambda r:r['peakErrorGainDb'])
for name,ident,start,end,selection in [
    ('selected-overlap-win--production-experiment-reference',best['id'],max(3,best['event']/48000-.6),min(7,best['event']/48000+.6),'Selected maximum measured event-error peak change only; no audible benefit established. Not typical: median across21 is0dB. Legacy filename retained.'),
    ('mixed-speech-risk--production-experiment-reference',worst['id'],max(3,worst['worstActive100ms']['start']-.4),min(7,worst['worstActive100ms']['start']+.5),'Worst predeclared mixed-speech100ms regression, shown with context.')]:
    scene=next(s for s in manifest['cases']if s['id']==ident)
    signals=dict(production=read(scene['baselineFile']),experiment=read(post_root/'screen/component-post'/(ident+'.wav')),reference=read(scene['target']))
    target=signals['reference'][144000:336000];gain=min(.05/max(float(np.sqrt(np.mean(target*target))),1e-12),.85/max(float(abs(x).max())for x in signals.values()))
    parts=[];sequence=[];clock=0
    for stage,wave in signals.items():
        x=wave[round(start*48000):round(end*48000)].copy()*gain;x[:240]*=np.linspace(0,1,240);x[-240:]*=np.linspace(1,0,240);assert abs(x).max()<1
        if parts:parts.append(np.zeros(28800));clock+=.6
        sequence.append(dict(stage=stage,start=clock,end=clock+len(x)/48000));parts.append(x);clock+=len(x)/48000
    path=listening/(name+'.wav');sf.write(path,np.concatenate(parts),48000,subtype='PCM_24')
    examples.append(dict(path=str(path),sha256=sha(path),id=ident,sourceInterval=[start,end],commonGain=gain,sequence=sequence,selection=selection))
(listening/'manifest.json').write_text(json.dumps(dict(examples=examples,scope='Research diagnostics only, not an accepted improvement. Same gain across production/experiment/reference, no individual normalization or noise-only boost; before leveler/comfort.'),indent=2))
report=f'''# Подготовка шумодава к продакшену — 23 октября 2026

В приложение внесена ограниченная подготовленная часть: комфортный фон SmartNet снижен на12дБ. Модель и подавление речи не заменены. Сайт не публиковался. Полная исследовательская модель repair1600 и дополнительная защита пауз остаются вне обычного режима из-за ранее измеренных ухудшений тихих фрагментов.

## Что готово локально

- В `comfortNoise.ts` введён профиль SmartNet с множителем10^(−12/20) только для отдельной ветки синтезированного фона. Действующий порог наблюдаемого сигнала, удержание и сглаживание прежние.
- В TarnMedia профиль определяется по `capture.denoiserMode`, чтобы уже созданный захват не зависел от последующего изменения настроек. DeepFilterNet сохраняет прежний профиль. На прямом мобильном тракте этот узел не создаётся.
-342 аудиотеста прошли; TypeScript и ESLint изменённых файлов прошли. Сборка Vite сохранена в `web-build/`, старый `client/dist` не перезаписывался.
- В настоящем Chrome OfflineAudioContext измерено{browser['floorDifferenceDb']:.6f}дБ изменения фона. Калиброванный тихий сигнал в отдельном канале остался побайтно точным; после закрытия фоновой ветки различие ветвей равно0. Микрофон и реальный звуковой вывод не использовались. Это Web Audio проверка, не испытание реального звонка/AEC.
- Собранные Worker/Worklet совпали по SHA-256 с ранее проверенными публичными файлами: основное ядро не менялось. Веса в обычном SmartNet остаются{sha(shipping)}.

Патч только четырёх продуктовых файлов: [comfort-floor-only.patch](comfort-floor-only.patch). Точные снимки исходников: `source-snapshot/`; версия сборки и проверки: [release-readiness.json](release-readiness.json). В патч не включён ранее изменённый `smartnet-offline.mjs` и другие пользовательские материалы.

## Клики поверх речи

Один новый275746-параметровый оценщик обучен2000 шагов на444 публичных речевых файлах44 дикторов и139 механических записях. Цель — комплексная компонента реальной отдельно известной помехи, а не метка наличия клика для приглушения всей речи. Личный голос не использован. Классификатор событий и его порог0,5 заморожены; прежний провал строгой классификационной проверки0,99 сохранён. Известные16 сцен являются development; новые резервные голоса не израсходованы.

1. Вычитание до прежней продакшен-модели дало медиану{pre['summary']['speechClickPeakGainMedianDb']:.3f}дБ по пику полной ошибки21 речевого события, но худшая пауза ухудшилась на{-pre['summary']['pauseWorstPeakGainDb']:.2f}дБ. Вариант отклонён.
2. Тот же оценщик применён к защищённому спектру после основной модели, без изменения её входа/состояний/речевых вероятностей. Исходный PCM независимо воспроизведён точно во всех16 сценах. Итог ограничен между исходным отсчётом и четвертью его амплитуды, так что не усиливает пики и не меняет знак. Чистые8 речевых контролей точные; паузы не ухудшились. Улучшились{sum(g>.2 for g in gains)} из21 событий более чем0,2дБ, ухудшилось{sum(g<-.2 for g in gains)}; выбранный лучший эпизод{best['peakErrorGainDb']:.2f}дБ. Медиана остаётся{post['summary']['speechClickPeakGainMedianDb']:.2f}дБ и не достигает прежнего требования1дБ.
3. Дополнительная проверка смешанной речи нашла худшее ухудшение100мс{-worst['worstActive100ms']['errorGainDb']:.2f}дБ ошибки на{worst['worstActive100ms']['start']:.1f}с в{worst['id']}; требование не более1дБ не пройдено. Это рост ошибки, а не падение громкости голоса на8дБ. Компонентный вариант не включён в продукт.

Сравнивать этот дополнительный этап нужно с нынешним продом, поскольку его база — прежний v54, а не repair1600. Полная ошибка содержит и изменение речи, и остаток клика; улучшение отдельного пика не доказывает разборчивость или слышимое снижение клика. В `../voice-noise-component-post-20261023/listening/` сохранены один эпизод с выбранным максимальным изменением численного пика и худший короткий речевой риск. Они диагностические; слово «удачный» к выбранному пику не применяется без слухового подтверждения.

## Граница готовности

Готова локальная сборка с более тихим добавляемым фоном. Универсальное подавление кликов под речью и замена нейросети остаются открытыми. Публикации, push, установки, нового захвата микрофона и обучения на личном голосе не было. Следующий допуск для новой модели требует сохранения коротких смешанных/тихих фрагментов, выигрыша не только выбранных событий, затем независимых данных и проверки реального временного бюджета.
'''
(root/'report.md').write_text(report,encoding='utf-8')
print(json.dumps(dict(report=str(root/'report.md'),productPatch=str(root/'comfort-floor-only.patch'),audioTests=342,browserPassed=True,newModelPromoted=False,examples=examples),indent=2))
