"""Freeze browser replay plans: separate page/Worker, RESET, 96000-sample prefix."""
import hashlib,json
from pathlib import Path
repo=Path(__file__).resolve().parents[3];root=repo/'output/voice-quiet-click-validation-20261021';scripts=Path(__file__).parent
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
selection=json.loads((root/'selection-before-generation.json').read_text())
assert sha(Path(selection['candidate']))==selection['candidateSha256']
plans=[]
for scene in ['p268-mouse0-a18','p268-mouse0-a0','p269-mouse3-a18']:
 for branch,path in [('baseline',repo/'client/smartnet-assets/smartnet-v54-psa.onnx'),('candidate',Path(selection['candidate']))]:
  ident=scene+'--'+branch;folder=repo/'output/playwright'/('quiet-click-'+ident+'-20261021')
  assert not folder.exists(), 'Do not overwrite captures'
  plan={'corpus':str(root/'click'),'cases':[scene],'modelPath':str(path),'modelIdentity':{'branch':branch,'sha256':sha(path)},'output':str(folder),'fixedSourceLeadSamples':96000,'harness':{name:sha(scripts/name)for name in ['serve-public-pipeline-audit.mjs','public-pipeline-audit.mjs','public-audit-source-worklet.mjs','chain-probe-runtime.mjs']},'boundary':'Same NN architecture, public factory/Worker/Worklet, original guard, local explicit model override, current source leveler/comfort, muted digital replay. No GUM, acoustic AEC or live call.'}
  (root/(ident+'-browser-plan.json')).write_text(json.dumps(plan,indent=2),encoding='utf-8');plans.append(plan)
(root/'browser-plans.json').write_text(json.dumps(plans,indent=2),encoding='utf-8')
print(json.dumps({'browserRuns':len(plans),'freshPagePerRun':True,'fullModelPrefixSamples':96000}))
