"""Isolated quiet-input pilot; never replaces the application checkpoint."""
from pathlib import Path
import sys,json,random,time,argparse
import numpy as np
import soundfile as sf
import torch,onnx,onnxruntime as ort
parser=argparse.ArgumentParser(description=__doc__)
parser.add_argument('--project-root',required=True,help='Existing native training project, read only')
parser.add_argument('--checkpoint',required=True,help='Native checkpoint matching the shipped ONNX')
parser.add_argument('--corpus',required=True,help='Evaluation source manifest to exclude from this training')
parser.add_argument('--output',required=True,help='Directory for isolated candidate checkpoints')
parser.add_argument('--steps',type=int,default=2000)
args=parser.parse_args()
if args.steps<=0:parser.error('--steps must be positive')
ROOT=Path(__file__).resolve().parents[2];OUT=Path(args.output).resolve();OUT.mkdir(parents=True,exist_ok=True)
PROJECT=Path(args.project_root).resolve()
sys.path.insert(0,str(PROJECT))
from smartnet.model import SmartNetConfig,TarnVeilSmartNet
from smartnet.export_onnx import SubframeExport
from smartnet.train import stft
from quiet_input_model import QuietConditionedSmartNet
parent_path=Path(args.checkpoint).resolve()
torch.set_num_threads(2);torch.manual_seed(20261005);rng=np.random.default_rng(20261005)
if not torch.cuda.is_available():raise RuntimeError('Pilot requires available local GPU')
options=ort.SessionOptions();options.intra_op_num_threads=1;options.inter_op_num_threads=1
ref=ort.InferenceSession(str(ROOT/'client/smartnet-assets/smartnet-v54-psa.onnx'),options,providers=['CPUExecutionProvider'])
feed={'spectrum':rng.normal(0,.1,(1,1,513,2)).astype('float32'),'fine_spectrum':rng.normal(0,.1,(1,1,2,257,2)).astype('float32'),'hidden':np.zeros((1,1,512),'float32'),'previous_log_magnitude':np.zeros((1,513),'float32')}
gold=ref.run(None,feed);parents=[];parent=None
for checkpoint_path in [parent_path]:
 checkpoint=torch.load(checkpoint_path,map_location='cpu',weights_only=True)
 config=SmartNetConfig(**checkpoint['model_config']);model=TarnVeilSmartNet(config).eval();model.load_state_dict(checkpoint['model'])
 with torch.no_grad():y=model(torch.from_numpy(feed['spectrum']),torch.from_numpy(feed['hidden']),torch.from_numpy(feed['previous_log_magnitude']),fine_spectrum=torch.from_numpy(feed['fine_spectrum']))
 err=max(float(np.max(abs(a.detach().numpy()-b))) for a,b in zip(y[:3],gold[:3]))
 parents.append({'file':str(checkpoint_path),'maxAbsError':err})
 if err<2e-5:parent=checkpoint;break
if parent is None:raise RuntimeError('No native checkpoint matched shipped ONNX: '+str(parents))
print(json.dumps({'parentParity':parents,'GPU':torch.cuda.get_device_name(0)}),flush=True)
hold=json.loads(Path(args.corpus).read_text('utf8'))['scenes'];exclude=set(x['speech'] for x in hold)
clean_root=ROOT/'smartnet/datasets/curated48/extracted/datasets_fullband/clean_fullband/russian_speech'
allclean=sorted(p for p in clean_root.rglob('*.wav') if str(p) not in exclude)
random.Random(20261005).shuffle(allclean)
def read(p,max_samples):
 x,sr=sf.read(p,dtype='float32',always_2d=True)
 if sr!=48000:raise ValueError('Expected 48k')
 return x[:max_samples].mean(1)
speech=[];clean_paths=[]
for p in allclean:
 try:x=read(p,48000*12)
 except Exception:continue
 if len(x)<32000 or np.max(abs(x))<1e-3:continue
 speech.append(x);clean_paths.append(str(p))
 if len(speech)==64:break
noise=[];noise_paths=[]
for kind in ['computer_keyboard','typing','mouse_click','clickety_clack']:
 paths=sorted((PROJECT/'data/mechanical48/train'/kind).glob('*.wav'))
 random.Random(20261005).shuffle(paths)
 for p in paths[:16]:
  try:x=read(p,48000*12)
  except Exception:continue
  if np.max(abs(x))<1e-4:continue
  noise.append(x);noise_paths.append(str(p))
