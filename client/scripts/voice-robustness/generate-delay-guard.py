"""Validate established echo-delay moves before throwing away learned FIR state."""
from pathlib import Path
import hashlib,json
s=Path(__file__).resolve().parent;sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest();a=(s/'stable-return-echo.ts').read_text()
def replace(old,new):
 global a
 assert a.count(old)==1,old
 a=a.replace(old,new)
replace('legacyLearning?: boolean','legacyLearning?: boolean; guardReliableDelay?: boolean')
replace('!this.options.disableDelayValidation && this.residualFloor < .0001 && this.delaySamples !== null','!this.options.disableDelayValidation && (this.options.guardReliableDelay ? this.reliableReturn : this.residualFloor < .0001) && this.delaySamples !== null')
(s/'reliable-delay-echo.ts').write_text(a)
a=(s/'fast-return-echo.ts').read_text();replace("'./stable-return-echo'","'./reliable-delay-echo'");replace('private readonly stable = new Stable()','private readonly stable = new Stable({guardReliableDelay:true})');replace('get updates(): number {','get rejectedDelayMoves(): number { return this.stable.rejectedDelayMoves }\n  get updates(): number {');(s/'reliable-delay-return.ts').write_text(a)
out=s.parents[2]/'output/voice-residual-reference-20261021';out.mkdir(parents=True,exist_ok=True);(out/'delay-derivation.json').write_text(json.dumps({'baseStableSha256':sha(s/'stable-return-echo.ts'),'baseFastSha256':sha(s/'fast-return-echo.ts'),'sources':{n:sha(s/n)for n in ['reliable-delay-echo.ts','reliable-delay-return.ts','generate-delay-guard.py']},'boundary':'Earlier validation of stable-path delay moves, using existing reliableReturn criterion. Same disjoint-half improvement check and two-observation confirmation. Accepted backup, adaptation rates, neural model and all defaults unchanged.'},indent=2));print(sha(s/'reliable-delay-echo.ts'))
