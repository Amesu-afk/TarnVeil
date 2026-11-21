"""Copy and SHA-256 verify this task's artifacts; deletion is a separate step."""
import hashlib, json, os, shutil, time
from pathlib import Path

source = Path('C:/Users/vanek/.codex/visualizations/2026/10/18/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10')
destination = Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10')
assert str(source.resolve()).lower() == str(source).replace('/', '\\').lower()
assert source.is_dir() and not source.is_junction() and not source.is_symlink()
assert not destination.exists()
assert destination.parent.resolve() == Path('E:/TarnVeil_AudioLab').resolve()
paths=[]; empty_dirs=[]
for current, dirs, files in os.walk(source, followlinks=False):
    for name in dirs+files:
        p=Path(current)/name
        assert not p.is_symlink() and not p.is_junction(), str(p)
    if not dirs and not files: empty_dirs.append(str(Path(current).relative_to(source)))
    paths.extend(Path(current)/name for name in files)
paths.sort(); total=sum(p.stat().st_size for p in paths)
assert shutil.disk_usage(destination.anchor).free > total+1024**3
before={drive:shutil.disk_usage(drive).free for drive in ['C:/','D:/','E:/']}
def sha(path):
    digest=hashlib.sha256()
    with path.open('rb') as f:
        for block in iter(lambda:f.read(4*1024**2),b''): digest.update(block)
    return digest.hexdigest()

print(json.dumps(dict(source=str(source),destination=str(destination),files=len(paths),bytes=total,freeBefore=before)),flush=True)
started=time.monotonic(); destination.mkdir(parents=True)
records=[]
for index, path in enumerate(paths, 1):
    relative=path.relative_to(source); target=destination/relative
    assert path.resolve().is_relative_to(source.resolve())
    target.parent.mkdir(parents=True,exist_ok=True)
    initial=path.stat(); digest=sha(path)
    shutil.copy2(path,target)
    assert target.stat().st_size == initial.st_size and sha(target) == digest
    assert path.stat().st_size == initial.st_size and path.stat().st_mtime_ns == initial.st_mtime_ns
    records.append(dict(path=str(relative),bytes=initial.st_size,sha256=digest,mtimeNs=initial.st_mtime_ns))
    if index%500==0: print(json.dumps(dict(copiedAndVerified=index,total=len(paths))),flush=True)
for name in empty_dirs: (destination/name).mkdir(parents=True,exist_ok=True)
report_dir=destination/'artifact-migration-20261023'; report_dir.mkdir()
(report_dir/'file-hashes.json').write_text(json.dumps(records,indent=2),encoding='utf-8')
report=dict(source=str(source),destination=str(destination),files=len(paths),bytes=total,
            allSourceFilesCopiedAndSha256Verified=True,sourceDeleted=False,
            emptyDirectories=empty_dirs,freeBefore=before,seconds=time.monotonic()-started,
            scope='Every file under this task artifact root; unrelated C data, Codex configuration and other chats untouched. Frozen manifests unchanged. Old path can be a compatibility junction after a separately guarded deletion.')
(report_dir/'copy-verification.json').write_text(json.dumps(report,indent=2),encoding='utf-8')
print(json.dumps(report),flush=True)
