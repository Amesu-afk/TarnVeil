"""Bounded, resumable public downloads. No capture, credentials or execution."""
import argparse
import concurrent.futures
import hashlib
import json
import os
from pathlib import Path
import shutil
import time
import urllib.request


def save(path, value):
    temporary = path.with_suffix(path.suffix + '.new')
    temporary.write_text(json.dumps(value, indent=2), encoding='utf-8')
    temporary.replace(path)


def get(url, method='GET', headers=None):
    return urllib.request.urlopen(urllib.request.Request(
        url, method=method, headers=headers or {}), timeout=90)


def digest(path, algorithm='sha256'):
    h = hashlib.new(algorithm)
    with path.open('rb') as stream:
        for block in iter(lambda: stream.read(8 * 1024 * 1024), b''):
            h.update(block)
    return h.hexdigest()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('output', type=Path)
    parser.add_argument('--workers', type=int, default=6)
    args = parser.parse_args()
    root = args.output.resolve()
    assert root.name == 'public-expansion-20261024'
    root.mkdir(parents=True, exist_ok=True)
    # Publisher metadata is retained; the entire keyboard recording is reserved
    # for a new-source diagnostic, not divided into train and validation clips.
    metadata_path = root / 'keyboard-record.json'
    if not metadata_path.exists():
        with get('https://zenodo.org/api/records/19453177') as response:
            metadata = json.load(response)
        assert metadata['metadata']['license']['id'] == 'cc-by-4.0'
        save(metadata_path, metadata)
    metadata = json.loads(metadata_path.read_text())
    item, = metadata['files']
    assert item['key'] == 'dataset.zip' and item['size'] == 5073854
    keyboard = root / 'keyboard-19453177.zip'
    if not keyboard.exists():
        with get(item['links']['self']) as response:
            content = response.read(item['size'] + 1)
        assert len(content) == item['size']
        assert 'md5:' + hashlib.md5(content).hexdigest() == item['checksum']
        with keyboard.open('xb') as stream:
            stream.write(content)
    assert 'md5:' + digest(keyboard, 'md5') == item['checksum']
    save(root / 'keyboard-download.json', dict(
        source='https://zenodo.org/records/19453177', license='CC-BY-4.0',
        size=keyboard.stat().st_size, sha256=digest(keyboard),
        publisherMd5Verified=True, role='reserved-new-source-audit'))
    print(json.dumps(dict(stage='keyboard-downloaded', bytes=keyboard.stat().st_size)), flush=True)

    url = 'https://openslr.trmal.net/resources/109/hi_fi_tts_v0.tar.gz'
    with get(url, 'HEAD') as response:
        size = int(response.headers['Content-Length'])
        etag = response.headers['ETag']
        headers = dict(response.headers)
    assert size == 41352291414 and size < 44_000_000_000
    save(root / 'hifitts-publisher.json', dict(
        url=url, headers=headers, license='CC-BY-4.0',
        landingPage='https://www.openslr.org/109/',
        note='44.1 kHz source. Never label upsampling as native 48 kHz.'))
    archive = root / 'hi_fi_tts_v0.tar.gz'
    if archive.exists():
        assert archive.stat().st_size == size
        print(json.dumps(dict(stage='archive-present', bytes=size)), flush=True)
        return
    partial = root / 'hi_fi_tts_v0.tar.gz.partial'
    progress_path = root / 'hifitts-download-progress.json'
    chunk_size = 32 * 1024 * 1024
    if progress_path.exists():
        progress = json.loads(progress_path.read_text())
        assert progress['etag'] == etag and progress['size'] == size
        assert progress['chunkSize'] == chunk_size and partial.stat().st_size == size
    else:
        assert not partial.exists()
        assert shutil.disk_usage(root).free > size + 20 * 1024**3
        with partial.open('xb') as stream:
            stream.truncate(size)
        progress = dict(url=url, etag=etag, size=size, chunkSize=chunk_size, completed=[])
        save(progress_path, progress)
    completed = set(progress['completed'])
    total = (size + chunk_size - 1) // chunk_size
    started = time.monotonic()
    last_print = started - 30

    def chunk(index):
        start = index * chunk_size
        end = min(size, start + chunk_size) - 1
        for attempt in range(4):
            try:
                with get(url, headers={'Range': f'bytes={start}-{end}', 'If-Match': etag}) as response:
                    assert response.status == 206
                    assert response.headers['Content-Range'] == f'bytes {start}-{end}/{size}'
                    content = response.read(end - start + 2)
                assert len(content) == end - start + 1
                # Each worker has its own descriptor and writes a disjoint range.
                with partial.open('r+b', buffering=0) as stream:
                    stream.seek(start)
                    stream.write(content)
                return index
            except Exception:
                if attempt == 3:
                    raise
                time.sleep(2 ** attempt)

    with concurrent.futures.ThreadPoolExecutor(max_workers=min(8, max(1, args.workers))) as pool:
        futures = [pool.submit(chunk, i) for i in range(total) if i not in completed]
        for future in concurrent.futures.as_completed(futures):
            completed.add(future.result())
            progress.update(completed=sorted(completed), elapsedSeconds=time.monotonic() - started)
            save(progress_path, progress)
            if time.monotonic() - last_print >= 30:
                print(json.dumps(dict(stage='hifitts-download', chunks=len(completed),
                    totalChunks=total, percent=round(100 * len(completed) / total, 2),
                    seconds=round(time.monotonic() - started))), flush=True)
                last_print = time.monotonic()
    assert len(completed) == total
    partial.replace(archive)
    save(root / 'hifitts-download.json', dict(url=url, bytes=size,
        sha256=digest(archive), publisherChecksumAvailable=False,
        transport='TLS plus pinned size/ETag; gzip/tar integrity checked on extraction',
        complete=True))
    print(json.dumps(dict(stage='hifitts-downloaded', bytes=size)), flush=True)


if __name__ == '__main__':
    main()
