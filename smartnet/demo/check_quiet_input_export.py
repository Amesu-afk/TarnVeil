"""Check the real experimental ONNX reset and streaming contract."""
import argparse,json
from pathlib import Path
import numpy as np
import onnxruntime as ort

parser=argparse.ArgumentParser(description=__doc__)
parser.add_argument('--model',required=True)
parser.add_argument('--output',required=True)
args=parser.parse_args()
options=ort.SessionOptions();options.intra_op_num_threads=1
session=ort.InferenceSession(args.model,options,providers=['CPUExecutionProvider'])
rng=np.random.default_rng(20261005);rows=[]
for level in [1.,.177827941,.031622777]:
 hidden=np.zeros((1,1,512),dtype='float32');previous=np.zeros((1,513),dtype='float32')
 for frame in range(4):
  long=rng.normal(0,level,(1,1,513,2)).astype('float32')
  fine=rng.normal(0,level,(1,1,2,257,2)).astype('float32')
  enhanced,next_hidden,next_previous,*_=session.run(None,{'spectrum':long,'fine_spectrum':fine,'hidden':hidden,'previous_log_magnitude':previous})
  if enhanced.shape!=(1,2,257,2) or next_hidden.shape!=(1,1,512) or next_previous.shape!=(1,513):raise AssertionError('Invalid streaming shape')
  if not all(np.isfinite(x).all() for x in [enhanced,next_hidden,next_previous]):raise AssertionError('Nonfinite state/audio')
  difference=float(abs(enhanced-fine.reshape(1,2,257,2)).max())
  if frame==0 and difference!=0:raise AssertionError('Cold-start protection must pass through the original spectrum')
  if frame>0 and difference==0:raise AssertionError('Filter stayed bypassed after initialization')
  if not abs(next_hidden).max()>0:raise AssertionError('Recurrent memory did not initialize')
  rows.append({'level':level,'frame':frame,'finite':True,'differenceFromInput':difference})
  hidden,previous=next_hidden,next_previous
Path(args.output).write_text(json.dumps({'checks':len(rows),'passed':True,'rows':rows},indent=2),encoding='utf8')
print(json.dumps({'checks':len(rows),'passed':True}))
