"""Frozen offline model comparison on existing recordings;no training or uploads."""
from datetime import datetime,timezone
import hashlib
import json
from pathlib import Path
import secrets
import shutil
import sys
import time
from types import SimpleNamespace

import numpy as np
import soundfile as sf
import torch

from mossformer_reference import author_decoder,decode_padded
from real_audio_metrics import describe_output


ROOT=Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10/voice-pretrained-mossformer-reference-20261025')
BASE=ROOT.parent/'voice-real-recordings-clean-si-20261025'
CLIENT=Path('D:/RuDiscord_test/client')
def load(p):return json.loads(Path(p).read_text(encoding='utf-8'))
def sha(p):return hashlib.sha256(Path(p).read_bytes()).hexdigest()
def save(p,value):
    temporary=Path(str(p)+'.new');temporary.write_text(json.dumps(value,indent=2),encoding='utf-8');temporary.replace(p)


def prepare():
    assert not(ROOT/'reference-plan-before-inference.json').exists()
    provenance=load(ROOT/'download-provenance.json');preflight=load(ROOT/'preflight.json')
    assert preflight['passed']and preflight['weightsStrictlyLoaded']and preflight['zeroModelOutputExact']
    assert sha(provenance['weights']['path'])==provenance['weights']['sha256']==preflight['weightsSha256']
    previous=load(BASE/'plan-before-evaluation.json');baseline=load(BASE/'current-run.json')
    assert baseline['complete']and load(BASE/'study-status.json')['complete']
    assert sha(previous['currentModel'])==previous['currentModelSha256']
    recordings=[]
    for row in previous['recordings']:
        reference=next(v for v in baseline['rows']if v['id']==row['id'])
        assert sha(row['path'])==row['sha256']and sha(reference['path'])==reference['sha256']
        recordings.append(dict(row,currentFile=reference['path'],currentSha256=reference['sha256']))
    repo=Path(provenance['repository']);model_source=repo/'clearvoice/clearvoice/models/mossformer2_se'
    sources=list(model_source.glob('*.py'))+[repo/'clearvoice/clearvoice/models/__init__.py',
        repo/'clearvoice/clearvoice/utils/misc.py',repo/'clearvoice/clearvoice/utils/decode.py',
        repo/'clearvoice/clearvoice/dataloader/dataloader.py',repo/'LICENSE',
        ROOT/'feature-source/kaldi.py',ROOT/'feature-source/functional.py',ROOT/'feature-source/LICENSE']
    code=ROOT/'source';code.mkdir()
    local=['run-mossformer-reference.py','mossformer_reference.py','check-mossformer-reference.py','real_audio_metrics.py']
    for name in local:shutil.copyfile(Path(__file__).parent/name,code/name)
    key=dict(C='reference'if secrets.randbits(1)else'current')
    key['D']='current'if key['C']=='reference'else'reference'
    save(ROOT/'listener-key.json',dict(mapping=key,scope='same labels for all excerpts',
        warning='Do not print or reveal the key until both click audibility and speech quality have been rated.'))
    plan=dict(createdUtc=datetime.now(timezone.utc).isoformat(),recordings=recordings,
        upstream=provenance,preflightSha256=sha(ROOT/'preflight.json'),
        currentModel=previous['currentModel'],currentModelSha256=previous['currentModelSha256'],
        currentProfileScope=previous['boundary'],listeningIds=previous['listeningIds'],
        listeningStartSeconds=0,listeningSeconds=12,listenerKeySha256=sha(ROOT/'listener-key.json'),
        labelMappingScope='consistent across all four excerpts',seedPerFileBase=2026102510,
        modelConfig=dict(sampling_rate=48000,decode_window=4,one_time_decode_length=0,
            win_type='hamming',win_len=1920,win_inc=384,fft_len=1920,num_mels=60),
        sourceSha256={str(p):sha(p)for p in sources},codeSha256={name:sha(code/name)for name in local},
        torchVersion=torch.__version__,torchAudioBinaryLoaded=False,
        interfaceChanges=['Source-only official Torchaudio Kaldi/delta functions;no incompatible binary',
            'Select reviewed upstream functions without importing unrelated AV/IO dependencies',
            'Force author4s segmented profile;flush4s zeros and crop by original source sample count',
            'Use original float WAV directly;MossFormer2_SE48K official DataReader disables audio_norm',
            'Author internal32768scale is restored;no per-file peak/target loudness fitting'],
        role='known local recording regression,not an independent dataset',
        trainingPerformed=False,privateAudioUploaded=False,acceptedImprovement=False,productChanged=False,
        boundary='Reference is a55.26M-parameter pretrained noncausal/offline model with4s blocks. '
            'This does not establish live-call latency or CPU/browser suitability. Current baseline is '
            'the existing shipped neural stage/quiet guard,without pause VAD,captureAEC,codec/network. '
            'All16recordings are already used regression data with unknown earlier exposure. '
            'Blind C/D labels hide the model names for listening,not dataset exposure. '
            'Real simultaneous speech/noise lacks an isolated clean target;no separated-noise SDR claims.')
    save(ROOT/'reference-plan-before-inference.json',plan)
    (ROOT/'reference-output').mkdir()
    print(json.dumps(dict(prepared=True,recordings=len(recordings),parameters=preflight['parameters'],
        profile='offline4s',training=False,keyNotPrinted=True)),flush=True)


