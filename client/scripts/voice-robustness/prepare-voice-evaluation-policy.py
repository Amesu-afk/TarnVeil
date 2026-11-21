"""Inventory known exposure and freeze a policy;do not open a new test pack."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import shutil

import soundfile as sf

from erb_expanded_training import sha,save_json
from voice_source_contract import recording_aliases,canonical_family


def speaker(value):
    if re.fullmatch(r'p\d{3}',value):return 'vctk:'+value
    if re.fullmatch(r'(vctk:p\d{3}|hifitts:\d+)',value):return value
    return None


def inspect_references(value,people,content,families):
    if isinstance(value,dict):
        if isinstance(value.get('speaker'),str):
            key=speaker(value['speaker'])
            if key:people.add(key)
        if isinstance(value.get('sha256'),str)and re.fullmatch('[a-f0-9]{64}',value['sha256']):content.add(value['sha256'])
        if any(k in value for k in ['path','prepared_path','sourceUrl','source_url']):
            families.update(recording_aliases(value))
            try:families.add(canonical_family(value))
            except ValueError:pass
        for k,v in value.items():
            if k.lower().startswith(('excluded','forbidden','closed')):continue
            inspect_references(v,people,content,families)
    elif isinstance(value,list):
        for row in value:inspect_references(row,people,content,families)
    elif isinstance(value,str):
        for raw in re.findall(r'(?<![a-z0-9])p\d{3}(?![a-z0-9])',value.lower()):
            # Selected metadata files can contain source paths or bare speaker IDs.
            people.add('vctk:'+raw)


def main():
    p=argparse.ArgumentParser();p.add_argument('study',type=Path);p.add_argument('output',type=Path)
    args=p.parse_args();study,root=args.study,args.output
    assert not root.exists(),'Never overwrite an exposure record'
    lab=study.parent
    source_path=study/'control/training-sources.json'
    sources=json.loads(source_path.read_text(encoding='utf-8'))
    training_speakers={r['speaker']for r in sources['speech']}
    training_hashes={r['sha256']for k in ['speech','noise']for r in sources[k]}
    training_families=set()
    for row in sources['noise']:
        training_families.add(row['family']);training_families.update(recording_aliases(row))
        try:training_families.add(canonical_family(row))
        except ValueError:pass
    files=set(lab.rglob('corpus.json'))|set(lab.rglob('cases.json'))
    for name,filename in [('voice-click-browser-reserve-voices-20261022','plan.json'),
        ('voice-click-browser-reserve10-20261022','plan.json'),
        ('voice-click-fused-reserve-20261022','protocol-before-generation.json')]:
        files.add(lab/name/filename)
    people=set();content=set();families=set();seen=set();inspected=[];gaps=[]
    for path in sorted(files):
        if not path.is_file():continue
        if path.stat().st_size>10*1024**2:
            gaps.append(dict(path=str(path),reason='Over10MiB metadata;not reviewed in this bounded audit'));continue
        body=path.read_bytes();digest=hashlib.sha256(body).hexdigest()
        inspected.append(dict(path=str(path),sha256=digest))
        if digest in seen:continue
        seen.add(digest)
        try:inspect_references(json.loads(body),people,content,families)
        except (ValueError,UnicodeError)as error:gaps.append(dict(path=str(path),reason=str(error)))
    recordings=[]
    for path in sorted(Path('E:/TarnVeil_GTCRN_Training/Запись_звука').glob('*.wav')):
        info=sf.info(path);digest=sha(path)
        assert digest not in training_hashes,'A local recording appears verbatim in the current training pool'
        recordings.append(dict(path=str(path),sha256=digest,bytes=path.stat().st_size,
            sampleRate=info.samplerate,channels=info.channels,seconds=info.duration,
            cohort='local-capture-provenance-not-reviewed',role='real-recording-regression-only',
            earlierModelExposure='unknown;not a fresh blind set',trainingAllowed=False))
    root.mkdir();code=root/'source';code.mkdir()
    scripts=Path(__file__).parent
    for name in [Path(__file__).name,'voice_eval_policy.py','test_voice_eval_policy.py']:
        shutil.copyfile(scripts/name,code/name)
    state=dict(status='not_prepared',qualificationOpenings=0,sourcesVerified=False,historyReviewed=False,
        candidateSha256=None,baselineSha256s=[],protocolSha256=None,sourceManifestSha256=None,
        boundary='No fresh final test has been constructed or evaluated. Historical audit is bounded; '
            'candidate final sources need provenance and full exposure review before sealing.')
    save_json(root/'final-pack-state.json',state)
    save_json(root/'real-recordings-regression.json',dict(files=recordings,trainingAllowed=False,
        boundary='Headers and byte hashes only. No audio was fed to a model or uploaded. '
            'Real mixed recordings lack an isolated simultaneous clean target;do not invent source-separation SDR.'))
    ledger=dict(currentTrainingManifest=str(source_path),currentTrainingManifestSha256=sha(source_path),
        trainingSpeakerGroups=sorted(training_speakers),trainingContentSha256s=sorted(training_hashes),
        trainingNoiseFamilyTokens=sorted(training_families),
        knownReferencedEvaluationSpeakerGroups=sorted(people),knownReferencedEvaluationContentSha256s=sorted(content),
        knownReferencedEvaluationNoiseFamilyTokens=sorted(families),inspectedMetadata=inspected,gaps=gaps,
        historicalAuditComplete=False,
        closedSpeakerCandidates=[dict(speaker=v,eligibleInCurrentTraining=v in training_speakers,
            referencedInExaminedEvaluationMetadata=v in people,finalEligibility='pending full provenance review')
            for v in ['vctk:p295','vctk:p300','vctk:p302']],
        boundary='Conservative references from AudioLab corpus/cases and three known earlier reserve plans. '
            'References are not proof that every frame was inferred. Absence here does not prove never-used. '
            'Original shipping/pretrained exposure outside this scope is unknown.')
    save_json(root/'exposure-ledger.json',ledger)
    text=['# Разделение разработки и итоговой оценки', '',
        'Текущий A/B продолжает исходный план. Его144сцены — development/regression,не blind test. '
        'Новый финальный набор ещё не создан;final-pack-state.json намеренно запрещает открытие.', '',
        '1. Train обновляет веса. Dev выбирает loss,архитектуру и чекпойнт. Старые144сцены можно '
        'повторять для регрессий;их результат не выдаётся за независимое качество.',
        '2. Новый final набирается по целым дикторам и семействам исходных шумовых записей. '
        'Новые кропы,уровни или seed тех же источников не делают набор независимым. Проверяются '
        'SHA256,диктор и алиасы recording-family. Разные ID записи не доказывают разные устройства; '
        'при неизвестных device IDs утверждение device-disjoint запрещено.',
        '3. До inference на final выбирается ОДИН кандидат по dev,фиксируются хеши весов,baseline, '
        'корпуса,оценщика и критерии. Набор открывается после этой фиксации,а не каждые500шагов. '
        'Состояние exposed записывается ДО inference. Даже прерванный запуск не возвращает статус sealed.',
        '4. После просмотра результатов и использования их для следующего изменения набор становится '
        'dev/regression. Чтобы снова заявлять независимую итоговую проверку,нужна новая когорта. '
        'Повторный технический прогон можно сохранять,но он уже не новый blind result.',
        '5. Для численных сравнений с известной чистой целью остаются прежние критерии речи,тихих '
        '100мс окон,ошибки событий,пиков,noise-only и нулевого входа. На реальных совместных '
        'записях чистого одновременного эталона нет:основная оценка — скрытое A/B прослушивание '
        'при общем усилении и фиксированных задержках,с отдельной оценкой речи,шума и общего качества.', '',
        f'Проверены метаданные {len(recordings)} локальных WAV,около{sum(r["seconds"]for r in recordings)/60:.2f}мин. '
        'Они предназначены для контроля реального сценария,не обучения и не автоматически нового blind. '
        'Оригиналы не изменены,контент не прослушивался моделью и не отправлялся в сеть.', '',
        'Кандидаты p295/p300/p302 отмечены только как кандидаты:перед использованием требуется '
        'полный аудит истории. В metadata scan есть оговорённая область покрытия;полнота истории '
        'НЕ заявляется. Семь тестов функций проверяют пересечения,неизвестную историю/устройства, '
        'запрет повторного открытия и привязку к заранее зафиксированным весам/протоколу.', '',
        'voice_eval_policy.py — проверочные функции для следующего final-runner. В текущий '
        'запущенный A/B они не внедрялись. Автоматический final ещё не готов:нужно выбрать и '
        'проверить новые источники,создать пак и подключить раннер,который сохранит exposed перед inference.', '',
        'Правило дальнейшей работы:длинное обучение требует обоснованного train/dev результата. '
        'Приёмка изменения требует независимого final и прослушивания;локальные15дБ на двух '
        'оптимизированных примерах не заменяют ни одно из этих условий.']
    (root/'evaluation-protocol.md').write_text('\n\n'.join(text)+'\n',encoding='utf-8')
    print(json.dumps(dict(preparedPolicy=True,trainingSpeakerGroups=len(training_speakers),
        knownEvaluationSpeakerGroups=len(people),metadataFiles=len(inspected),auditGaps=len(gaps),
        localRecordings=len(recordings),finalPackReady=False,closedCandidates=ledger['closedSpeakerCandidates'])),flush=True)


if __name__=='__main__':main()
