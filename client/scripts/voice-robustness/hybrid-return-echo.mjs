import {ReturnEchoPrototype} from './return-echo.mjs'

// Research combination: linear subtraction preserves double-talk; the upstream
// residual suppressor is used only for strongly reference-matched input. The
// linear/dry path has the same explicit delay as the pinned AEC3 filterbank.
export class HybridReturnEcho {
  constructor(module,Linear,Evidence){
    this.linear=new Linear();this.legacy=new ReturnEchoPrototype(module);this.evidence=new Evidence()
    this.reference=new Float32Array(131072);this.delayed=new Float32Array(431)
    this.linearOutput=new Float32Array(480);this.legacyOutput=new Float32Array(480)
    this.total=0;this.cursor=0;this.wet=0;this.suppressedFrames=0;this.state='active'
  }
  fastMatch(incoming){
    if(this.evidence.delayMs===null)return 0
    const delay=Math.round(this.evidence.delayMs*48),samples=20
    let yy=0;const y=new Float64Array(samples)
    for(let i=0;i<samples;i++){
      for(let j=0;j<24;j++)y[i]+=incoming[i*24+j]/24
      yy+=y[i]*y[i]
    }
    if(yy<1e-12)return 0
    let best=0
    for(let shift=-48;shift<=48;shift+=24){
      let xy=0,xx=0
      for(let i=0;i<samples;i++){
        let x=0
        for(let j=0;j<24;j++){
          const t=this.total-480+i*24+j-delay+shift
          if(t>=0&&t<this.total)x+=this.reference[t%this.reference.length]/24
        }
        xy+=x*y[i];xx+=x*x
      }
      best=Math.max(best,Math.abs(xy)/Math.max(Math.sqrt(xx*yy),1e-20))
    }
    return best
  }
  process(reference,incoming,output){
    this.linear.process(reference,incoming,this.linearOutput)
    this.legacy.process(reference,incoming,this.legacyOutput)
    for(let i=0;i<480;i++,this.total++)this.reference[this.total%this.reference.length]=reference[i]
    const matched=this.evidence.update(reference,incoming)
    const confirmed=matched&&this.evidence.correlation>.96&&this.fastMatch(incoming)>.97
    if(confirmed)this.suppressedFrames++
    for(let i=0;i<480;i++){
      const linear=this.delayed[this.cursor];this.delayed[this.cursor]=this.linearOutput[i];this.cursor=(this.cursor+1)%this.delayed.length
      const speed=confirmed?.02:.15
      this.wet+=((confirmed?1:0)-this.wet)*speed
      output[i]=linear*(1-this.wet)+this.legacyOutput[i]*this.wet
    }
    if(!output.every(Number.isFinite))throw Error('Invalid hybrid output')
    if(this.linear.state!=='active'||this.legacy.state!=='active')this.state='failed'
  }
  dispose(){this.legacy.dispose()}
}
