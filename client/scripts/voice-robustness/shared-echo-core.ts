import { ReturnPresence } from './return-presence'
import { SpectralReturnPresence } from './fast-spectral-return-presence'

// Two causal reference-only predictors. The selector sees their difference,
// never a clean target. A decision is made from prior blocks and crossfaded.
export interface EchoPath {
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
  constructor(accepted:EchoPath,stable:EchoPath){this.accepted=accepted;this.stable=stable}
  // This profile is tested byte-for-byte against the frozen accepted module.
  // It exposes the unscaled prediction without changing that frozen source.
  private readonly accepted:EchoPath
  private readonly stable:EchoPath
  private readonly a = new Float32Array(480)
  private readonly b = new Float32Array(480)
  private readonly acceptedPresence = new ReturnPresence()
  private readonly spectral=new SpectralReturnPresence()
  private releaseWeight=0
  spectralReleaseBlocks=0
  private readonly dot = new Float64Array(64)
  private readonly power = new Float64Array(64)
  private cursor = 0
  private weight = 0
  private wanted = 0
  selectedAcceptedBlocks = 0
  switches = 0
  absenceBlocks = 0
  selectorGain = 0
  selectorLower = -Infinity
  selectorUpper = Infinity
  get state(): string { return this.accepted.state === 'failed' && this.stable.state === 'failed' ? 'failed' : 'active' }
  get delaySamples(): number | null { return this.weight > .5 ? this.accepted.delaySamples : this.stable.delaySamples }
  get rejectedDelayMoves():number{return this.stable.rejectedDelayMoves??0}
  get updates(): number { return this.accepted.updates + this.stable.updates }
  get returnAbsent(): boolean { return this.stable.returnAbsent && this.acceptedPresence.absent }

  reset(): void {
    this.accepted.reset();this.stable.reset();this.acceptedPresence.reset();this.spectral.reset();this.a.fill(0);this.b.fill(0);this.dot.fill(0);this.power.fill(0)
    this.cursor=this.weight=this.wanted=this.selectedAcceptedBlocks=this.switches=this.absenceBlocks=this.selectorGain=0
    this.selectorLower=-Infinity;this.selectorUpper=Infinity
    this.releaseWeight=this.spectralReleaseBlocks=0
  }

  process(reference: Float32Array,incoming: Float32Array,output: Float32Array): void {
    this.accepted.process(reference,incoming,this.a);this.stable.process(reference,incoming,this.b)
    if(this.accepted.state==='failed'){output.set(this.b);return}
    if(this.stable.state==='failed'){output.set(this.a);return}
    const release=this.spectral.update(this.stable.prediction,incoming,this.stable.preciseReturn),oldRelease=this.releaseWeight
    this.releaseWeight+=.65*((release?1:0)-this.releaseWeight)
    if(this.releaseWeight<1e-6)this.releaseWeight=0
    if(this.releaseWeight>1-1e-6)this.releaseWeight=1
    if(release)this.spectralReleaseBlocks++
    let returnCross=0,returnPower=0,inputPower=0
    for(let i=0;i<480;i++){const estimate=this.accepted.prediction[i];returnCross+=estimate*incoming[i];returnPower+=estimate*estimate;inputPower+=incoming[i]*incoming[i]}
    if(this.accepted.reliableReturn)this.acceptedPresence.update(returnCross,returnPower,inputPower)
    else this.acceptedPresence.reset()
    if(this.returnAbsent)this.absenceBlocks++
    // A poorly fitted candidate must not override a still-supported shadow.
    // Disappearance must be corroborated by both independent predictions.
    if(this.stable.returnAbsent)this.wanted=this.acceptedPresence.absent?0:1
    const old=this.weight;this.weight+=.2*(this.wanted-this.weight)
    if(this.weight>.5)this.selectedAcceptedBlocks++
    let dot=0,power=0
    for(let i=0;i<480;i++){
      const difference=this.b[i]-this.a[i],weight=old+(this.weight-old)*(i+1)/480
      const processed=this.b[i]-weight*difference,release=oldRelease+(this.releaseWeight-oldRelease)*(i+1)/480
      output[i]=release===1?incoming[i]:processed+(incoming[i]-processed)*release
      dot+=difference*this.b[i];power+=difference*difference
    }
    this.dot[this.cursor]=dot;this.power[this.cursor]=power;this.cursor=(this.cursor+1)%64
    let sum=0,total=0,squares=0,count=0
    for(let i=0;i<64;i++)if(this.power[i]>1e-14){sum+=this.dot[i];total+=this.power[i];squares+=this.power[i]**2;count++}
    const effective=total*total/Math.max(squares,1e-30)
    if(count<32||effective<16||total<1e-10||this.stable.returnAbsent)return
    const gain=sum/total;let variance=0
    for(let i=0;i<64;i++)if(this.power[i]>1e-14)variance+=(this.dot[i]-gain*this.power[i])**2/this.power[i]
    const uncertainty=3*Math.sqrt(variance/total/(effective-1))
    this.selectorGain=gain;this.selectorLower=gain-uncertainty;this.selectorUpper=gain+uncertainty
    // Algebraic equal-energy boundary is0.5; require the whole observed bound
    // on one side. Uncertain foreground speech retains the prior choice.
    const target=this.selectorLower>.5?1:this.selectorUpper<.5?0:this.wanted
    if(target!==this.wanted){this.wanted=target;this.switches++}
  }
}
