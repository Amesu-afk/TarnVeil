"""Freeze one wider public-data training run from the audited decoder trainer."""
import hashlib,json
from pathlib import Path
base=Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10')
parent=base/'voice-overlap-decoder-20261022'
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
plan=json.loads((parent/'plan-before-training.json').read_text());frozen=parent/'train-overlap-decoder.py';assert sha(frozen)==plan['trainerSha256']
root=base/'voice-overlap-general-20261022';root.mkdir()
sources=json.loads((parent/'training-sources.json').read_text())
training_speakers={r['speaker']for r in sources['speech']};excluded={'p295','p300','p302'}
data=Path('E:/TarnVeil_GTCRN_Training/smartnet/data/vctk48')
eligible=[p for p in sorted(data.iterdir())if p.is_dir()and p.name.startswith('p')and p.name[1:].isdigit()and int(p.name[1:])>=280 and p.name not in training_speakers|excluded]
added=[]
for speaker in eligible[:32]:
 files=sorted(speaker.glob('*_mic1.wav'))[:12]
 for p in files:added.append(dict(path=str(p),sha256=sha(p),speaker=speaker.name))
assert len(added)>=240
sources['speech']+=added
sources['widerPublicSpeech']=dict(addedFiles=len(added),addedSpeakers=sorted({r['speaker']for r in added}),reservedExcludedSpeakers=sorted(excluded),scope='Public existing corpus only; source/speaker disjoint from16/68 known development voices. Original model exposure unknown. No downloads or private voice.')
(root/'input-sources.json').write_text(json.dumps(sources,indent=2))
s=frozen.read_text(encoding='utf-8')
def once(a,b):
 global s
 assert s.count(a)==1,a
 s=s.replace(a,b)
