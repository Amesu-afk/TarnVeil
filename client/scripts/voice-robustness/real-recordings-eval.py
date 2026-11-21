"""Local-only neural-stage regression on16 existing microphone recordings."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import re
import shutil
import subprocess
import sys
import time

import numpy as np
import soundfile as sf
import torch

from erb_expanded_training import compact_history,make_model,save_json,sha
from click_peak_loss import fine_synthesize
from real_audio_metrics import describe_output


CLIENT=Path('D:/RuDiscord_test/client')


def load(path):return json.loads(Path(path).read_text(encoding='utf-8'))


def prepare(study,root):
    assert not root.exists(),'Do not overwrite an evaluation'
    assert load(study/'clean-si-ab-status.json')['complete']
    result=load(study/'clean-si-off/training-result.json')
    candidate=study/'clean-si-off/checkpoint-2000.pt'
    assert result['complete']and sha(candidate)==result['checkpointSha256']
    old=load(study/'clean-si-off/plan-before-training.json')
    policy_path=study.parent/'voice-evaluation-protocol-20261025/real-recordings-regression.json'
    original=load(policy_path);assert original['trainingAllowed']is False
    recordings=[]
    categories={'01':'noise-mouse','02':'noise-keyboard','03':'speech-quiet','04':'speech-normal',
                '05':'plosive-control','06':'speech-plus-mouse','07':'speech-plus-keyboard','08':'ambient-silence'}
    for i,record in enumerate(original['files']):
        assert sha(record['path'])==record['sha256']
        info=sf.info(record['path']);assert info.samplerate==48000 and info.channels==1
        recordings.append(dict(record,id=f'real-{i:02d}',samples=info.frames,
            categoryByFilename=categories[Path(record['path']).name[:2]],semanticContentReviewed=False))
    assert len(recordings)==16
    source=CLIENT/'src/lib/audio/smartnet.ts'
    text=source.read_text(encoding='utf-8')
    profile=re.search(r"quietProtection:\s*'([^']+)'",text.split('export function smartNetOptionsForAudioProcessing')[1].split('export async function')[0])[1]
    assert profile in ['protect12-v1','protect12-bounded-v1']
    dsp=CLIENT/'src/lib/audio/smartnetDsp.ts';guard=CLIENT/'src/lib/audio/smartnetQuietProtection.ts'
    model=CLIENT/'smartnet-assets/smartnet-v54-clicks-v1.onnx'
    assert sha(model)==old['baselineModelSha256']
    scripts=Path(__file__).parent
    root.mkdir();code=root/'source';code.mkdir()
    names=['real-recordings-eval.py','real-recordings-grid.mjs','real_audio_metrics.py',
        'test_real_audio_metrics.py','erb_expanded_training.py','erb_recipe_losses.py','erb_core_model.py',
        'erb_banded_crn.py','erb_phase_context_model.py','click_peak_loss.py']
    for name in names:shutil.copyfile(scripts/name,code/name)
    for name,path in [('smartnet-offline.mjs',CLIENT/'scripts/smartnet-offline.mjs'),
                      ('smartnet-offline-options.mjs',CLIENT/'scripts/smartnet-offline-options.mjs'),
                      ('wav.mjs',CLIENT/'scripts/wav.mjs')]:shutil.copyfile(path,code/name)
    ids=[]
    for filename in ['06-вместе-мышь.wav','07-вместе-клавиатура.wav','03-речь-тихо.wav','05-плозивы.wav']:
        ids.append(next(r['id']for r in recordings if Path(r['path']).name==filename))
    plan=dict(recordings=recordings,candidateCheckpoint=str(candidate),candidateCheckpointSha256=sha(candidate),
        modelKind='erb-phase-context',phaseAdapterOnly=False,currentModel=str(model),currentModelSha256=sha(model),
        dspSha256=sha(dsp),guardSha256=sha(guard),policySha256=sha(source),quietProfile=profile,
        node=shutil.which('node'),baselineScript=str(CLIENT/'scripts/smartnet-offline.mjs'),
        baselineScriptSha256=sha(CLIENT/'scripts/smartnet-offline.mjs'),
        nodeGridScript=str(scripts/'real-recordings-grid.mjs'),nodeGridScriptSha256=sha(scripts/'real-recordings-grid.mjs'),
        codeSha256={p.name:sha(p)for p in code.iterdir()},streamFrames=50,
        streamingParity=dict(pcmMaxAbsoluteTolerance=2e-6,pcmRelativeRmsTolerance=1e-5,checkedFrames=400),
        listeningIds=ids,listeningStartSeconds=0,listeningSeconds=12,listeningSeed=2026102507,
        sourcePolicySha256=sha(policy_path),trainingAllowed=False,acceptedImprovement=False,
        boundary='Existing local recordings,earlier exposure unknown,REGRESSION ONLY. No training or upload. '
            'Current means shipped neural stage with production quiet guard,not complete Smart mode: '
            'pauseSuppression/Silero VAD,extra ClickSuppressor,capture AEC,post-leveler,comfort noise, '
            'Worklet scheduling,codec and network are absent. Candidate uses native Torch inference plus '
            'the same actual client DSP/quiet guard. No isolated clean reference for simultaneous speech+clicks; '
            'no separated-noise or SI-SDR claims. Blind A/B labels hide versions from the listener, '
            'but do NOT turn these recordings into a fresh dataset. Human listening still required.')
    save_json(root/'plan-before-evaluation.json',plan)
    for name in ['current','candidate-spectra']:(root/name).mkdir()
    print(json.dumps(dict(prepared=True,recordings=16,minutes=sum(r['seconds']for r in recordings)/60,
        quietProfile=profile,candidateSha256=plan['candidateCheckpointSha256'],trainingAllowed=False)),flush=True)


def verify(root):
    plan=load(root/'plan-before-evaluation.json')
    for name,digest in plan['codeSha256'].items():assert sha(root/'source'/name)==digest,name
    for path,key in [(plan['candidateCheckpoint'],'candidateCheckpointSha256'),(plan['currentModel'],'currentModelSha256'),
                     (plan['baselineScript'],'baselineScriptSha256'),(plan['nodeGridScript'],'nodeGridScriptSha256')]:
        assert sha(path)==plan[key],path
    assert sha(CLIENT/'src/lib/audio/smartnetDsp.ts')==plan['dspSha256']
    assert sha(CLIENT/'src/lib/audio/smartnetQuietProtection.ts')==plan['guardSha256']
    assert sha(CLIENT/'src/lib/audio/smartnet.ts')==plan['policySha256']
    return plan


def stream(model,x,frames):
    state=None;parts=[]
    for at in range(0,x.shape[1],frames):
        y,state=model(x[:,at:at+frames],state);state=compact_history(state);parts.append(y.cpu().numpy())
    return np.concatenate(parts,axis=1)


def predict(root):
    plan=verify(root);frames=load(root/'frame-run.json');assert frames['complete']
    torch.set_num_threads(2);torch.backends.cuda.matmul.allow_tf32=False;torch.backends.cudnn.allow_tf32=False
    model=make_model(plan).cuda().eval()
    model.load_state_dict(torch.load(plan['candidateCheckpoint'],map_location='cpu',weights_only=False)['state'])
    rows=[];parity=None
    with torch.no_grad():
        for i,record in enumerate(frames['rows']):
            assert sha(record['path'])==record['sha256']
            raw=np.fromfile(record['path'],dtype='float32').reshape(record['frames'],257,2)
            x=torch.tensor(raw[None],device='cuda')
            if i==0:
                probe=x[:,:plan['streamingParity']['checkedFrames']]
                whole=model(probe)[0];split=torch.tensor(stream(model,probe,plan['streamFrames']),device='cuda')
                a=fine_synthesize(whole);b=fine_synthesize(split);delta=(a-b).double()
                maximum=float(delta.abs().max());relative=float(torch.sqrt(delta.square().sum()/a.double().square().sum().clamp_min(1e-30)))
                parity=dict(pcmMaxAbsoluteDifference=maximum,pcmRelativeRmsDifference=relative)
                save_json(root/'candidate-streaming-parity.json',parity)
                assert maximum<=plan['streamingParity']['pcmMaxAbsoluteTolerance']
                assert relative<=plan['streamingParity']['pcmRelativeRmsTolerance']
                del whole,split,a,b,probe,delta
            y=stream(model,x,plan['streamFrames'])[0];assert y.shape==raw.shape and np.isfinite(y).all()
            path=root/'candidate-spectra'/(record['id']+'.f32');temporary=path.with_suffix('.f32.new')
            y.astype('float32').tofile(temporary);temporary.replace(path)
            rows.append(dict(id=record['id'],path=str(path),sha256=sha(path),frames=record['frames']))
            save_json(root/'candidate-progress.json',dict(complete=len(rows)==len(frames['rows']),done=len(rows),total=len(frames['rows'])))
            print(json.dumps(dict(stage='candidate',done=len(rows),total=len(frames['rows']))),flush=True)
            del x,y
    save_json(root/'candidate-prediction-run.json',dict(complete=True,rows=rows,streamingParity=parity,
        checkpointSha256=plan['candidateCheckpointSha256']))


def current(root,plan):
    rows=[]
    for record in plan['recordings']:
        output=root/'current'/(record['id']+'.wav')
        run=subprocess.run([plan['node'],'--experimental-transform-types','--no-warnings',plan['baselineScript'],
            record['path'],str(output),'--profile','production'],capture_output=True,text=True,encoding='utf-8')
        (root/'current'/(record['id']+'.stderr.log')).write_text(run.stderr,encoding='utf-8')
        assert run.returncode==0,run.stderr
        metadata=json.loads(run.stdout)
        assert metadata['profile']=='production'and metadata['quietProtection']==plan['quietProfile']
        assert metadata['outputAligned']and metadata['synthesisDelaySamples']==304
        assert metadata['inputSamples']==record['samples']==metadata['отсчётов']
        assert metadata['hashes']['input']==record['sha256']and metadata['hashes']['model']==plan['currentModelSha256']
        save_json(root/'current'/(record['id']+'.runtime.json'),metadata)
        rows.append(dict(id=record['id'],path=str(output),sha256=sha(output)))
        save_json(root/'current-progress.json',dict(complete=len(rows)==len(plan['recordings']),done=len(rows),total=len(plan['recordings'])))
        print(json.dumps(dict(stage='current',done=len(rows),total=len(plan['recordings']))),flush=True)
    save_json(root/'current-run.json',dict(complete=True,rows=rows,neuralStageOnly=True,pauseSuppressionApplied=False))


def report(root,plan):
    current_run=load(root/'current-run.json');candidate_run=load(root/'candidate-render-run.json')
    assert current_run['complete']and candidate_run['complete']
    rows=[];signals={}
    for record in plan['recordings']:
        assert sha(record['path'])==record['sha256']
        raw,rate=sf.read(record['path'],dtype='float32');assert rate==48000 and raw.shape==(record['samples'],)
        waves={'raw':raw};metrics={}
        for name,run in [('current',current_run),('candidate',candidate_run)]:
            row=next(v for v in run['rows']if v['id']==record['id']);assert sha(row['path'])==row['sha256']
            y,sr=sf.read(row['path'],dtype='float32');assert sr==48000 and y.shape==raw.shape
            waves[name]=y;metrics[name]=describe_output(raw,y)
        rows.append(dict(id=record['id'],sourceFile=Path(record['path']).name,categoryByFilename=record['categoryByFilename'],
            semanticContentReviewed=False,metrics=metrics))
        signals[record['id']]=waves
    blind=root/'listening-ab';blind.mkdir();rng=np.random.default_rng(plan['listeningSeed'])
    assignments=[False,False,True,True];rng.shuffle(assignments);examples=[];key=[]
    for ident,flip in zip(plan['listeningIds'],assignments):
        source=next(r for r in plan['recordings']if r['id']==ident)
        start=round(plan['listeningStartSeconds']*48000);end=min(source['samples'],start+round(plan['listeningSeconds']*48000))
        waves={k:v[start:end]for k,v in signals[ident].items()}
        gain=min(.06/max(float(np.sqrt(np.mean(waves['raw'].astype('float64')**2))),1e-9),
            .95/max(max(float(np.max(np.abs(v)))for v in waves.values()),1e-9))
        order={'raw':'raw','A':'candidate'if flip else'current','B':'current'if flip else'candidate'}
        files={}
        for label,name in order.items():
            path=blind/(ident+'-'+label+'.wav');sf.write(path,waves[name]*gain,48000,subtype='FLOAT');files[label]=str(path)
        examples.append(dict(id=ident,sourceFile=Path(source['path']).name,seconds=(end-start)/48000,
            commonGain=gain,files=files));key.append(dict(id=ident,A=order['A'],B=order['B']))
    save_json(root/'listening-key.json',dict(mapping=key,doNotReadBeforeRating=True))
    save_json(root/'real-recording-results.json',dict(rows=rows,examples=examples,humanListeningPending=True,
        acceptedImprovement=False,productChanged=False,boundary=plan['boundary']))
    lines=['# Микрофонные записи: сравнение A/B', '',
        '16 ранее сохранённых записей,около9,4минуты. Это regression,не новый независимый final. '
        'Использованы текущая нейростадия SmartNet и исследовательский кандидат clean-si-off2000. '
        'Целевой чистой речи для совместных записей нет:полное подавление кликов здесь числомSI-SDR не оценивается.', '',
        'В этом сравнении есть фактические клиентские STFT,quiet guard и синтез. Нет pauseSuppression/Silero '
        'VAD,дополнительногоClickSuppressor,captureAEC,leveler,comfort,кодека,сети и настоящего Worklet scheduling. '
        'Это проверка нейронной стадии,не всей цепочки звонка. Исходники записей не менялись, '
        'записи здесь используются только для локальной оценки. Дообучения или отправки голоса в сеть нет.', '',
        'A/B скрывают версию от слушателя;в каждом наборе одна временная область и общий gain. '
        'Громкость междуA/B не нормировалась раздельно. Буквы могут обозначать разные версии в разных '
        'фрагментах:сообщайте оценку с названием записи. Оцените отдельно остаточные клики, '
        'ясность речи и тихие согласные/начала/окончания слов. Ключ не открывайте до ответа.', '',
        '## Примеры для прослушивания','']
    for e in examples:
        lines+=['### '+e['sourceFile'], '',f"Первые{e['seconds']:.1f}с,общий gain{e['commonGain']:.3f}.", '',
            f"Исходник: ![raw]({e['files']['raw']})",'',f"A: ![A]({e['files']['A']})",'',f"B: ![B]({e['files']['B']})",'']
    lines+=['## Полные записи','', '| Запись | Текущая нейростадия | Кандидат |','|---|---|---|']
    for r in plan['recordings']:
        lines.append(f"| {Path(r['path']).name} | [WAV]({root/'current'/(r['id']+'.wav')}) | [WAV]({root/'candidate'/(r['id']+'.wav')}) |")
    lines+=['','В real-recording-results.json сохранены только описательные уровни,RMS,пики,проекции '
        'и отличие от исходника. Более тихий выход сам по себе не означает лучшее качество. '
        'Семантика классов взята из названий файлов и требует прослушивания. Текущий A/B на144сценах '
        'не прошёл все строгие критерии;приёмки или замены модели приложения нет.']
    (root/'listening-report.md').write_text('\n'.join(lines)+'\n',encoding='utf-8')


def run(root):
    plan=verify(root)
    assert not(root/'real-recording-results.json').exists(),'Completed evaluations are immutable;use a new output for another run'
    status=dict(stage='frames',complete=False,startedUnix=time.time(),productChanged=False)
    save_json(root/'study-status.json',status)
    try:
        if not(root/'frame-run.json').exists():
            subprocess.run([plan['node'],'--experimental-transform-types','--no-warnings',plan['nodeGridScript'],'frames',str(root)],check=True)
        else:
            for row in load(root/'frame-run.json')['rows']:assert sha(row['path'])==row['sha256']
        status['stage']='current-and-candidate';save_json(root/'study-status.json',status)
        with ThreadPoolExecutor(max_workers=2)as pool:
            def existing_current():
                if not(root/'current-run.json').exists():return current(root,plan)
                for row in load(root/'current-run.json')['rows']:assert sha(row['path'])==row['sha256']
            a=pool.submit(existing_current)
            def child():
                if(root/'candidate-prediction-run.json').exists():
                    for row in load(root/'candidate-prediction-run.json')['rows']:assert sha(row['path'])==row['sha256']
                    return
                with(root/'candidate-worker.log').open('w',encoding='utf-8')as output:
                    subprocess.run([sys.executable,str(root/'source/real-recordings-eval.py'),'predict',str(root)],
                        stdout=output,stderr=subprocess.STDOUT,check=True)
            b=pool.submit(child);a.result();b.result()
        status['stage']='candidate-render';save_json(root/'study-status.json',status)
        subprocess.run([plan['node'],'--experimental-transform-types','--no-warnings',plan['nodeGridScript'],'render',str(root)],check=True)
        status['stage']='report';save_json(root/'study-status.json',status)
        verify(root);report(root,plan)
        status.update(stage='complete',complete=True,finishedUnix=time.time(),humanListeningPending=True)
    except Exception as error:
        status.update(stage='failed',error=repr(error),failedUnix=time.time());raise
    finally:save_json(root/'study-status.json',status)


if __name__=='__main__':
    p=argparse.ArgumentParser();p.add_argument('mode',choices=['prepare','run','predict']);p.add_argument('first',type=Path);p.add_argument('second',type=Path,nargs='?')
    args=p.parse_args()
    if args.mode=='prepare':prepare(args.first,args.second)
    elif args.mode=='run':run(args.first)
    else:predict(args.first)
