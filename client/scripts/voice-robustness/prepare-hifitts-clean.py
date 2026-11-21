"""Verify the downloaded archive and index clean audio only; never execute it."""
import argparse
import collections
import gzip
import hashlib
import io
import json
from pathlib import Path, PurePosixPath
import shutil
import tarfile
import time

import numpy as np
import soundfile as sf


def save(path, value):
    temporary = path.with_suffix(path.suffix + '.new')
    temporary.write_text(json.dumps(value, indent=2), encoding='utf-8')
    temporary.replace(path)


class DigestReader:
    def __init__(self, stream):
        self.stream = stream
        self.digest = hashlib.sha256()
        self.count = 0

    def read(self, size=-1):
        block = self.stream.read(size)
        self.digest.update(block)
        self.count += len(block)
        return block


def main():
    p = argparse.ArgumentParser()
    p.add_argument('download', type=Path)
    p.add_argument('--wait', action='store_true')
    args = p.parse_args()
    root = args.download.resolve()
    assert root.name == 'public-expansion-20261024'
    archive = root / 'hi_fi_tts_v0.tar.gz'
    download_path = root / 'hifitts-download.json'
    started = time.monotonic()
    while not archive.exists() or not download_path.exists():
        if not args.wait or time.monotonic() - started > 7200:
            raise RuntimeError('Download not complete; archive and original partial are preserved')
        time.sleep(30)
    download = json.loads(download_path.read_text())
    assert download['complete'] and archive.stat().st_size == download['bytes'] == 41352291414
    target = root / 'hifitts-clean'
    target.mkdir(exist_ok=True)
    assert not (root / 'hifitts-clean-summary.json').exists()
    metadata = {}
    audio = {}
    extracted_bytes = 0
    skipped_other_files = 0
    last_print = time.monotonic() - 30
    with archive.open('rb') as stream:
        reader = DigestReader(stream)
        with gzip.GzipFile(fileobj=reader) as uncompressed:
            with tarfile.open(fileobj=uncompressed, mode='r|') as tar:
                for member in tar:
                    parts = PurePosixPath(member.name).parts
                    assert parts and parts[0] == 'hi_fi_tts_v0'
                    assert '..' not in parts and not PurePosixPath(member.name).is_absolute()
                    if not member.isfile():
                        assert member.isdir(), 'Links and special files are not accepted'
                        continue
                    relative = PurePosixPath(*parts[1:])
                    if len(parts) == 2 and member.size < 25 * 1024**2:
                        if member.name.endswith(('.json', '.txt', '.tsv')):
                            content = tar.extractfile(member).read()
                            metadata[str(relative)] = content
                            with (target / str(relative)).open('xb') as out:
                                out.write(content)
                    elif len(parts) >= 4 and parts[1] == 'audio' and parts[2].endswith('_clean'):
                        assert parts[2] in ['92_clean', '6097_clean', '9017_clean']
                        assert relative.suffix == '.flac' and member.size < 20 * 1024**2
                        assert extracted_bytes + member.size < 24 * 1024**3
                        assert shutil.disk_usage(root).free > member.size + 20 * 1024**3
                        content = tar.extractfile(member).read()
                        assert len(content) == member.size
                        info = sf.info(io.BytesIO(content))
                        assert info.samplerate == 44100 and info.channels == 1
                        assert 0 < info.frames <= 60 * 44100
                        path = target.joinpath(*relative.parts)
                        path.parent.mkdir(parents=True, exist_ok=True)
                        with path.open('xb') as out:
                            out.write(content)
                        audio[str(relative)] = dict(path=str(path), sha256=hashlib.sha256(content).hexdigest(),
                            bytes=len(content), sampleRate=info.samplerate, frames=info.frames,
                            seconds=info.frames / info.samplerate)
                        extracted_bytes += len(content)
                    elif parts[1] == 'audio':
                        skipped_other_files += 1
                    if time.monotonic() - last_print >= 30:
                        progress = dict(stage='indexing-clean', cleanFiles=len(audio),
                            cleanBytes=extracted_bytes, compressedBytesRead=reader.count,
                            compressedTotalBytes=download['bytes'],
                            seconds=time.monotonic() - started)
                        save(root / 'hifitts-clean-progress.json', progress)
                        print(json.dumps(progress), flush=True)
                        last_print = time.monotonic()
            # Consume through the gzip trailer, not just the tar end markers.
            for _ in iter(lambda: uncompressed.read(8 * 1024**2), b''):
                pass
        assert reader.count == download['bytes']
        assert reader.digest.hexdigest() == download['sha256']
    license_text = metadata['LICENSE.txt'].decode()
    assert 'Creative Commons Attribution 4.0' in license_text
    rows = []
    for name, content in metadata.items():
        if '_manifest_clean_' not in name:
            continue
        speaker, tail = name.split('_manifest_clean_')
        split = tail.removesuffix('.json')
        assert speaker in ['92', '6097', '9017'] and split in ['train', 'dev', 'test']
        for line in content.decode('utf-8').splitlines():
            item = json.loads(line)
            relative = item['audio_filepath']
            row = dict(audio[relative], speaker='hifitts:' + speaker,
                publisherSplit=split, dataset='Hi-Fi-TTS-clean', license='CC-BY-4.0',
                sourceUrl='https://www.openslr.org/109/',
                role='training-candidate' if speaker in ['92', '6097'] and split == 'train'
                    else 'heldout-speaker' if speaker == '9017' else 'development',
                sourceBandwidth='Publisher clean selection; source44.1kHz, not native48kHz')
            assert abs(row['seconds'] - item['duration']) < .02
            rows.append(row)
    assert len(rows) == len(audio) and len({r['path'] for r in rows}) == len(rows)
    # Decode an explicitly limited, deterministic quality sample. Do not claim a
    # full115-hour decode audit merely because every FLAC header was inspected.
    quality = []
    for speaker in ['hifitts:92', 'hifitts:6097', 'hifitts:9017']:
        eligible = sorted([r for r in rows if r['speaker'] == speaker], key=lambda r: r['sha256'])[:32]
        for row in eligible:
            wave, rate = sf.read(row['path'], dtype='float32')
            assert rate == 44100 and len(wave) == row['frames'] and np.isfinite(wave).all()
            quality.append(dict(path=row['path'], peak=float(np.max(np.abs(wave))),
                rms=float(np.sqrt(np.mean(wave.astype('float64')**2)))))
    with (root / 'hifitts-clean-manifest.jsonl').open('x', encoding='utf-8') as out:
        for row in rows:
            out.write(json.dumps(row) + '\n')
    by_role = collections.defaultdict(lambda: dict(files=0, hours=0))
    for row in rows:
        by_role[row['role']]['files'] += 1
        by_role[row['role']]['hours'] += row['seconds'] / 3600
    summary = dict(complete=True, archiveSha256=download['sha256'],
        compressedArchiveBytes=download['bytes'], archiveGzipCrcVerified=True,
        archiveSha256Matched=True, extractedBytes=extracted_bytes,
        cleanFiles=len(rows), cleanHours=sum(r['seconds'] for r in rows) / 3600,
        cleanSpeakers=3, byRole=dict(by_role), skippedOtherFiles=skipped_other_files,
        originalSampleRate=44100, allHeadersChecked=True, fullyDecodedQualitySample=len(quality),
        qualitySample=quality, currentTrainingCorpusChanged=False,
        preparationSourceSha256=hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
        license='CC-BY-4.0',
        attribution='Bakhturina, Lavrukhin, Ginsburg and Zhang, NVIDIA, Hi-Fi Multi-Speaker English TTS Dataset,2021.',
        boundary='Only publisher clean subset extracted. Other is not a clean denoising target. '
            'Training candidates are92/6097 publisher train;9017 is a wholly excluded speaker. '
            'This prepares a future stage; no current training manifest or app model changed.')
    save(root / 'hifitts-clean-summary.json', summary)
    print(json.dumps({k: v for k, v in summary.items() if k != 'qualitySample'}, indent=2), flush=True)


if __name__ == '__main__':
    main()
