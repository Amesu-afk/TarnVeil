import { LinearReturnEcho as OriginalPath } from './stable-return-echo'
import { LinearReturnEcho as GuardedPath } from './reliable-delay-echo'
import { LinearReturnEcho as Core } from './shared-echo-core'
import type { EchoPath } from './shared-echo-core'
import { LinearReturnEcho as Selector } from './selected-delay-return'
class MemoPath implements EchoPath {
  private readonly path=new OriginalPath({legacyLearning:true,disablePresence:true,disableDelayValidation:true})
  private readonly cached=new Float32Array(480)
  private ready=false
  private reference:Float32Array|null=null
  private input:Float32Array|null=null
  get prediction():Float32Array{return this.path.prediction}
  get state():string{return this.path.state}
  get delaySamples():number|null{return this.path.delaySamples}
  get updates():number{return this.path.updates}
  get reliableReturn():boolean{return this.path.reliableReturn}
  get preciseReturn():boolean{return this.path.preciseReturn}
  get returnAbsent():boolean{return this.path.returnAbsent}
  begin():void{this.ready=false;this.reference=this.input=null}
  reset():void{this.path.reset();this.cached.fill(0);this.begin()}
  process(r:Float32Array,x:Float32Array,y:Float32Array):void{
    if(this.ready&&(r!==this.reference||x!==this.input))throw Error('Shared echo frame mismatch')
    if(!this.ready){this.path.process(r,x,this.cached);this.ready=true;this.reference=r;this.input=x}
    y.set(this.cached)
  }
}
export class LinearReturnEcho extends Selector {
  private readonly shared:MemoPath
  constructor(){const shared=new MemoPath();super(new Core(shared,new OriginalPath()),new Core(shared,new GuardedPath({guardReliableDelay:true})));this.shared=shared}
  process(r:Float32Array,x:Float32Array,y:Float32Array):void{this.shared.begin();super.process(r,x,y)}
}
