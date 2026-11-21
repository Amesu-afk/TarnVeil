"""Development controls: unchanged re-export and bounded weight interpolation."""
import argparse,hashlib,json,sys
from pathlib import Path
import torch,onnx
p=argparse.ArgumentParser();p.add_argument('output');a=p.parse_args();out=Path(a.output).resolve();project=Path('E:/TarnVeil_GTCRN_Training/smartnet');sys.path.insert(0,str(project));from smartnet.model import SmartNetConfig,TarnVeilSmartNet
from smartnet.export_onnx import SubframeExport
torch.set_num_threads(2);parent_path=project/'runs/smartnet-v54-psa-long-20260824-173527/checkpoint-80000.pt';parent=torch.load(parent_path,map_location='cpu',weights_only=True);trained=torch.load(out/'encoder-1600.pt',map_location='cpu',weights_only=True);selection=json.loads((out/'selection.json').read_text(encoding='utf-8'));allowed=set(selection['trainableNames']);rows=[]
for alpha,name in [(0.,'a00'),(.25,'a25'),(.5,'a50')]:
 model=TarnVeilSmartNet(SmartNetConfig(**parent['model_config'])).eval();state={k:(v if alpha==0 or k not in allowed else v.lerp(trained['model'][k],alpha))for k,v in parent['model'].items()};model.load_state_dict(state);h,q=model.initial_state(1);path=out/('blend-'+name+'.onnx')
 torch.onnx.export(SubframeExport(model,None),(torch.randn(1,1,513,2),h,q,torch.randn(1,1,2,257,2)),str(path),input_names=['spectrum','hidden','previous_log_magnitude','fine_spectrum'],output_names=['enhanced','hidden_out','log_magnitude_out','auxiliary_logits'],opset_version=18,dynamo=False);onnx.checker.check_model(onnx.load(path));rows.append({'alpha':alpha,'file':path.name,'sha256':hashlib.sha256(path.read_bytes()).hexdigest()})
(out/'blend-selection.json').write_text(json.dumps({'rows':rows,'boundary':'Additional development-only probes after the original candidates failed. a00 is a no-learning export control. Fresh corpus has not been inspected; no thresholds relaxed.'},indent=2),encoding='utf-8');print(json.dumps(rows,indent=2))
