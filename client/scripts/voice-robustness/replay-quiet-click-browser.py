"""Independently replay completed browser input only, with the exact frozen models."""
import argparse,json,subprocess
from pathlib import Path
p=argparse.ArgumentParser();p.add_argument('--root',default='output/voice-quiet-click-validation-20261021');a=p.parse_args()
repo=Path(__file__).resolve().parents[3];root=(repo/a.root).resolve()
plans=json.loads((root/'browser-plans.json').read_text(encoding='utf-8'))
assert len(json.loads((root/'browser-driver-result.json').read_text())['completed'])==len(plans)
for plan in plans:
 out=Path(plan['output']);assert (out/(plan['cases'][0]+'--protect12-bounded-v1')/'metadata.json').exists()
 subprocess.run(['node','--experimental-transform-types','--no-warnings','client/scripts/voice-robustness/replay-public-pipeline.mjs',str(out),str(out/'replay'),plan['modelPath']],cwd=repo,check=True)
