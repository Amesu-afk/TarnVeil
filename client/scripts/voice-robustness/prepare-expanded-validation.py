"""Freeze new keyboard-source mixtures before fitting; keep old development."""
import argparse
import hashlib
import io
import json
from pathlib import Path
import zipfile

import numpy as np
import soundfile as sf

from erb_expanded_training import save_json, sha
from voice_training_cases import scale_noise, scale_voice


def main():
    p = argparse.ArgumentParser()
    p.add_argument('output', type=Path)
    p.add_argument('--previous', type=Path, required=True)
    p.add_argument('--download', type=Path, required=True)
    args = p.parse_args()
    root = args.output
    assert not (root / 'validation-before-training.json').exists()
    previous = json.loads((args.previous / 'corpus.json').read_text())
    source = json.loads((args.previous / 'training-sources.json').read_text())
    archive = args.download / 'keyboard-19453177.zip'
    download = json.loads((args.download / 'keyboard-download.json').read_text())
    assert sha(archive) == download['sha256']
    keyboard = []
    with zipfile.ZipFile(archive) as z:
        for name in sorted(z.namelist()):
            if not name.lower().endswith('.wav'):
                continue
            content = z.read(name)
            wave, sr = sf.read(io.BytesIO(content), dtype='float32', always_2d=True)
            assert sr == 48000 and np.isfinite(wave).all()
            wave = wave.mean(1)
            assert len(wave) > 480 and np.max(np.abs(wave)) > 1e-8
            keyboard.append((name, wave, hashlib.sha256(content).hexdigest()))
    assert len(keyboard) == 114
    folder = root / 'fresh-keyboard-validation'
    folder.mkdir(exist_ok=True)
    rng = np.random.default_rng(2026102442)
    choices = rng.choice(len(keyboard), 18, replace=False)
    rows = []
    zero = np.zeros(192000, dtype='float32')
    speakers = sorted({r['speaker'] for r in source['validation']['speech']})

    def emit(kind, index, speech, noise, prefix, metadata):
        start = round(prefix * 48000)
        s, n = [np.zeros(480000, dtype='float32') for _ in range(2)]
        s[start:start + len(speech)] = speech
        n[start:start + len(noise)] = noise
        assert np.max(np.abs(s + n)) < .98
        ident = f'fresh-keyboard-{kind}-{index:02d}'
        row = dict(id=ident, kind=kind, split='development', family='keyboard',
            evaluationGroup='fresh-keyboard24', activeStartSeconds=prefix,
            activeEndSeconds=prefix + 4., actualSpeechRmsDbfs=float(20 * np.log10(
                max(float(np.sqrt(np.mean(speech.astype('float64') ** 2))), 1e-20))), **metadata)
        for field, wave in [('input', s + n), ('target', s), ('noise', n)]:
            path = folder / (ident + '-' + field + '.wav')
            sf.write(path, wave, 48000, subtype='FLOAT')
            row[field] = str(path)
            row[field + 'Sha256'] = sha(path)
        row['baselineFile'] = str(folder / 'current-reference' / (ident + '.wav'))
        row['baselineSha256'] = None
        rows.append(row)

    def voice(row, level):
        assert sha(row['path']) == row['sha256']
        wave, sr = sf.read(row['path'], dtype='float32', always_2d=True)
        assert sr == 48000
        wave = wave.mean(1)[:192000]
        wave = np.pad(wave, (0, 192000 - len(wave)))
        rms = float(np.sqrt(np.mean(wave.astype('float64') ** 2)))
        assert rms > 1e-8
        gain = min(10 ** (level / 20) / rms, .75 / float(np.max(np.abs(wave))))
        return (wave * gain).astype('float32')

    for i, speaker in enumerate(speakers):
        available = [r for r in source['validation']['speech'] if r['speaker'] == speaker]
        speech_row = max(available, key=lambda r: sf.info(r['path']).frames)
        for j, level in enumerate([-24, -42]):
            s = voice(speech_row, level)
            name, recorded, digest = keyboard[int(choices[2 * i + j])]
            block_energy = np.mean(s.reshape(-1, 480) ** 2, axis=1)
            active = np.flatnonzero(block_energy > block_energy.max() * .2)
            event_at = int(active[len(active) // 2]) * 480 + 240
            peak = int(np.argmax(np.abs(recorded)))
            at = max(0, min(192000 - len(recorded), event_at - peak))
            n = zero.copy()
            n[at:at + len(recorded)] = recorded
            n = scale_noise(n, [-24, -32, -40, -48][(i + j) % 4])
            prefix = [.1, 1., 3., 5.5][(i + j) % 4]
            emit('mixture', 2 * i + j, s, n, prefix, dict(
                speechSource=speech_row, requestedSpeechRmsDbfs=level,
                eventSample=round(prefix * 48000) + at + peak,
                noiseSource=dict(archive=str(archive), archiveSha256=sha(archive),
                    member=name, memberSha256=digest, family='zenodo:19453177',
                    license='CC-BY-4.0')))
    for i in range(4):
        row = next(r for r in source['validation']['speech'] if r['speaker'] == speakers[i])
        level = -24 if i < 2 else -42
        emit('control', i, voice(row, level), zero, [1., 3., .1, 5.5][i],
             dict(speechSource=row, requestedSpeechRmsDbfs=level))
    for i in range(2):
        name, recorded, digest = keyboard[int(choices[16 + i])]
        n = zero.copy()
        n[48000:48000 + len(recorded)] = recorded
        emit('noise-only', i, zero, scale_noise(n, [-24, -42][i]), 1.,
             dict(noiseSource=dict(member=name, memberSha256=digest, family='zenodo:19453177')))
    for i in range(2):
        emit('silence', i, zero, zero, [.1, 5.5][i], {})
    assert len(rows) == 24
    result = dict(cases=previous['cases'] + rows, registry=previous['registry'],
        previousCorpusSha256=sha(args.previous / 'corpus.json'),
        keyboardArchiveSha256=sha(archive), sourceSha256=sha(Path(__file__)),
        preparationNotes=['Initial requested-RMS scaling clipped a reference before model fitting. '
            'Speech gain is now peak-capped at0.75; actual RMS retained per scene. No model-dependent selection.'],
        boundary='96 reused development cases plus24 frozen new-keyboard-source cases. '
            'One entire keyboard dataset excluded from training; microphone/device identity unverified. '
            'New noise source, reused development voices; not new speakers or24 devices. '
            'Reserved voices p295/p300/p302 are not opened.')
    save_json(root / 'validation-before-training.json', result)
    save_json(folder / 'cases.json', dict(rate=48000, cases=rows, boundary=result['boundary']))
    save_json(root / 'keyboard-source-audit.json', dict(wavFiles=len(keyboard),
        seconds=sum(len(x[1]) for x in keyboard) / 48000,
        sampleRate=48000, allFinite=True, entireDatasetExcludedFromTraining=True,
        publisherMd5Verified=download['publisherMd5Verified']))
    print(json.dumps(dict(frozenCases=len(result['cases']), freshKeyboardCases=len(rows),
        keyboardSeconds=sum(len(x[1]) for x in keyboard) / 48000)), flush=True)


if __name__ == '__main__':
    main()
