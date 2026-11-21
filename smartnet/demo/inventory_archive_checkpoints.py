"""Read safe checkpoint metadata without loading large tensors or changing runs."""
import argparse
from collections import Counter
import json
from pathlib import Path
import torch

parser = argparse.ArgumentParser()
parser.add_argument('--output', required=True)
args = parser.parse_args()
root = Path('E:/TarnVeil_GTCRN_Training/smartnet/runs')
rows = []
for path in sorted(root.glob('*/*.pt')):
    row = {'path': str(path), 'bytes': path.stat().st_size, 'run': path.parent.name}
    try:
        checkpoint = torch.load(path, map_location='cpu', weights_only=True, mmap=True)
        config = checkpoint.get('model_config', {})
        training_config = json.loads((path.parent/'config.json').read_text('utf8'))
        analysis = training_config.get('audio', {})
        compatible = (config.get('bins',513)==513 and config.get('subframes',1)==2 and config.get('fine_synthesis',True)
                      and config.get('fine_n_fft',512)==512 and config.get('fine_hop',240)==240 and config.get('fine_win_length',480)==480
                      and analysis.get('n_fft')==1024 and analysis.get('win_length')==960 and analysis.get('hop')==480)
        row.update({'step': checkpoint.get('step'), 'model_config': config, 'analysis_config': analysis,
                    'currentMultiresGridCompatible': compatible,
                    'reason': None if compatible else 'Different analysis/subframe contract; cannot apply the current 304-sample cache/metric blindly'})
        del checkpoint
    except Exception as error:
        row['error'] = str(error)[:300]
        row['currentMultiresGridCompatible'] = False
    rows.append(row)
result = {'root': str(root), 'checkpoints': len(rows), 'currentMultiresGridCompatible': sum(r['currentMultiresGridCompatible'] for r in rows),
          'errors': sum('error' in r for r in rows), 'rows': rows}
Path(args.output).write_text(json.dumps(result,indent=2),encoding='utf8')
print(json.dumps({k:v for k,v in result.items() if k!='rows'}))
print(json.dumps(Counter(r['run'] for r in rows if r['currentMultiresGridCompatible'])))