def verify(plan):
    assert sha(plan['upstream']['weights']['path'])==plan['upstream']['weights']['sha256']
    assert sha(plan['currentModel'])==plan['currentModelSha256']
    for path,digest in plan['sourceSha256'].items():assert sha(path)==digest,path
    for name,digest in plan['codeSha256'].items():assert sha(ROOT/'source'/name)==digest,name
    assert sha(ROOT/'listener-key.json')==plan['listenerKeySha256']
    assert torch.__version__==plan['torchVersion']


def write_listening(plan,rows):
    # This key is consumed only inside the renderer and is never printed.
    key=load(ROOT/'listener-key.json')['mapping']
    folder=ROOT/'listening-cd';folder.mkdir()
    examples=[]
    for ident in plan['listeningIds']:
        source=next(r for r in plan['recordings']if r['id']==ident)
        record=next(r for r in rows if r['id']==ident)
        raw,sr=sf.read(source['path'],dtype='float64');current,sr0=sf.read(source['currentFile'],dtype='float64')
        reference,sr1=sf.read(record['outputFile'],dtype='float64');assert sr==sr0==sr1==48000
        start=round(plan['listeningStartSeconds']*48000);end=min(len(raw),start+round(plan['listeningSeconds']*48000))
        tracks=dict(raw=raw[start:end],current=current[start:end],reference=reference[start:end])
        gain=min(.06/max(float(np.sqrt(np.mean(tracks['raw']**2))),1e-9),
            .95/max(max(float(np.max(np.abs(v)))for v in tracks.values()),1e-9))
        files={}
        for label,name in dict(raw='raw',**key).items():
            path=folder/(ident+'-'+label+'.wav');sf.write(path,tracks[name]*gain,48000,subtype='FLOAT');files[label]=str(path)
        examples.append(dict(id=ident,sourceFile=Path(source['path']).name,commonGain=gain,
            seconds=(end-start)/48000,files=files))
    return examples


def report(plan,rows,examples):
    lines=['# Новый подход: готовая офлайновая модель', '',
        'Сравниваются текущая нейростадия SmartNet и опубликованная MossFormer2_SE_48K '
        '(55262170параметров). Это готовые веса без дообучения. Все16сохранённых записей '
        'используются как regression;новый независимый final-набор не открывался.', '',
        'MossFormer использует4с блоки и будущий контекст. В приложение модель не встроена: '
        'качество этого эталона и возможность потока с малой задержкой — разные вопросы. '
        'Текущий SmartNet представлен нейронной стадией с quiet guard,без pause VAD,AEC, '
        'дополнительногоClickSuppressor,leveler,comfort,кодека/сети.', '',
        'Вычисления локальные,личные записи не использованы в обучении и не загружались в сеть. '
        'Исходные float WAV прочитаны напрямую. Аудио не подгонялось к target по громкости/сдвигу: '
        'внутренний масштаб32768восстановлен,для хвоста добавлены4с нуля с обрезкой по исходным отсчётам. '
        'Проверка с единичной маской сохранила начало/конец и длину,настоящий нулевой вход остаётся нулём.', '',
        '## Прослушивание C/D','',
        'Буквы C/D соответствуют одним и тем же версиям во всех четырёх примерах. '
        'Названия скрыты до оценки щелчков И сохранности речи. Это слепые метки для прослушивания, '
        'а не доказательство независимости самих записей. Усиление в каждом наборе общее.']
    for e in examples:
        lines+=['','### '+e['sourceFile'],'',f"Первые{e['seconds']:.0f}с;общий gain{e['commonGain']:.3f}.", '',
            f"Исходник: ![raw]({e['files']['raw']})",'',f"C: ![C]({e['files']['C']})",'',f"D: ![D]({e['files']['D']})"]
    lines+=['','## Полные файлы','', '| Запись | SmartNet | Готовая модель |','|---|---|---|']
    for source,row in zip(plan['recordings'],rows):
        lines.append(f"| {Path(source['path']).name} | [WAV]({source['currentFile']}) | [WAV]({row['outputFile']}) |")
    lines+=['','RMS,пики,проекция на raw и отличие от raw в reference-results.json — '
        'описательные величины. На совместных записях они не измеряют отдельно шум или качество речи. '
        'Приёмки и изменений модели приложения нет;оценка слушателем ожидается.']
    (ROOT/'listening-report.md').write_text('\n'.join(lines)+'\n',encoding='utf-8')


