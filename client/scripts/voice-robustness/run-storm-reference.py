"""Finite pretrained StoRM screen, four existing recording excerpts, no training."""
import argparse
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import secrets
import shutil
import sys
import time

import numpy as np
import soundfile as sf
import torch

from storm_reference import COMMIT, bandlimit, enhance, load_model, resample
from real_audio_metrics import describe_output


def sha(p):
    with Path(p).open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def load(p):
    return json.loads(Path(p).read_text(encoding='utf-8'))


def save(p, value):
    Path(p).write_text(json.dumps(value, indent=2, ensure_ascii=False)+'\n', encoding='utf-8')


def preflight(root):
    torch.set_num_threads(2)
    torch.backends.cuda.matmul.allow_tf32 = False
    torch.backends.cudnn.allow_tf32 = False
    model, metadata, op = load_model(root/'vendor/storm', root/'downloads/storm-voicebank-demand.ckpt')
    # STFT, power compression, inverse and explicit length must preserve edges.
    checks = []
    for length in [12347, 16000, 208001]:
        generator = torch.Generator().manual_seed(length)
        x = torch.randn(1, length, generator=generator, device='cpu').cuda()*.01
        x[0, 0] = .25
        x[0, -1] = -.25
        with torch.inference_mode():
            y = model.to_audio(model._forward_transform(model._stft(x)), length)
        error = float((y-x).abs().max())
        assert y.shape == x.shape and error < 1e-6, (length, error)
        checks.append(dict(samples=length, maxAbsoluteError=error))
    # Validate selected native FIR against an independent zero-insert + conv2d.
    rng = np.random.default_rng(20261026)
    largest = 0.
    for up, down, pad in [(1, 1, (1, 1)), (2, 1, (1, 2)), (1, 2, (2, 1)),
                          (2, 1, (-1, 2))]:
        x = torch.from_numpy(rng.normal(size=(2, 3, 9, 11)).astype('float32'))
        k = torch.tensor([1., 3., 3., 1.]); k = k[:, None]*k[None, :]/64
        a = op.upfirdn2d(x, k, up=up, down=down, pad=pad)
        inserted = torch.zeros(2, 3, 9*up, 11*up)
        inserted[:, :, ::up, ::up] = x
        p0, p1 = pad
        padded = torch.nn.functional.pad(inserted, (max(p0, 0), max(p1, 0))*2)
        if p0 < 0:
            padded = padded[:, :, -p0:, -p0:]
        if p1 < 0:
            padded = padded[:, :, :p1, :p1]
        b = torch.nn.functional.conv2d(padded, torch.flip(k, [0, 1])[None, None].repeat(3, 1, 1, 1), groups=3)
        b = b[:, :, ::down, ::down]
        c = op.upfirdn2d(x.cuda(), k.cuda(), up=up, down=down, pad=pad).cpu()
        error = max(float((a-b).abs().max()), float((a-c).abs().max()))
        assert a.shape == b.shape == c.shape and error < 2e-6
        largest = max(largest, error)
    # Fixed-clock resampling preserves impulse position, length, and zero.
    x = np.zeros(48003, dtype='float32'); x[12000] = 1
    impulse = bandlimit(x)
    assert impulse.shape == x.shape and np.argmax(abs(impulse)) == 12000
    assert not np.count_nonzero(bandlimit(np.zeros_like(x)))
    options = dict(sampler_type='pc', predictor='reverse_diffusion', corrector='ald',
                   N=50, corrector_steps=1, snr=.5)
    zero = enhance(model, np.zeros(48000, dtype='float32'), 2026102601, options)
    assert not np.count_nonzero(zero)
    start = time.perf_counter()
    noise = rng.normal(0, .001, 48000).astype('float32')
    actual = enhance(model, noise, 2026102601, options)
    assert actual.shape == noise.shape and np.isfinite(actual).all()
    result = dict(metadata, complete=True, stftRoundtrips=checks,
        firMaxError=largest, resamplingImpulseAlignment=True, zeroWrapperBypass=True,
        actualNoiseOutputFinite=True, actualNoiseSeconds=time.perf_counter()-start,
        actualNoisePeak=float(np.max(abs(actual))), options=options,
        caveat='Math/execution checks only;no speech quality acceptance.')
    save(root/'preflight.json', result)
    print(json.dumps(result), flush=True)


