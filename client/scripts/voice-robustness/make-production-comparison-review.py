"""Matched listening files and human-readable current-production comparison."""
import hashlib,json,shutil
from pathlib import Path
import numpy as np
import soundfile as sf
repo=Path('D:/RuDiscord_test');base=Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10');root=base/'voice-production-ab-20261023'
load=lambda p:json.loads(p.read_text(encoding='utf-8-sig'));sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
result=load(root/'comparison-results.json');manifest=load(root/'cases.json');plan=load(root/'comparison-plan.json')
out=root/'listening';out.mkdir();records=[]
def read(p):
    x,sr=sf.read(p,dtype='float64');assert sr==48000 and np.isfinite(x).all();return x
def rms(x):return float(np.sqrt(np.mean(x*x)))
def db(x):return float(20*np.log10(max(float(x),1e-20)))
def signals(ident):
    scene=next(s for s in manifest['cases']if s['id']==ident)
    a=Path(scene['productionFile'])if scene['group']=='development38'else root/'reserve/production-current'/(ident+'.wav')
    return dict(A=read(a),B=read(Path(scene['candidateCoreFile'])),C=read(root/'candidate-full'/(ident+'.wav')),reference=read(Path(scene['target'])))
def save(name,ident,x,start,end,stages,common_gain,selection):
    parts=[];timeline=[];clock=0
    for stage in stages:
        y=x[stage][round(start*48000):round(end*48000)].copy()*common_gain
        assert np.max(abs(y))<1
        y[:240]*=np.linspace(0,1,240);y[-240:]*=np.linspace(1,0,240)
        if parts:parts.append(np.zeros(28800));clock+=.6
        timeline.append(dict(stage=stage,start=clock,end=clock+end-start));clock+=end-start;parts.append(y)
    y=np.concatenate(parts);path=out/(name+'.wav');sf.write(path,y,48000,subtype='PCM_24')
    assert np.max(abs(read(path)-y))<2**-23
    record=dict(id=ident,file=str(path),sha256=sha(path),sourceInterval=[start,end],sequence=timeline,commonGain=common_gain,
        gainDb=db(common_gain),selection=selection,scope='Aligned neural/guard/pause output, before leveler and comfort noise. Same gain across branches; source endpoint fades5ms only.');records.append(record)
def voice_gain(x):
    target=x['reference'][144000:336000]
    return min(.05/max(rms(target),1e-12),.85/max(float(abs(v).max())for v in x.values()))
quiet_pauses=[r for r in result['pauses']if r['attenuationDb']==18]
median=result['summary']['C-A']['18']['pauseWindowPeakGainDb']['median']
pause=min(quiet_pauses,key=lambda r:abs(r['peakGainDb']['C-A']-median));ident=pause['id'];x=signals(ident)
save('01-typical-quiet-click--production-then-new',ident,x,1,7,['A','C'],voice_gain(x),'Closest to median quiet pause-window peak gain; includes4s following speech. Not a selected maximum win.')
x=signals('p269-mouse1-a18');save('02-quiet-speech-and-clicks--production-new-reference','p269-mouse1-a18',x,3,7,['A','C','reference'],voice_gain(x),'Fixed overlap case declared before scoring, including a known difficult episode; not representative of all68.')
quiet_clean=[r for r in result['rows']if r['kind']=='control'and r['attenuationDb']==18]
worst=min(quiet_clean,key=lambda r:r['worstActive100ms']['C-A']['gainDb']['C-A']);x=signals(worst['id'])
save('03-quiet-speech-risk--production-new-reference',worst['id'],x,3,7,['A','C','reference'],voice_gain(x),'Worst active100ms quiet clean case under frozen metric; full4s context, no isolated-window boost. May include breath/room sound; no intelligibility label assumed.')

# Reuse the previously consented take only for a separate evaluation, not training.
take=repo/'output/voice-mic-click-check-20261021/take-2';raw=take/'raw.wav';ar=load(take/'replay/smartnet-v54-psa/run.json');br=load(take/'replay/quiet-repair1600/run.json')
assert sha(raw)=='917e3be6425c6bb32f40e51170483776d832594ee34bb6816dc15402a0a32e81'
assert ar['modelSha256']==plan['productionModelSha256']and br['modelSha256']==plan['candidateModelSha256']
assert ar['dspSha256']==br['dspSha256']and ar['guardSha256']==br['guardSha256']and ar['profile']==br['profile']=='protect12-bounded-v1'
ap=take/'replay/smartnet-v54-psa/razer-mic-12s.wav';bp=take/'replay/quiet-repair1600/razer-mic-12s.wav';cp=base/'voice-click-silero-default05-20261022/private-evaluation/candidate.wav'
protocol=load(cp.parent/'evaluation-before-processing.json')
assert sha(ap)==ar['rows'][0]['sha256']and sha(bp)==br['rows'][0]['sha256']==protocol['baseSha256']
assert ar['rows'][0]['inputSha256']==br['rows'][0]['inputSha256']==protocol['rawSha256']==sha(raw)
x=dict(A=read(ap),B=read(bp),C=read(cp));assert len({len(v)for v in x.values()})==1
private=[]
for name,start,end in [('mouse',2,6),('speech',6,10),('continuing-speech',10,12)]:
    s=slice(start*48000,end*48000);peak={k:db(abs(v[s]).max())for k,v in x.items()};power={k:db(rms(v[s]))for k,v in x.items()}
    private.append(dict(window=name,start=start,end=end,peakDbfs=peak,rmsDbfs=power,peakGainCvsA=peak['A']-peak['C'],rmsGainCvsA=power['A']-power['C']))
