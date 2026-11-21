"""Separate causal transition experiment; never overwrite the frozen v12."""
from pathlib import Path
import hashlib,json
s=Path(__file__).resolve().parent;source=s/'residual-speech-protection.ts';a=source.read_text(encoding='utf-8');sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
assert sha(source)=='6fbb2b005f9271a325e35b65632e8555cb9115b44ddf4e9fc0339511f9a4bb78'
def replace(old,new,count=1):
 global a
 assert a.count(old)==count,old
 a=a.replace(old,new)
replace('export class ResidualSpeechProtection','export class TransitionSpeechProtection')
replace('private modelHold=0','private modelHold=0\n  private transitionHold=0\n  private anchorPower=0\n  transitionSubframes=0')
replace('noModelGate?:boolean','noModelGate?:boolean;transitionFrames?:number;transitionFloor?:number;harmonicAnchor?:boolean;lowVoiceBin?:boolean')
replace('this.coherenceCursor=this.cursor=', 'this.transitionHold=this.anchorPower=this.transitionSubframes=0\n    this.coherenceCursor=this.cursor=')
replace('const voiced=clip((pitch-.55)/.2)*(this.coarsePeaks>=3||peaks>=3?1:0)', '''const voiced=clip((pitch-.55)/.2)*(this.coarsePeaks>=3||peaks>=3?1:0)
      // Only a current model-supported independent voiced frame can arm this
      // short hold. Restoration itself cannot renew the speech anchor.
      const holdFrames=this.options.transitionFrames??12
      let supportedPeaks=0
      if(this.options.harmonicAnchor)for(let b=2;b<38;b++){
        const at=base+b*2,p=this.current[b]**2;if(p<maximum*.005||p<=this.current[b-1]**2||p<this.current[b+1]**2)continue
        let c=0;for(let k=0;k<LAGS.length;k++){const ix=k*BINS+b;c=Math.max(c,(this.crossRe[ix]**2+this.crossIm[ix]**2)/Math.max(this.nearPower[ix]*this.refPower[ix],1e-30))}
        if(c<.2&&(output[at]**2+output[at+1]**2)>=p*.25)supportedPeaks++
      }
      if((modelEvidence>.8||supportedPeaks>=3)&&voiced>.65&&independentFrame>.8&&this.impulseHold===0&&refTotal>1e-10){
        this.transitionHold=holdFrames;this.anchorPower=modelInput
      }else this.transitionHold=Math.max(0,this.transitionHold-1)''')
replace('this.lastPeaks=peaks;this.lastPitch=pitch;this.lastAmount=amount;let changed=false', '''const level=this.anchorPower>1e-20?Math.sqrt(modelInput/this.anchorPower):0
      const transition=this.frames>=24&&this.impulseHold===0&&refTotal>1e-10&&this.transitionHold>0?
        Math.min(1,this.transitionHold/4)*clip((level-.08)/.12)*quiet*independentFrame:0
      this.lastPeaks=peaks;this.lastPitch=pitch;this.lastAmount=amount;let changed=false,transitionChanged=false''')
replace('for(let b=2;b<38;b++){\n        const at=base+b*2,xr','for(let b=this.options.lowVoiceBin?1:2;b<65;b++){\n        const at=base+b*2,xr')
replace('if(p<1e-20||!amount)continue','if(p<1e-20||(!amount&&!transition))continue')
replace('const desired=Math.min(.95*modelEvidence*amount*independentFrame*independent*persistent*taper,Math.sqrt(Math.max(0,1-quadrature*quadrature)))','''const stable=b>=2&&b<38?.95*modelEvidence*amount*independentFrame*independent*persistent*taper:0
        // Newly unvoiced bins need not match old harmonic peaks. Bound their
        // gain by the independent-frame evidence and recent anchor energy.
        const transitionTaper=clip((6000-b*48000/FRAME)/2000)
        const held=(b===1?.9*voiced:(this.options.transitionFloor??.65))*transition*independent*transitionTaper
        if((b===1||b>=38)&&held<=0)continue
        const desired=Math.min(Math.max(stable,held),Math.sqrt(Math.max(0,1-quadrature*quadrature)))''')
replace('changed=true;this.protectedBins++','changed=true;this.protectedBins++;if(held>stable)transitionChanged=true')
replace('if(changed)this.protectedSubframes++','if(changed)this.protectedSubframes++\n      if(transitionChanged)this.transitionSubframes++')
target=s/'transition-speech-protection.ts';target.write_text(a,encoding='utf-8')
out=s.parents[2]/'output/voice-transitions-20261021';out.mkdir(parents=True,exist_ok=True)
(out/'derivation.json').write_text(json.dumps({'baseSha256':sha(source),'candidateSha256':sha(target),'generatorSha256':sha(Path(__file__)),'defaults':{'holdMs':60,'floor':.65,'fadeMs':20},'boundary':'Separate research fork. No new audio buffer or future frames. Anchor uses current neural output before experimental restoration. No clean target, personal voice ID or enrollment.'},indent=2),encoding='utf-8')
print(sha(target))