once('repo=Path(__file__).resolve().parents[3];scripts=Path(__file__).parent',"repo=Path('D:/RuDiscord_test');scripts=repo/'client/scripts/voice-robustness'")
once('Encoder/recurrent/auxiliary states remain frozen, including speech probabilities.', 'General variant trains encoder, recurrent context, decoder and complex mask; auxiliary weights stay frozen with consistency loss.')
once("out=base/'voice-overlap-decoder-20261022';out.mkdir()","out=base/'voice-overlap-general-20261022/run';out.mkdir()")
once('from click_peak_loss import fine_synthesize','from click_peak_loss import fine_synthesize\nfrom fine_phase_model import create_fine_phase,check_zero_projection_identity')
once("model=TarnVeilSmartNet(config).eval();model.load_state_dict(checkpoint['model']);teacher=TarnVeilSmartNet(config).eval();teacher.load_state_dict(checkpoint['model'])", "teacher=TarnVeilSmartNet(config).eval();teacher.load_state_dict(checkpoint['model']);model=create_fine_phase(config,checkpoint['model'],allow_initial_projection=True).eval();initial_identity=check_zero_projection_identity(model,teacher)")
once("p.requires_grad_(name.startswith(('decoder1.','decoder2.','decoder3.','mask_head.')))","p.requires_grad_(not name.startswith('auxiliary_head.'))")
old="repo/'output/voice-click-coverage-20261021/training-sources.json'"
assert s.count(old)==2;s=s.replace(old,"base/'voice-overlap-general-20261022/input-sources.json'")
once('steps=400,snapshots=[400]','steps=2000,snapshots=[2000]')
once('encoderAndMemoryFrozen=True,auxiliaryFrozen=True','encoderAndMemoryFrozen=False,auxiliaryWeightsFrozen=True,auxiliaryConsistencyWeight=32,phaseFeatureIdentity=initial_identity')
once('architectureChanged=False,extraLookaheadSamples=0','architectureChanged=True,featureVariant="fine-phase-v1",extraLookaheadSamples=0')
once('learningRates=dict(decoder=1e-6,allComplexMaskRows=2e-5)','learningRates=dict(encoderDecoder=1e-6,memory=1e-7,phaseProjection=1e-4,allComplexMaskRows=2e-5)')
once('One fixed final400 snapshot','One fixed final2000 snapshot')
once("for p in [Path(__file__),scripts/'click_peak_loss.py']","for p in [Path(__file__),scripts/'click_peak_loss.py',scripts/'fine_phase_model.py']")
once("optimizer=torch.optim.AdamW([dict(params=[p for n,p in model.named_parameters()if p.requires_grad and n.startswith('decoder')],lr=1e-6),dict(params=list(model.mask_head.parameters()),lr=2e-5)],weight_decay=0)","optimizer=torch.optim.AdamW([dict(params=[p for n,p in model.named_parameters()if p.requires_grad and n.startswith(('encoder','decoder'))and 'phase_projection'not in n],lr=1e-6),dict(params=[p for n,p in model.named_parameters()if p.requires_grad and not n.startswith(('encoder','decoder','mask_head'))],lr=1e-7),dict(params=list(model.encoder1.phase_projection.parameters()),lr=1e-4),dict(params=list(model.mask_head.parameters()),lr=2e-5)],weight_decay=0)")
once('dict(steps=400,trainable=','dict(steps=2000,trainable=')
once('for step in range(1,401):','for step in range(1,2001):')
once("y=model(long,h,q,fine_spectrum=fine)[0]","student_outputs=model(long,h,q,fine_spectrum=fine);y=student_outputs[0]")
once('previous=teacher(long,h,q,fine_spectrum=fine)[0];sl,sf,truth=grids(clean_wave);clean_teacher=teacher(sl,h,q,fine_spectrum=sf)[0]','teacher_outputs=teacher(long,h,q,fine_spectrum=fine);previous=teacher_outputs[0];sl,sf,truth=grids(clean_wave);clean_teacher=teacher(sl,h,q,fine_spectrum=sf)[0]')
once('loss=256*clean+8*noise+16*to_clean+128*regression+16*preserve+4*peak','auxiliary=(torch.sigmoid(student_outputs[3])-torch.sigmoid(teacher_outputs[3])).square().mean()\n loss=256*clean+8*noise+16*to_clean+128*regression+16*preserve+4*peak+32*auxiliary')
once("if not k.startswith(('decoder1.','decoder2.','decoder3.','mask_head.')):assert torch.equal(v,checkpoint['model'][k]),k","if k.startswith('auxiliary_head.'):assert torch.equal(v,checkpoint['model'][k]),k")
once("path=out/'decoder-400.pt';torch.save(dict(model_config=config.to_dict(),model=state,step=400,production_candidate=False),path)","path=out/'general-2000.pt';torch.save(dict(model_config=config.to_dict(),model=state,step=2000,feature_variant='fine-phase-v1',production_candidate=False),path)")
once("exported=TarnVeilSmartNet(config).eval();exported.load_state_dict(state);wrapper=SubframeExport(exported,None);h,q=exported.initial_state(1);onnx=out/'decoder-400.onnx'","exported=create_fine_phase(config,state).eval();wrapper=SubframeExport(exported,None);h,q=exported.initial_state(1);onnx=out/'general-2000.onnx'")
once('frozenEncoderMemoryAndAuxiliaryExact=True','auxiliaryWeightsExact=True')
code=root/'trainer-frozen.py';code.write_text(s,encoding='utf-8')
(root/'preparation.json').write_text(json.dumps(dict(trainerSha256=sha(code),parentTrainerSha256=sha(frozen),sourceManifestSha256=sha(root/'input-sources.json'),addedPublicSpeechFiles=len(added),addedSpeakers=len({r['speaker']for r in added}),selection='One final2000 checkpoint, public data only, no parameter sweep or checkpoint selection.',scope='New independent experiment after decoder-only failed overlap gain; full feature/context learning and wider training corpus, not tuning on private or reserved target waveforms.'),indent=2))
print(json.dumps(dict(trainer=str(code),speechFiles=len(sources['speech']),addedSpeakers=len({r['speaker']for r in added}))))