def run():
    plan=load(ROOT/'reference-plan-before-inference.json');verify(plan)
    assert not(ROOT/'reference-results.json').exists(),'Completed comparisons are immutable'
    status=dict(stage='initializing',complete=False,startedUnix=time.time(),training=False,productChanged=False)
    save(ROOT/'study-status.json',status)
    try:
        repo=Path(plan['upstream']['repository'])
        sys.path.insert(0,str(ROOT/'optional-runtime'));sys.path.insert(0,str(repo/'clearvoice/clearvoice'))
        torch.set_num_threads(2);torch.backends.cuda.matmul.allow_tf32=False;torch.backends.cudnn.allow_tf32=False
        decoder,_=author_decoder(ROOT,repo)
        from models.mossformer2_se.mossformer2_se_wrapper import TestNet
        model=TestNet();state=torch.load(plan['upstream']['weights']['path'],map_location='cpu',weights_only=True)
        model.load_state_dict(state,strict=True);model.eval().requires_grad_(False);model.cuda()
        assert sum(p.numel()for p in model.parameters())==55262170
        args=SimpleNamespace(**plan['modelConfig']);rows=[]
        for i,record in enumerate(plan['recordings']):
            assert sha(record['path'])==record['sha256']and sha(record['currentFile'])==record['currentSha256']
            audio,rate=sf.read(record['path'],dtype='float32');assert rate==48000 and audio.shape==(record['samples'],)
            torch.manual_seed(plan['seedPerFileBase']+i);torch.cuda.reset_peak_memory_stats();start=time.perf_counter()
            output=decode_padded(model,decoder,args,audio,torch.device('cuda'))
            seconds=time.perf_counter()-start
            path=ROOT/'reference-output'/(record['id']+'.wav');sf.write(path,output,48000,subtype='FLOAT')
            current,sr=sf.read(record['currentFile'],dtype='float32');assert sr==48000 and current.shape==audio.shape
            rows.append(dict(id=record['id'],outputFile=str(path),sha256=sha(path),computeSeconds=seconds,
                gpuPeakAllocatedBytes=torch.cuda.max_memory_allocated(),
                currentStats=describe_output(audio,current),referenceStats=describe_output(audio,output)))
            status.update(stage='inference',done=len(rows),total=len(plan['recordings']))
            save(ROOT/'study-status.json',status);save(ROOT/'inference-progress.json',dict(rows=rows))
            print(json.dumps(dict(done=len(rows),total=len(plan['recordings']),computeSeconds=seconds)),flush=True)
        verify(plan);examples=write_listening(plan,rows)
        save(ROOT/'reference-results.json',dict(rows=rows,examples=examples,humanListeningPending=True,
            training=False,productChanged=False,acceptedImprovement=False,boundary=plan['boundary']))
        save(ROOT/'listener-ratings.json',dict(entries=[],keyCanBeRevealed=False,
            instruction='Record BOTH noise and speech ratings before unblinding. Do not print listener-key.json.'))
        report(plan,rows,examples)
        status.update(stage='complete',complete=True,finishedUnix=time.time(),humanListeningPending=True)
        print(json.dumps(dict(complete=True,recordings=len(rows),keyNotPrinted=True)),flush=True)
    except Exception as error:
        status.update(stage='failed',error=repr(error),failedUnix=time.time());raise
    finally:save(ROOT/'study-status.json',status)


if __name__=='__main__':
    if sys.argv[1]=='prepare':prepare()
    elif sys.argv[1]=='run':run()
    else:raise ValueError('Use prepare/run')