if len(speech)<16 or len(noise)<8:raise RuntimeError('Insufficient pilot sources')
if set(clean_paths)&exclude or set(noise_paths)&set(x['noise'] for x in hold):raise RuntimeError('Split overlap')
(OUT/'training-sources.json').write_text(json.dumps({'seed':20261005,'sourceFileDisjointFromEvaluation':True,'deviceDisjoint':False,'clean':clean_paths,'noise':noise_paths},ensure_ascii=False,indent=2),encoding='utf8')
device='cuda';model=QuietConditionedSmartNet(config).to(device).train();model.load_state_dict(parent['model'])
teacher=TarnVeilSmartNet(config).to(device).eval();teacher.load_state_dict(parent['model'])
for p in teacher.parameters():p.requires_grad_(False)
optimizer=torch.optim.AdamW(model.parameters(),lr=1e-5,weight_decay=0)
window=torch.hann_window(960,device=device);fine_window=torch.hann_window(480,device=device)
N=32000;batch_size=4;history=[];start=time.monotonic()
def excerpt(x):
 at=int(rng.integers(0,max(1,len(x)-N+1)))
 y=x[at:at+N].copy()
 return np.pad(y,(0,max(0,N-len(y))))
def batch():
 xs=[];ys=[];quiet=[];clean=[]
 for j in range(batch_size):
  s=excerpt(speech[int(rng.integers(len(speech)))]);peak=max(np.percentile(abs(s),99.5),1e-4);s=s*(.3/peak)
  s=np.clip(s,-.8,.8);is_clean=rng.random()<.4
  n=np.zeros(N,dtype='float32')
  if not is_clean:
   n=excerpt(noise[int(rng.integers(len(noise)))]);peak=max(np.percentile(abs(n),99.9),1e-5);n=n*(float(rng.uniform(.03,.12))/peak);n=np.clip(n,-.2,.2)
  db=float(rng.uniform(-36,-15)) if rng.random()<.75 else 0
  level=10**(db/20);xs.append((s+n)*level);ys.append(s*level);quiet.append(db<0);clean.append(is_clean)
 return torch.tensor(np.array(xs),device=device),torch.tensor(np.array(ys),device=device),torch.tensor(quiet,device=device),torch.tensor(clean,device=device)
def grids(wave):
 long=stft(wave,1024,480,960,window);frames=long.shape[1]
 fine=stft(wave,512,240,480,fine_window)[:,1:2*frames+1]
 return long,fine.reshape(wave.shape[0],frames,2,257,2),fine
for step in range(1,args.steps+1):
 x,target,is_quiet,is_clean=batch();long,fine,_=grids(x);_,_,reference=grids(target)
 hidden,previous=model.initial_state(batch_size,device)
 enhanced,_,_,_=model(long,hidden,previous,fine_spectrum=fine)
 # Energy-relative supervision prevents quiet examples disappearing in the loss.
 scale=reference.square().mean((1,2,3)).clamp_min(1e-9)
 noise_energy=(fine.reshape(batch_size,-1,257,2)-reference).square().sum(-1)
 voice=reference.square().sum(-1)
 dominance=noise_energy/(noise_energy+voice+scale[:,None,None]*.0001)
 # Sparse transient bins must count even when most of the scene is speech.
 weights=1+12*dominance
 per_scene=((enhanced-reference).square().sum(-1)*weights).mean((1,2))/scale
 clean_weight=torch.where(is_clean,2.,1.)
 supervised=(per_scene*clean_weight*is_quiet).sum()/is_quiet.sum().clamp_min(1)
 with torch.no_grad():teacher_out=teacher(long,hidden,previous,fine_spectrum=fine)[0]
 anchor=(enhanced-teacher_out).square().mean((1,2,3))/scale
 loss=supervised+3*(anchor*(~is_quiet)).mean()
 if not torch.isfinite(loss):raise RuntimeError('Nonfinite training loss')
 optimizer.zero_grad(set_to_none=True);loss.backward();torch.nn.utils.clip_grad_norm_(model.parameters(),1.0);optimizer.step()
 if step%100==0:
  row={'step':step,'loss':float(loss.detach()),'seconds':time.monotonic()-start};history.append(row);print(json.dumps(row),flush=True)
 if step in [min(400,args.steps),args.steps]:
  checkpoint_path=OUT/f'quiet-conditioned-{step}.pt';torch.save({'model_config':config.to_dict(),'feature_gain':{'target':.5,'max':32.},'model':{k:v.detach().cpu() for k,v in model.state_dict().items()},'step':step,'parent':str(parent_path),'production_candidate':False},checkpoint_path)
  exported=SubframeExport(model.cpu().eval(),None);h,p=model.initial_state(1)
  torch.onnx.export(exported,(torch.randn(1,1,513,2),h,p,torch.randn(1,1,2,257,2)),str(OUT/f'quiet-conditioned-{step}.onnx'),input_names=['spectrum','hidden','previous_log_magnitude','fine_spectrum'],output_names=['enhanced','hidden_out','log_magnitude_out','auxiliary_logits'],opset_version=18,dynamo=False)
  onnx.checker.check_model(onnx.load(OUT/f'quiet-conditioned-{step}.onnx'))
  model.to(device).train()
(OUT/'conditioned-training-result.json').write_text(json.dumps({'parentParity':parents,'parent':str(parent_path),'steps':args.steps,'history':history,'seconds':time.monotonic()-start,'feature_gain':{'target':.5,'max':32.},'production_candidate':False,'reason':'Short pilot; independent evaluation and listening still required'},indent=2),encoding='utf8')
