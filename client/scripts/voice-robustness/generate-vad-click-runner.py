"""Derive a scoring-identical runner; only inference gets speech evidence."""
from pathlib import Path
base=Path(__file__).with_name('probe-isolated-click.py').read_text(encoding='utf-8')
replacements={
 "p.add_argument('output');a=p.parse_args()":"p.add_argument('output');p.add_argument('--vad',required=True);a=p.parse_args()",
 "with_name('isolated-spectral-click.py')":"with_name('speech-safe-spectral-click.py')",
 "expected={r['id']:r for r in base['rows']}":"expected={r['id']:r for r in base['rows']};vad=Path(a.vad).resolve();vad_run=load(vad/'run.json');vad_rows={r['id']:r for r in vad_run['rows']}",
 "'parameters':trial.PARAMETERS}":"'parameters':trial.PARAMETERS,'vadRunSha256':sha(vad/'run.json')}",
 "x=read(path);y,events=trial.process(x);assert np.max(abs(y))<1":"assert vad_rows[scene['id']].get('enhancedSha256',vad_rows[scene['id']]['inputSha256'])==sha(path);vp=vad/vad_rows[scene['id']]['file'];assert sha(vp)==vad_rows[scene['id']]['sha256']\n if vad_run.get('source')=='raw':assert vad_rows[scene['id']]['inputSha256']==sha(corpus/scene['input'])\n x=read(path);y,events=trial.process(x,load(vp));assert np.max(abs(y))<1",
}
for old,new in replacements.items():
 assert base.count(old)==1,old
 base=base.replace(old,new)
Path(__file__).with_name('probe-speech-safe-click.py').write_text(base,encoding='utf-8')
