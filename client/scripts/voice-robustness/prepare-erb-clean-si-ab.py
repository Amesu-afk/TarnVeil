"""Freeze full-pool paired-clean SI1/0 runs,retaining mixture normalization."""
import argparse
import copy
import json
from pathlib import Path
import shutil

from erb_expanded_training import save_json,sha
from erb_clean_si_contracts import validate_clean_si_pair


def main():
    p=argparse.ArgumentParser()
    p.add_argument('parent',type=Path);p.add_argument('output',type=Path)
    args=p.parse_args();parent,root=args.parent,args.output
    assert root.is_dir() and not any(root.iterdir()),'Use a new empty compressed experiment directory'
    old=json.loads((parent/'plan-before-training.json').read_text(encoding='utf-8'))
    result=json.loads((parent/'training-result.json').read_text(encoding='utf-8'))
    assert result['complete']and result['optimizerSteps']==2000
    checkpoint=parent/'checkpoint-2000.pt'
    assert sha(checkpoint)==result['checkpointSha256']=='1307f51a73a7229065820e06a0db667fbd54598bb31f1f13222cba630185e624'
    for name in ['training-sources.json','corpus.json','validation-before-training.json','corpus-summary.json']:
        shutil.copyfile(parent/name,root/name)
    shutil.copyfile(Path(old['heldoutCorpus']),root/'reused-voice-corpus.json')
    assert sha(root/'training-sources.json')==old['trainingSourcesSha256']
    history=('All120routine cases and the additional24speaker9017cases are REUSED development. '
        'Speaker9017remains excluded from training,but was evaluated in earlier experiments. '
        'Final-only evaluation is a timing guard,not a new blind holdout. No new voices/devices claimed.')
    scripts=Path(__file__).parent
    names=sorted(set(old['sourceSha256'])|{'prepare-erb-clean-si-ab.py','run-erb-clean-si-ab.py',
        'check-erb-clean-si-ab.py','erb_clean_si_contracts.py','test_erb_clean_si_contracts.py',
        'test_erb_clean_si.py','erb_lr_contracts.py','erb_fixed_learning.py'})
    markers=[str(root/n/'training-result.json')for n in ['control','clean-si-off']]
    comparison=parent/'evaluation-heldout-2000/evaluation-results.json'
    assert comparison.exists()
    plans=[];entries=[]
    for name,clean_weight in [('control',1.),('clean-si-off',0.)]:
        lr=2e-5
        branch=root/name;branch.mkdir();code=branch/'source';code.mkdir()
        for filename in ['training-sources.json','corpus.json','validation-before-training.json','corpus-summary.json']:
            shutil.copyfile(root/filename,branch/filename)
        for filename in names:shutil.copyfile(scripts/filename,code/filename)
        plan=copy.deepcopy(old)
        for key in ['preflightSha256','resourceChoiceSha256']:
            plan.pop(key,None)
        plan.update(seed=2026102505,warmStartCheckpoint=str(checkpoint),warmStartCheckpointSha256=sha(checkpoint),
            optimizerSteps=2000,phaseOptimizerUpdates=2000,snapshots=[500,2000],
            constantLearningRate=lr,siCleanWeight=clean_weight,optimizer=dict(kind='AdamW',state='fresh full-model optimizer',
                learningRate=lr,weightDecay=0,schedule='constant',gradientClip=3),
            sourceSha256={n:sha(code/n)for n in names},
            evaluationHistoryNote=history,
            heldoutCorpus=str(root/'reused-voice-corpus.json'),heldoutCorpusSha256=sha(root/'reused-voice-corpus.json'),
            heldoutFinalTrainingMarkers=markers,
            comparisonEvaluation=str(comparison),comparisonEvaluationSha256=sha(comparison),
            minimumFreeDiskBytes=3*1024**3,
            boundary='Only paired-clean SI weight differs(1versus0). Mixture SI retains the original valid-track '
                'denominator,no mixture upweighting. All five other losses retain clean-speech controls. '
                'Both start from full-model noise-normalized2000,BEFORE the32-mixture memorization run. '
                'LR2e-5,fresh AdamW,all1784358parameters,81.38h pool, '
                'same seed/sampler/24effective tracks/4s segments/variable0.05-6s histories and six losses. '
                +history+' No microphone,app change,automatic acceptance or physical-call certification.')
        save_json(branch/'plan-before-training.json',plan)
        plans.append(plan);entries.append(dict(name=name,root=str(branch),siCleanWeight=clean_weight,
            planSha256=sha(branch/'plan-before-training.json')))
    validate_clean_si_pair(*plans)
    corpus=json.loads((root/'reused-voice-corpus.json').read_text(encoding='utf-8'))
    ids=[]
    for group in ['fresh-keyboard24','hifitts-heldout24']:
        for family in ['mouse','keyboard']:
            for level in [-24,-42]:
                rows=sorted((r for r in corpus['cases']if r['evaluationGroup']==group and r['kind']=='mixture'
                    and r['family']==family and r['requestedSpeechRmsDbfs']==level),key=lambda r:r['id'])
                if rows:ids.append(rows[0]['id'])
    protocol=dict(branches=entries,optimizerUpdatesEach=2000,sourceSha256=sha(Path(__file__)),
        onlyPairedCleanSiWeightDiffers=True,warmStartCheckpointSha256=sha(checkpoint),
        corpusSha256=sha(root/'reused-voice-corpus.json'),matchedListeningIds=ids,
        comparisonEvaluation=str(comparison),comparisonEvaluationSha256=sha(comparison),
        parentEvaluation=str(comparison.parent),
        minimumFreeDiskBytes=3*1024**3,neuralStateStressSeconds=30,
        boundary=history,acceptedImprovement=False,productChanged=False)
    save_json(root/'clean-si-ab-plan-before-training.json',protocol)
    shutil.copyfile(scripts/'run-erb-clean-si-ab.py',root/'run-erb-clean-si-ab.py')
    (root/'experiment-summary.md').write_text('# SI-SDR на парной чистой дорожке\n\n'
        'Контроль SI-clean1 и вариант SI-clean0,по2000обновлений. LR2e-5 в обеих ветках. '
        'На смесях SI сохраняет прежний вес,пять других членов loss и их чистые контроли сохранены. '
        'Старт — большой прогон до теста на32смеси. Все остальные настройки и начальные '
        'состояния совпадают. Оценки на500и2000. '
        'Старые144сцены повторно используются как development,свежего blind holdout нет.\n\n'
        'Статус:clean-si-ab-status.json;результат после обеих веток:report.md иclean-si-ab-results.json. '
        'Данные и старые опыты сохранены. Новый каталог использует прозрачное NTFS-сжатие. '
        'Перед стадиями проверяется свободное место;автоматического удаления нет.\n',encoding='utf-8')
    print(json.dumps(dict(prepared=True,branches=entries,onlyPairedCleanSiWeightDiffers=True,speechHours=old['corpusSummary']['speechHours'])),flush=True)


if __name__=='__main__':main()
