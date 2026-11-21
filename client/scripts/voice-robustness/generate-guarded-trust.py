"""Isolate scalar echo-gain learning from the already guarded FIR learning."""
from pathlib import Path
import hashlib,json
s=Path(__file__).resolve().parent;sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest();a=(s/'stable-return-echo.ts').read_text();base=sha(s/'stable-return-echo.ts')
def replace(old,new,count=1):
 global a
 assert a.count(old)==count,old
 a=a.replace(old,new)
replace('legacyLearning?: boolean','legacyLearning?: boolean; guardTrust?: boolean')
replace('\n  growthFreezes = 0\n','\n  growthFreezes = 0\n  guardedTrustBlocks = 0\n')
replace('this.prediction.fill(0)\n    this.pendingDelay','this.guardedTrustBlocks = 0\n    this.prediction.fill(0)\n    this.pendingDelay')
replace('this.cross += .025 * (cross - this.cross)\n    this.predictedPower += .025 * (predicted - this.predictedPower)','''const trustResidualPower = Math.max(0,inputPower-2*this.trust*cross+this.trust*this.trust*predicted)
    const trustRatio = trustResidualPower / Math.max(inputPower,1e-20)
    const currentAgreement = cross / Math.max(predicted,1e-20)
    const residualCorrelation = Math.abs(cross-this.trust*predicted) / Math.max(Math.sqrt(trustResidualPower*predicted),1e-20)
    const holdTrust = !!this.options.guardTrust && this.preciseReturn && supported
      && trustRatio > Math.max(.0001,this.residualFloor*4)
      && currentAgreement > .65 && currentAgreement < 1.35 && residualCorrelation < .5''')
replace('if (absent) this.absenceBlocks++','''if (absent) this.absenceBlocks++
    if(!holdTrust||absent){this.cross += .025*(cross-this.cross);this.predictedPower += .025*(predicted-this.predictedPower)}
    else this.guardedTrustBlocks++''')
replace('if (this.predictedPower > 1e-12) {','if (this.predictedPower > 1e-12 && (!holdTrust || absent)) {')
(s/'guarded-trust-echo.ts').write_text(a)
a=(s/'fast-return-echo.ts').read_text();replace("'./stable-return-echo'","'./guarded-trust-echo'");replace('private readonly stable = new Stable()','private readonly stable = new Stable({guardTrust:true})');replace('get updates(): number {','get guardedTrustBlocks(): number { return this.stable.guardedTrustBlocks }\n  get updates(): number {');(s/'guarded-trust-return.ts').write_text(a)
out=s.parents[2]/'output/voice-residual-reference-20261021';out.mkdir(parents=True,exist_ok=True);(out/'trust-derivation.json').write_text(json.dumps({'baseStableSha256':base,'baseFastSha256':sha(s/'fast-return-echo.ts'),'sources':{n:sha(s/n)for n in ['guarded-trust-echo.ts','guarded-trust-return.ts','generate-guarded-trust.py']},'boundary':'FIR learning unchanged. Only trusted stable-path scalar gain/mean updates freeze on independent growth while current path remains supported. Accepted backup unchanged. Absence and coherent gain changes retain existing behavior. No source/model/default modified.'},indent=2));print(sha(s/'guarded-trust-return.ts'))