def prepare(root):
    assert not (root/'plan-before-inference.json').exists()
    parent = root.parent/'voice-pretrained-mossformer-reference-20261025'
    old = load(parent/'reference-plan-before-inference.json')
    pre = load(root/'preflight.json'); assert pre['complete']
    provenance = load(root/'download-provenance.json')
    assert sha(provenance['path']) == provenance['sha256']
    assert sha(old['currentModel']) == old['currentModelSha256']
    ids = ['real-11', 'real-13', 'real-07', 'real-09']
    rows = [next(r for r in old['recordings'] if r['id'] == ident) for ident in ids]
    for r in rows:
        assert sha(r['path']) == r['sha256'] and sha(r['currentFile']) == r['currentSha256']
    source = root/'source'; source.mkdir()
    for name in ['storm_reference.py', 'run-storm-reference.py', 'real_audio_metrics.py']:
        shutil.copyfile(Path(__file__).parent/name, source/name)
    mapping = dict(E='reference' if secrets.randbits(1) else 'current16')
    mapping['F'] = 'current16' if mapping['E'] == 'reference' else 'reference'
    save(root/'listener-key.json', dict(mapping=mapping, scope='Same E/F mapping for all four clips',
        instruction='Do not print/read before BOTH click audibility and speech quality ratings.'))
    files = [p for p in (root/'vendor/storm').rglob('*') if p.is_file() and '.git' not in p.parts]
    plan = dict(createdUtc=datetime.now(timezone.utc).isoformat(), codeCommit=COMMIT,
        checkpoint=provenance, preflightSha256=sha(root/'preflight.json'),
        currentModel=old['currentModel'], currentModelSha256=old['currentModelSha256'],
        recordings=rows, excerptStartSeconds=0, excerptSeconds=12, rightContextSeconds=1,
        seedBase=2026102602, options=pre['options'], torchVersion=torch.__version__,
        listenerKeySha256=sha(root/'listener-key.json'),
        sourceHashes={str(p):sha(p) for p in files},
        adapterHashes={p.name:sha(p) for p in source.iterdir()},
        training=False, privateAudioUploaded=False, productChanged=False,
        boundary='Four reused recordings,12s first excerpt with1s right context;noncausal offline '
            'reference,not full recordings or a fresh independent final pack. '
            'StoRM is16kHz;primary E/F comparison bandlimits current SmartNet with the SAME '
            '48->16->48kHz scipy polyphase path. Raw-bandlimited and original48kHz current '
            'controls are retained. Official peak normalization is undone by author code; '
            'no output loudness fitting. Shared playback gain and common10ms edge fades. '
            'Current baseline is shipped neural stage plus quiet guard,without pauseVAD,AEC, '
            'click DSP,codec/network. No claim of isolated click attenuation from mixtures.')
    save(root/'plan-before-inference.json', plan)
    print(json.dumps(dict(prepared=True,recordings=len(rows),labels='E/F',keyNotPrinted=True)),flush=True)


def verify(root, plan):
    assert sha(plan['checkpoint']['path']) == plan['checkpoint']['sha256']
    assert sha(plan['currentModel']) == plan['currentModelSha256']
    assert sha(root/'preflight.json') == plan['preflightSha256']
    assert sha(root/'listener-key.json') == plan['listenerKeySha256']
    for path, digest in plan['sourceHashes'].items(): assert sha(path) == digest, path
    for name, digest in plan['adapterHashes'].items(): assert sha(root/'source'/name) == digest, name
    assert torch.__version__ == plan['torchVersion']


