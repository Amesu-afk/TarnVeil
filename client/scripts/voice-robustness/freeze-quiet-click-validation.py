"""Freeze the human-approved single-clip candidate before exploratory validation."""
import hashlib,json,subprocess,sys
from pathlib import Path
repo=Path(__file__).resolve().parents[3]
out=repo/'output/voice-quiet-click-validation-20261021'
candidate=repo/'output/voice-quiet-click-model-v2-20261021'
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
load=lambda p:json.loads(p.read_text(encoding='utf-8'))
expected='76689ce94ef8af8c8b79b44139f89595ac61c55be9632178a6178cb6ca892b3e'
assert sha(candidate/'encoder-800.onnx')==expected
assert sha(candidate/'listening-quiet-encoder800/AB-single-player.wav')=='24fed7cd29d10619e2667f6e9f4b822c3d7d91999232d9ade8c814698f4ccb0e'
assert not out.exists(), 'New validation stage must not overwrite evidence'
out.mkdir()
feedback={'candidate':str(candidate/'encoder-800.onnx'),'candidateSha256':expected,'audio':str(candidate/'listening-quiet-encoder800/AB-single-player.wav'),'audioSha256':sha(candidate/'listening-quiet-encoder800/AB-single-player.wav'),'userQuote':'Клики тише, речь сохранилась','scope':'One reused development mixed clip, p231-mouse1-a18, 1-7 seconds. Not clean-only or physical acceptance; not permission to publish.'}
(out/'human-feedback.json').write_text(json.dumps(feedback,ensure_ascii=False,indent=2),encoding='utf-8')
training=load(candidate/'training-sources.json')
selection={'candidate':feedback['candidate'],'candidateSha256':expected,'baselineSha256':sha(repo/'client/smartnet-assets/smartnet-v54-psa.onnx'),'profile':'protect12-bounded-v1','speakers':training['freshSpeakers'],'mouseFiles':training['freshNoiseNames'],'developmentScreen':load(candidate/'development/click/quiet-encoder800/screen.json')['summary'],'planRevision':'The original development numerical gates failed and remain failed. New positive human feedback on one mixed clip justifies exploratory characterization of this fixed model on the reserved sources. This explicitly revises the earlier keep-fresh-unused-until-pass plan; it is not a promotion gate pass. No subsequent tuning or variant selection on this validation set.','promotion':'Not authorized by these results; broader speech listening and physical/call validation remain required.','scripts':{n:sha(Path(__file__).parent/n)for n in ['prepare.py','run-click.mjs','screen-quiet-click-model.py','freeze-quiet-click-validation.py']},'sourcesBoundary':'Excluded from this new fine-tuning by speaker and canonical noise source identity. Original v54 exposure and older experiments are not ruled out.'}
(out/'selection-before-generation.json').write_text(json.dumps(selection,indent=2),encoding='utf-8')
subprocess.run([sys.executable,'-B',str(Path(__file__).parent/'prepare.py'),'--training-root','E:/TarnVeil_GTCRN_Training/smartnet','--output',str(out),'--click-only','--speakers',','.join(selection['speakers']),'--mouse-root',str(repo/'smartnet/datasets/curated48/extracted/mouse_click_cc0/wav48/test'),'--mouse-files',','.join(selection['mouseFiles'])],check=True)
manifest=load(out/'click/cases.json')
trainhash={r['sha256']for group in ['speech','noise']for r in training[group]}
fresh=[r for speaker in manifest['speechSources']for r in speaker['files']]+manifest['noiseSources']
assert all(r['sha256']not in trainhash for r in fresh)
assert not set(selection['speakers'])&{r['speaker']for r in training['speech']}
assert all(sha(Path(r['path']))==r['sha256']for r in fresh)
assert len(manifest['cases'])==30
(out/'source-disjointness.json').write_text(json.dumps({'trainingSourcesSha256':sha(candidate/'training-sources.json'),'corpusSha256':sha(out/'click/cases.json'),'fineTuneSourceHashesDisjoint':True,'fineTuneSpeakersDisjoint':True,'noiseNamesExplicitlyExcludedBeforeFineTune':set(selection['mouseFiles'])<=set(training['freshNoiseNames']),'freshSpeechFiles':len(fresh)-len(manifest['noiseSources']),'freshNoiseFiles':len(manifest['noiseSources'])},indent=2),encoding='utf-8')
print(out)
