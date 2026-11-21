"""Matched paired-clean SI1/0 controller;original quality criteria retained."""
import argparse
import json
from pathlib import Path
import shutil
import subprocess
import sys
import time

import numpy as np
import soundfile as sf
import torch

base=Path(__file__).parent
if not(base/'erb_expanded_training.py').exists():sys.path.insert(0,str(base/'control/source'))
from erb_expanded_training import save_json,sha
from erb_lr_contracts import tensor_tree_equal
from erb_clean_si_contracts import validate_clean_si_pair


def main():
    p=argparse.ArgumentParser();p.add_argument('output',type=Path);args=p.parse_args();root=args.output
    protocol=json.loads((root/'clean-si-ab-plan-before-training.json').read_text(encoding='utf-8'))
    entries=protocol['branches'];paths=[Path(e['root'])for e in entries]
    plans=[json.loads((b/'plan-before-training.json').read_text(encoding='utf-8'))for b in paths]
    validate_clean_si_pair(*plans)
    assert sha(Path(__file__))==sha(paths[0]/'source/run-erb-clean-si-ab.py')
    preflight=json.loads((root/'clean-si-preflight.json').read_text(encoding='utf-8'))
    assert preflight['passed']and preflight['parentSha256']==plans[0]['warmStartCheckpointSha256']
    assert preflight['sourceSha256']==plans[0]['sourceSha256']['check-erb-clean-si-ab.py']
    status=dict(stage='starting',complete=False,startedUnix=time.time(),productChanged=False)
    def space():
        assert shutil.disk_usage(root).free>=protocol['minimumFreeDiskBytes'],'Low disk space;all files retained'
    def stage(value,branch):
        status.update(stage=value,branch=branch);save_json(root/'clean-si-ab-status.json',status)
    try:
        for entry,branch in zip(entries,paths):
            space();assert sha(branch/'plan-before-training.json')==entry['planSha256']
            stage('training-development',entry['name'])
            with(root/(entry['name']+'-controller.log')).open('a',encoding='utf-8')as output:
                subprocess.run([sys.executable,str(branch/'source/run-expanded-study.py'),str(branch)],
                    stdout=output,stderr=subprocess.STDOUT,check=True)
        states=[torch.load(b/'checkpoint-2000.pt',map_location='cpu',weights_only=False)for b in paths]
        assert tensor_tree_equal(states[0]['sampler'],states[1]['sampler'])
        assert tensor_tree_equal(states[0]['torchRng'],states[1]['torchRng'])
        assert tensor_tree_equal(states[0]['cudaRng'],states[1]['cudaRng'])
        save_json(root/'sampler-equality.json',dict(exactlyEqual=True,torchRngExactlyEqual=True,
            cudaRngExactlyEqual=True,onlyPairedCleanSiWeightDiffers=True))
        del states
        for label in ['heldout','heldout-long-pause']:
            for entry,branch in zip(entries,paths):
                space();stage('reused-development-'+label,entry['name'])
                if not(branch/f'evaluation-{label}-2000/grouped-results.json').exists():
                    with(root/(entry['name']+'-'+label+'.log')).open('a',encoding='utf-8')as output:
                        subprocess.run([sys.executable,str(branch/'source/evaluate-expanded-checkpoint.py'),
                            str(branch),str(branch/'checkpoint-2000.pt'),'--corpus',str(root/'reused-voice-corpus.json'),
                            '--label',label],stdout=output,stderr=subprocess.STDOUT,check=True)
        results=[json.loads((b/'evaluation-heldout-2000/evaluation-results.json').read_text(encoding='utf-8'))for b in paths]
        grouped=[json.loads((b/'evaluation-heldout-2000/grouped-results.json').read_text(encoding='utf-8'))for b in paths]
        corpus=json.loads((root/'reused-voice-corpus.json').read_text(encoding='utf-8'))
        cases={r['id']:r for r in corpus['cases']}
        low={r['id']:r for r in results[0]['rows']['guarded']}
        previous=json.loads(Path(protocol['comparisonEvaluation']).read_text(encoding='utf-8'))
        assert sha(protocol['comparisonEvaluation'])==protocol['comparisonEvaluationSha256']
        parent={r['id']:r for r in previous['rows']['guarded']}
        groups={}
        for name in grouped[0]['groups']:
            rows=[r for r in results[1]['rows']['guarded']if r['kind']=='mixture'and cases[r['id']]['evaluationGroup']==name]
            paired=[r['eventErrorGainVsRawDb']-low[r['id']]['eventErrorGainVsRawDb']for r in rows]
            groups[name]=dict(controlRawEventMedianDb=grouped[0]['groups'][name]['eventErrorGainVsRawMedianDb'],
                changedRawEventMedianDb=grouped[1]['groups'][name]['eventErrorGainVsRawMedianDb'],
                pairedChangedVsControlMedianDb=float(np.median(paired)),pairedChangedVsControlP10Db=float(np.percentile(paired,10)),
                pairedControlVsStartMedianDb=float(np.median([low[r['id']]['eventErrorGainVsRawDb']-parent[r['id']]['eventErrorGainVsRawDb']for r in rows])),
                pairedChangedVsStartMedianDb=float(np.median([r['eventErrorGainVsRawDb']-parent[r['id']]['eventErrorGainVsRawDb']for r in rows])))
        stress={}
        for entry,branch,nominal in zip(entries,paths,results):
            prolonged=json.loads((branch/'evaluation-heldout-long-pause-2000/evaluation-results.json').read_text(encoding='utf-8'))
            before={r['id']:r for r in nominal['rows']['guarded']};stress[entry['name']]={}
            for name in groups:
                mix=[r for r in prolonged['rows']['guarded']if r['kind']=='mixture'and cases[r['id']]['evaluationGroup']==name]
                delta=[r['eventErrorGainVsRawDb']-before[r['id']]['eventErrorGainVsRawDb']for r in mix]
                stress[entry['name']][name]=dict(paired30sVsNominalEventMedianDb=float(np.median(delta)),
                    paired30sVsNominalEventP10Db=float(np.percentile(delta,10)))
        listen=root/'listening-clean-si-pairs';listen.mkdir(exist_ok=True);examples=[]
        for ident in protocol['matchedListeningIds']:
            scene=cases[ident];start=max(0,round(scene['activeStartSeconds']*48000)-12000);end=min(480000,start+216000)
            files=dict(raw=scene['input'],current=scene['baselineFile'],
                initial=str(Path(protocol['parentEvaluation'])/'guarded'/(ident+'.wav')),
                control=str(paths[0]/'evaluation-heldout-2000/guarded'/(ident+'.wav')),
                changed=str(paths[1]/'evaluation-heldout-2000/guarded'/(ident+'.wav')),reference=scene['target'])
            waves={k:sf.read(v,dtype='float64')[0][start:end]for k,v in files.items()}
            gain=min(.06/max(float(np.sqrt(np.mean(waves['reference']**2))),1e-9),
                .95/max(max(float(np.max(np.abs(v)))for v in waves.values()),1e-9))
            output={}
            for key,wave in waves.items():
                path=listen/(ident+'-'+key+'.wav');desired=(wave*gain).astype('float32')
                if path.exists():assert np.array_equal(sf.read(path,dtype='float32')[0],desired)
                else:sf.write(path,desired,48000,subtype='FLOAT')
                output[key]=str(path)
            examples.append(dict(id=ident,commonGain=gain,files=output,selection='IDs frozen before training'))
        assert sha(plans[0]['warmStartCheckpoint'])==plans[0]['warmStartCheckpointSha256']
        assert sha('D:/RuDiscord_test/client/smartnet-assets/smartnet-v54-clicks-v1.onnx')==plans[0]['baselineModelSha256']
        summary=dict(groups=groups,samplerStatesExactlyEqual=True,neuralOnly30sStress=stress,
            strictGates={entry['name']:{k:v['gates']for k,v in g['groups'].items()}for entry,g in zip(entries,grouped)},
            examples=examples,acceptedImprovement=False,productChanged=False,boundary=protocol['boundary'],
            sourceSha256=sha(Path(__file__)))
        save_json(root/'clean-si-ab-results.json',summary)
        lines=['# SI-SDR на парной чистой дорожке', '',
            'Все условия совпадают,кроме вклада SI-SDR от парных чистых дорожек:1→0. '
            'SI на смесях сохраняет исходный вес,другие пять потерь не меняются. '
            'LR2e-5,по2000обновлений,все1784358параметров. '
            'Финальные состояния выборки и RNG совпали точно.', '',
            '| Группа | Контроль против raw | Чистый SI0 против raw | Медиана парной разницы |',
            '|---|---:|---:|---:|']
        for name,r in groups.items():lines.append(f"| {name} | {r['controlRawEventMedianDb']:.3f} | {r['changedRawEventMedianDb']:.3f} | {r['pairedChangedVsControlMedianDb']:.3f} |")
        lines+=['','Все значения в дБ. Это полная ошибка речи и остаточного шума,не изолированное подавление кликов. '
            'Все144сцены повторно используются как development;голос9017 ранее оценивался. '
            'Результат не является новым blind holdout или физической проверкой.', '',
            'Строгие критерии сохранены в clean-si-ab-results.json и отчётах веток. '
            'Стресс30с прогревает только нейронное состояние;DSP/guard и shipping-база обычные. '
            'Сравнение стресса — каждый кандидат с собой,не сертификация звонка. Автоматического принятия нет.', '',
            'Аудиопримеры выбраны по ID до обучения,усиление общее для всех шести дорожек каждого набора.']
        for r in examples:lines.append('- '+r['id']+': '+' | '.join(f'[{k}]({v})'for k,v in r['files'].items()))
        (root/'report.md').write_text('\n'.join(lines)+'\n',encoding='utf-8')
        status.update(stage='complete',complete=True,finishedUnix=time.time(),acceptedImprovement=False)
    except Exception as error:
        status.update(stage='failed',error=repr(error),failedUnix=time.time());raise
    finally:save_json(root/'clean-si-ab-status.json',status)


if __name__=='__main__':main()