def run(root):
    plan = load(root/'plan-before-inference.json'); verify(root,plan)
    assert not (root/'results.json').exists(), 'Completed results are immutable'
    status = dict(stage='initializing',complete=False,training=False,productChanged=False)
    save(root/'study-status.json',status)
    try:
        torch.set_num_threads(2)
        torch.backends.cuda.matmul.allow_tf32=False;torch.backends.cudnn.allow_tf32=False
        model,metadata,_=load_model(root/'vendor/storm',plan['checkpoint']['path'])
        output=root/'outputs';output.mkdir()
        listening=root/'listening';listening.mkdir()
        # The renderer consumes the key;it is never emitted in logs or results.
        key=load(root/'listener-key.json')['mapping'];rows=[]
        for i,record in enumerate(plan['recordings']):
            assert sha(record['path'])==record['sha256'] and sha(record['currentFile'])==record['currentSha256']
            n=round(plan['excerptSeconds']*48000);context=round(plan['rightContextSeconds']*48000)
            raw,sr=sf.read(record['path'],frames=n+context,dtype='float32')
            current,sr0=sf.read(record['currentFile'],frames=n+context,dtype='float32')
            assert sr==sr0==48000 and len(raw)==len(current)==n+context
            torch.cuda.reset_peak_memory_stats();start=time.perf_counter()
            reference=enhance(model,raw,plan['seedBase']+i,plan['options'])[:n]
            seconds=time.perf_counter()-start
            tracks=dict(raw=raw[:n],raw16=bandlimit(raw)[:n],current48=current[:n],
                        current16=bandlimit(current)[:n],reference=reference)
            peak=max(float(np.max(abs(v)))for v in tracks.values())
            gain=min(.06/max(float(np.sqrt(np.mean(tracks['raw']**2))),1e-9),.95/max(peak,1e-9))
            files={}
            for name,audio in tracks.items():
                p=output/f"{record['id']}-{name}.wav";sf.write(p,audio,48000,subtype='FLOAT')
                files[name]=str(p)
            fade=np.ones(n,dtype='float32');fade[:480]=np.linspace(0,1,480);fade[-480:]=np.linspace(1,0,480)
            clips={}
            for label,name in dict(raw='raw',raw16='raw16',current48='current48',**key).items():
                p=listening/f"{record['id']}-{label}.wav";sf.write(p,tracks[name]*gain*fade,48000,subtype='FLOAT')
                clips[label]=str(p)
            row=dict(id=record['id'],sourceName=Path(record['path']).name,seconds=n/48000,
                computeSeconds=seconds,gpuPeakAllocatedBytes=torch.cuda.max_memory_allocated(),
                commonGain=gain,files=files,clips=clips,
                fileSha256={name:sha(path)for name,path in files.items()},
                clipSha256={name:sha(path)for name,path in clips.items()},
                referenceStats=describe_output(tracks['raw16'],reference),
                currentStats=describe_output(tracks['raw16'],tracks['current16']))
            rows.append(row);status.update(stage='inference',done=len(rows),total=4)
            save(root/'inference-progress.json',dict(rows=rows));save(root/'study-status.json',status)
            print(json.dumps(dict(done=len(rows),total=4,computeSeconds=seconds)),flush=True)
        verify(root,plan)
        result=dict(rows=rows,model=metadata,boundary=plan['boundary'],humanListeningPending=True,
                    acceptedImprovement=False,training=False,productChanged=False)
        save(root/'results.json',result)
        save(root/'listener-ratings.json',dict(entries=[],keyCanBeRevealed=False,
            instruction='Record both clicks and speech quality before opening the key.'))
        lines=['# StoRM: проверка генеративного восстановления речи','',
            'Четыре известных микрофонных фрагмента по12с. Готовые веса StoRM VoiceBank/DEMAND;'
            'нового обучения нет. Используется офлайновый будущий контекст,не звонок.', '',
            'E/F — одни и те же две версии во всех примерах. Обе приведены к16кГц (полоса до8кГц);'
            'текущий SmartNet прошёл тот же пересчёт48→16→48кГц. Исходный SmartNet48кГц '
            'и raw16сохранены как контроли. Общее усиление и одинаковые10мс краевые fades.', '',
            'Оценить отдельно:меньше щелчков;лучше сохранены тихие согласные,начала и окончания слов. '
            'Ключ закрыт до обеих оценок. Это regression,не независимая приёмка.']
        for row in rows:
            lines+=['','## '+row['sourceName'],'',f"E: ![E]({row['clips']['E']})",'',
                    f"F: ![F]({row['clips']['F']})",'',
                    f"[Исходник, приведённый к16кГц]({row['clips']['raw16']})"]
        lines+=['','[Официальная реализация StoRM](https://github.com/sp-uhh/storm).', '',
            'Численные характеристики вresults.json описывают выход относительно смеси;'
            'они не измеряют отдельно остаточные щелчки или сохранность голоса. '
            'Качество и пригодность для малой задержки пока не подтверждены.']
        (root/'listening-report.md').write_text('\n'.join(lines)+'\n',encoding='utf-8')
        status.update(stage='complete',complete=True,humanListeningPending=True)
        print(json.dumps(dict(complete=True,clips=4,keyNotPrinted=True)),flush=True)
    except Exception as error:
        status.update(stage='failed',error=repr(error));raise
    finally:
        save(root/'study-status.json',status)


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('action',choices=['preflight','prepare','run'])
    parser.add_argument('--root',type=Path,required=True)
    args=parser.parse_args()
    sys.path.insert(0,str(args.root/'optional-runtime'))
    globals()[args.action](args.root)
