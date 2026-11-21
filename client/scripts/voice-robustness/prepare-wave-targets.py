"""Freeze neural spectra for the actual full primary/quiet-guard target stage."""
import ast,hashlib,json,shutil,sys
from pathlib import Path
import numpy as np
import soundfile as sf
import torch
import torch.nn.functional as F
base=Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10');parent=base/'voice-learnability-v1-20261023';root=base/'voice-wave-reconstruction-v1-20261023';root.mkdir();folder=root/'primary-fine';folder.mkdir()
load=lambda p:json.loads(p.read_text(encoding='utf-8'));sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
old_plan=load(parent/'plan-before-training.json');frozen=parent/'train-learnability-v1.py';assert sha(frozen)==old_plan['trainerSha256']
tree=ast.parse(frozen.read_text(encoding='utf-8'));exec(compile(ast.Module(body=[n for n in tree.body if isinstance(n,ast.FunctionDef)and n.name=='grids'],type_ignores=[]),str(frozen),'exec'),globals())
sys.path.insert(0,'E:/TarnVeil_GTCRN_Training/smartnet');from smartnet.model import SmartNetConfig,TarnVeilSmartNet
torch.set_num_threads(2);torch.backends.cuda.matmul.allow_tf32=False;torch.backends.cudnn.allow_tf32=False
checkpoint_path=Path('E:/TarnVeil_GTCRN_Training/smartnet/runs/smartnet-v54-psa-long-20260824-173527/checkpoint-80000.pt');assert sha(checkpoint_path)==old_plan['primaryCheckpointSha256']
checkpoint=torch.load(checkpoint_path,map_location='cpu',weights_only=True);teacher=TarnVeilSmartNet(SmartNetConfig(**checkpoint['model_config'])).cuda().eval();teacher.load_state_dict(checkpoint['model'])
plan=dict(parentSourceManifestSha256=sha(parent/'input-sources.json'),parentTrainCasesSha256=sha(parent/'train/cases.json'),parentDevelopmentCasesSha256=sha(parent/'validation/cases.json'),
    primaryCheckpointSha256=sha(checkpoint_path),primaryOnnxSha256=old_plan['runtimeMainModelSha256'],
    target='Half of a localized paired waveform difference after original primary, quiet guard and synthesis. Difference includes processing changes of speech; not labelled pure physical noise.',
    localization=dict(sourceRelativeThreshold=.03,beforeSamples=480,afterSamples=5760,rampSamples=240),
    correctionStrength=.5,model='Finite bias-free waveform TCN, lossless8-sample packing; max487-sample lookahead plus runtime cost. No recurrent-state reset or change to primary.',
    dataBoundary='Same32 fixed train cases and16 previously exposed internal-development cases. No new reserved voices or personal recordings. Source-family/speaker split retained; natural-whisper and independent-trackpad gaps remain.',
    dspSha256=sha(Path('client/src/lib/audio/smartnetDsp.ts')),guardSha256=sha(Path('client/src/lib/audio/smartnetQuietProtection.ts')),
    primaryParityRequiredMaximum=1e-7,scriptSha256=sha(Path(__file__)))
(root/'target-plan-before-render.json').write_text(json.dumps(plan,indent=2),encoding='utf-8')
registry={};cases=[]
def add(path,expected):
    assert sha(path)==expected
    if expected in registry:return expected
    x,sr=sf.read(path,dtype='float32');assert sr==48000 and len(x)==480000
    with torch.no_grad():
        long,fine,_=grids(torch.tensor(np.pad(x,(0,48000))[None],device='cuda'));h,q=teacher.initial_state(1,'cuda');y=teacher(long,h,q,fine_spectrum=fine)[0][0].cpu().numpy()
    out=folder/(expected+'.f32');y.tofile(out);registry[expected]=dict(id=expected,input=str(path),inputSha256=expected,samples=len(x),fineFile=str(out),fineSha256=sha(out));return expected
for split in ['train','validation']:
    for scene in load(parent/split/'cases.json')['cases']:
        a=add(Path(scene['input']),scene['inputSha256']);b=add(Path(scene['target']),scene['targetSha256'])
        cases.append(dict(**scene,split=split,baseKey=a,cleanKey=b))
parity=root/'parity';parity.mkdir();subset=[next(c for c in cases if c['split']=='train'and c['kind']==kind)for kind in ['mixture','control']]
(parity/'cases.json').write_text(json.dumps(dict(cases=subset,rate=48000,boundary='Exact primary-cache parity check only; no microphone'),indent=2),encoding='utf-8')
(root/'target-sources.json').write_text(json.dumps(dict(registry=list(registry.values()),cases=cases,planSha256=sha(root/'target-plan-before-render.json')),indent=2),encoding='utf-8')
shutil.copyfile(parent/'input-sources.json',root/'input-sources.json')
for name in [Path(__file__).name,'wave_reconstruction_model.py','test_wave_reconstruction.py']:
    shutil.copyfile(Path(__file__).parent/name,root/name)
print(json.dumps(dict(uniquePrimaryInputs=len(registry),cases=len(cases),fineCacheMiB=sum(Path(r['fineFile']).stat().st_size for r in registry.values())/1024**2)))