save('04-razer-saved-take--production-then-new','razer-mic-12s',x,0,12,['A','C'],1,'Existing saved take, natural common gain1; mouse2-6s, speech continues6-12s. No new mic capture, no clean target or isolated speech/noise labels during speech.')
(root/'private-saved-take-results.json').write_text(json.dumps(dict(rawSha256=sha(raw),windows=private,
    scope='Separate one-device saved-audio comparison, not part of68 public aggregate, no clean speech target, no new capture/training or physical AEC/live-call certification.'),indent=2))
(out/'manifest.json').write_text(json.dumps(dict(examples=records,comparisonResultsSha256=sha(root/'comparison-results.json'),
    labels=dict(A='Current production v54 neural+guard',B='Candidate repair1600 neural+guard',C='Candidate repair1600+frozen generic pause protection',reference='Original public speech target'),
    scope='No independent normalization or hidden noise-only boost. Every sample source and selection rule recorded. Offline core outputs; post-leveler, comfort floor, capture and codec excluded.'),indent=2))
s=result['summary'];c=s['C-A'];b=s['B-A'];p=s['C-B'];source_identity=load(root/'production-identity.json')
lines=['# Новый кандидат против текущего продакшена — 23 октября 2026','',
 'Кандидат существенно лучше подавляет остаток механических шумов в паузах, особенно на тихом входе. При одновременной речи и кликах выигрыш слабее и непостоянен; есть ухудшения. Единого процента качества и доказанного превосходства по всем условиям нет.','',
 '## Точно сравниваемые версии','',
 f'Проверка публичных ресурсов выполнена {source_identity["fetchedAtUtc"]}. Сайт https://tarnveil.ru/ отдаёт smartnet-v54-psa.onnx с SHA-256 {plan["productionModelSha256"]}. Публичные frontend-модуль, Worker и Worklet совпали побайтно с соответствующими файлами локальной сборки. В коде текущего desktop SmartNet выбран protect12-bounded-v1; Silero и новая модель в нём отсутствуют.',
 '',
 f'A — эта продакшен-модель с исходной защитой. B — исследовательская repair1600 ({plan["candidateModelSha256"]}) с теми же DSP/защитой. C — B с замороженной защитой пауз: Silero0,5, два последовательных SmartNet0,1, удержание320мс, плавность5мс, вне защиты−18дБ. Это ранее прослушанный кандидат;11 последних отклонённых вариантов сюда не подмешаны.',
 '', '## Основные результаты: C против A','',
 '68 ранее использованных публичных сцен,9 голосов, одинаковые исходники и фиксированное выравнивание304 отсчёта. Тихие сцены ослаблены на18дБ целиком. Это исследовательский набор, не новый независимый тест и не68 разных устройств.38 старых продакшен-выходов использованы после проверки исходных WAV, весов, DSP и защиты; для30 дополнительных сцен текущие скачанные веса прогнаны заново в том же WASM-ядре.',
 '',
 '| Условие | Медианное изменение | Количество |',
 '| --- | ---: | ---: |',
 f'| Обычный вход, пиковый остаток в паузах | тише на{c["0"]["pauseWindowPeakGainDb"]["median"]:.2f}дБ | {c["0"]["pauseWindowPeakGainDb"]["count"]} окон |',
 f'| Тихий вход, пиковый остаток в паузах | тише на{c["18"]["pauseWindowPeakGainDb"]["median"]:.2f}дБ | {c["18"]["pauseWindowPeakGainDb"]["count"]} окна |',
 f'| Обычная речь с кликом, пик полной ошибки | лучше на{c["0"]["speechSourceEventFullErrorPeakGainDb"]["median"]:.3f}дБ | {c["0"]["speechSourceEventFullErrorPeakGainDb"]["count"]} событий |',
 f'| Тихая речь с кликом, пик полной ошибки | лучше на{c["18"]["speechSourceEventFullErrorPeakGainDb"]["median"]:.2f}дБ | {c["18"]["speechSourceEventFullErrorPeakGainDb"]["count"]} события |',
 '',
 'В паузах целевая речь равна нулю, поэтому уровень остатка действительно измеряет шум. Для отдельных исходных щелчков тихих пауз медиана48,63дБ, но часть выходов уходит намного ниже практического фонового пола. Основная таблица использует более консервативный максимум по двухсекундному окну; абсолютные уровни всех вариантов приведены в JSON. Медиана не гарантирует одинаковый выигрыш каждого щелчка.',
 '',
 f'На обычной речи{c["0"]["speechSourceEventFullErrorPeakGainDb"]["regressedOverPoint2Db"]} из{c["0"]["speechSourceEventFullErrorPeakGainDb"]["count"]} событий хуже более чем0,2дБ; на тихой —{c["18"]["speechSourceEventFullErrorPeakGainDb"]["regressedOverPoint2Db"]} из{c["18"]["speechSourceEventFullErrorPeakGainDb"]["count"]}. Худшее изменение тихого события {c["18"]["speechSourceEventFullErrorPeakGainDb"]["minimum"]:.2f}дБ полной ошибки. Метрика на речи содержит и остаток клика, и изменение самого голоса; её нельзя называть изолированным подавлением клика.',
 '', '## Что даёт модель, а что — защита пауз','',
 f'Сама repair1600 (B против A) даёт медиану{b["0"]["pauseWindowPeakGainDb"]["median"]:.2f}дБ на обычных паузах и{b["18"]["pauseWindowPeakGainDb"]["median"]:.2f}дБ на тихих. Дополнительная защита (C против B) даёт соответственно{p["0"]["pauseWindowPeakGainDb"]["median"]:.2f} и{p["18"]["pauseWindowPeakGainDb"]["median"]:.2f}дБ. Складывать эти медианы нельзя: максимумы и ранжирование окон различаются. На речевых событиях медианный дополнительный выигрыш защиты0дБ; она решает главным образом паузы.',
 '', '## Тихая речь и реальные ограничения','',
 f'Средняя проекция чистого тихого голоса на исходную речь почти не меняется: медиана{c["18"]["cleanTargetProjectionChangeDb"]["median"]:.4f}дБ, худшее{c["18"]["cleanTargetProjectionChangeDb"]["minimum"]:.4f}дБ. Это не доказывает сохранение отдельных тихих согласных. Средняя ошибка чистой тихой речи выросла на{-c["18"]["cleanWholeErrorGainDb"]["median"]:.2f}дБ по медиане; для9 тихих контролей строгие короткие проверки не позволяют объявить универсальную замену готовой.',
 '',
 f'На самом спорном100мс контроле {worst["id"]} с начала{worst["worstActive100ms"]["C-A"]["start"]:.1f}с целевой RMS составляет{worst["worstActive100ms"]["C-A"]["targetRmsDbfs"]:.2f}дБFS. Ошибка A: {worst["worstActive100ms"]["C-A"]["errorRmsDbfs"]["A"]:.2f}дБFS, C: {worst["worstActive100ms"]["C-A"]["errorRmsDbfs"]["C"]:.2f}дБFS. Рост около50дБ относится к ошибке, а не к падению громкости голоса; это очень тихий участок, где возможны окончания, дыхание или фон записи. Для него дан пример с полным контекстом и чистым ориентиром. Без прослушивания нельзя считать его потерянным словом или безвредным шумом.',
 '', '## Сохранённая Razer-запись отдельно','']
