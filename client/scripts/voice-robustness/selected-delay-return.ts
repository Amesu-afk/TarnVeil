import { LinearReturnEcho as Baseline } from './fast-return-echo'
import { LinearReturnEcho as DelayGuard } from './reliable-delay-return'
interface Predictor {process(r:Float32Array,x:Float32Array,y:Float32Array):void;reset():void;state?:string;delaySamples?:number|null;updates?:number;returnAbsent?:boolean;spectralReleaseBlocks?:number;rejectedDelayMoves?:number}
// Both predictors use earlier samples for adaptation. The selector evaluates
// their current predictions over a rolling history, without a clean target.
export class LinearReturnEcho {
  private readonly baseline:Predictor
  private readonly candidate:Predictor
  private readonly a=new Float32Array(480)
  private readonly b=new Float32Array(480)
  private readonly dots=new Float64Array(64)
  private readonly powers=new Float64Array(64)
  private cursor=0
  private weight=0
  selectedBlocks=0
  uncertainBlocks=0
  lower=-Infinity
  upper=Infinity
  constructor(baseline:Predictor=new Baseline(),candidate:Predictor=new DelayGuard()){this.baseline=baseline;this.candidate=candidate}
  get state():string{return this.baseline.state??'active'}
  get delaySamples():number|null{return (this.weight>.5?this.candidate.delaySamples:this.baseline.delaySamples)??null}
  get updates():number{return (this.baseline.updates??0)+(this.candidate.updates??0)}
  get rejectedDelayMoves():number{return this.candidate.rejectedDelayMoves??0}
  reset():void{this.baseline.reset();this.candidate.reset();this.a.fill(0);this.b.fill(0);this.dots.fill(0);this.powers.fill(0);this.cursor=this.weight=this.selectedBlocks=this.uncertainBlocks=0;this.lower=-Infinity;this.upper=Infinity}
  process(reference:Float32Array,incoming:Float32Array,output:Float32Array):void{
    const releasedBefore=this.baseline.spectralReleaseBlocks??0
    this.baseline.process(reference,incoming,this.a);this.candidate.process(reference,incoming,this.b)
    let dot=0,power=0
    for(let i=0;i<480;i++){const d=this.a[i]-this.b[i];dot+=d*this.a[i];power+=d*d}
    this.dots[this.cursor]=dot;this.powers[this.cursor]=power;this.cursor=(this.cursor+1)%64
    let sum=0,total=0,squares=0,count=0
    for(let i=0;i<64;i++)if(this.powers[i]>1e-14){sum+=this.dots[i];total+=this.powers[i];squares+=this.powers[i]**2;count++}
    const effective=total*total/Math.max(squares,1e-30);let confident=false
    this.lower=-Infinity;this.upper=Infinity
    if(count>=32&&effective>=16&&total>1e-10){
      const gain=sum/total;let variance=0;for(let i=0;i<64;i++)if(this.powers[i]>1e-14)variance+=(this.dots[i]-gain*this.powers[i])**2/this.powers[i]
      const uncertainty=3*Math.sqrt(variance/total/(effective-1));this.lower=gain-uncertainty;this.upper=gain+uncertainty;confident=this.lower>.5
    }
    const released=!!this.baseline.returnAbsent||(this.baseline.spectralReleaseBlocks??0)>releasedBefore
    const wanted=confident&&!released&&this.candidate.state!=='failed'?1:0,old=this.weight
    this.weight+=(wanted?.2:.65)*(wanted-this.weight);if(this.weight<1e-6)this.weight=0;if(this.weight>1-1e-6)this.weight=1
    if(wanted)this.selectedBlocks++;else this.uncertainBlocks++
    for(let i=0;i<480;i++){const d=this.a[i]-this.b[i],w=old+(this.weight-old)*(i+1)/480;output[i]=d===0?this.a[i]:this.a[i]-w*d}
  }
}
