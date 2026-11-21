"""Share the identical accepted predictor without changing selector decisions."""
from pathlib import Path
import hashlib,json
s=Path(__file__).resolve().parent;sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest();a=(s/'fast-return-echo.ts').read_text()
def replace(old,new):
 global a
 assert a.count(old)==1,old
 a=a.replace(old,new)
replace("import { LinearReturnEcho as Stable } from './stable-return-echo'\n",'')
replace('export class LinearReturnEcho {','''export interface EchoPath {
  process(r:Float32Array,x:Float32Array,y:Float32Array):void
  reset():void
  readonly prediction:Float32Array
  readonly state:string
  readonly delaySamples:number|null
  readonly updates:number
  readonly reliableReturn:boolean
  readonly preciseReturn:boolean
  readonly returnAbsent:boolean
  readonly rejectedDelayMoves?:number
}
export class LinearReturnEcho {
  constructor(accepted:EchoPath,stable:EchoPath){this.accepted=accepted;this.stable=stable}''')
replace('private readonly accepted = new Stable({legacyLearning:true,disablePresence:true,disableDelayValidation:true})','private readonly accepted:EchoPath')
replace('private readonly stable = new Stable()','private readonly stable:EchoPath')
replace('get updates(): number {','get rejectedDelayMoves():number{return this.stable.rejectedDelayMoves??0}\n  get updates(): number {')
(s/'shared-echo-core.ts').write_text(a)
a=(s/'serve-delay-single.mjs').read_text()
replace("['./reliable-delay-return','/delay-linear.js']]","['./reliable-delay-return','/delay-linear.js'],['./selected-delay-return','/selector-policy.js'],['./shared-echo-core','/shared-core.js']]")
replace("['/selected-linear.js','selected-delay-return.ts']","['/selector-policy.js','selected-delay-return.ts'],['/shared-core.js','shared-echo-core.ts'],['/selected-linear.js','shared-selected-delay-return.ts']")
(s/'serve-delay-shared.mjs').write_text(a)
out=s.parents[2]/'output/voice-residual-reference-20261021';(out/'shared-derivation.json').write_text(json.dumps({'selectorPolicySha256':sha(s/'selected-delay-return.ts'),'baseCoreSha256':sha(s/'fast-return-echo.ts'),'sources':{n:sha(s/n)for n in ['shared-echo-core.ts','shared-selected-delay-return.ts','serve-delay-shared.mjs','generate-shared-delay.py']},'boundary':'Identical legacy accepted predictor is computed once per480sample block and copied to both cores. Independent stable paths, presence/selector histories and all policy parameters unchanged. No extra audio buffer or changed neural inference.'},indent=2))