mouse=private[0]
lines += [f'В уже имеющемся отрывке мыши2–6с пик уменьшился с{mouse["peakDbfs"]["A"]:.2f} до{mouse["peakDbfs"]["C"]:.2f}дБFS: {mouse["peakGainCvsA"]:.2f}дБ. RMS-остаток снизился на{mouse["rmsGainCvsA"]:.2f}дБ. Это один ранее записанный тракт, не доказательство для всех гарнитур. Нового захвата и обучения на личном голосе не было. Для речи6–12с чистого эталона нет — файл дан для слуховой оценки, численная разборчивость не заявляется.',
 '', '## Прослушивание','',
 'В каждом файле A — продакшен, C — новый кандидат, reference — исходная речь. Обозначения совпадают с JSON, а не с буквами прежних пользовательских A/B. Между фрагментами0,6с. Ко всем частям каждого файла применено одно общее усиление, выбранное по уровню исходной речи с ограничением от клиппинга; раздельной нормализации нет. Razer идёт с усилением1. Все файлы — выход ядра до выравнивателя громкости и комфортного фона.', '']
for r in records:lines.append(f'- [{Path(r["file"]).name}](listening/{Path(r["file"]).name}) — {r["selection"]}; общий gain{r["commonGain"]:.5f}.')
lines += ['', '## Что этим сравнением не измерено','',
 'Это честное сравнение нейросетевого/защитного ядра. Оно исключает микрофонный AEC, адаптацию к устройству, браузерные опоздания, post-leveler, комфортный шум, Opus и реальный звонок. Значение33дБ для тихих пауз измерено до комфортного фонового пола: на конечном выходе воспринимаемый выигрыш может быть меньше. Браузерный прототип имеет дополнительный10мс резерв относительно исходного playout (49 против39мс при128-сэмпловом кванте); это конфигурация проверенного ранее стенда, не новое измерение задержки звонка. Публикация и замена рабочей модели в этом сравнении не выполнялись.', '']
(root/'report.md').write_text('\n'.join(lines),encoding='utf-8')
print(json.dumps(dict(report=str(root/'report.md'),examples=records,privateMouse=mouse),indent=2))
