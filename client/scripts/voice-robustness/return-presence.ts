// Stability of the signed return projection across past 10ms blocks.
// Bounds are conservative engineering evidence, not calibrated probabilities.
export class ReturnPresence {
  private readonly cross = new Float64Array(128)
  private readonly power = new Float64Array(128)
  private readonly incoming = new Float64Array(128)
  private cursor = 0
  private frames = 0
  absent = false
  gain = 1
  upper = Infinity
  lower = -Infinity
  longUpper = Infinity

  reset(): void { this.cross.fill(0); this.power.fill(0); this.incoming.fill(0); this.cursor = this.frames = 0; this.absent = false; this.gain = 1; this.upper = this.longUpper = Infinity; this.lower = -Infinity }

  private evidence(length: number,minimumCount: number,minimumEffective: number): {gain:number;upper:number;lower:number;energyRatio:number}|null {
    let sum=0,total=0,input=0,squares=0,count=0
    for(let j=0;j<length;j++){const i=(this.cursor-1-j+128)%128;if(this.power[i]>1e-12){sum+=this.cross[i];total+=this.power[i];input+=this.incoming[i];squares+=this.power[i]**2;count++}}
    const effective=total*total/Math.max(squares,1e-30)
    if(count<minimumCount||effective<minimumEffective||total<1e-10)return null
    const gain=sum/total;let variance=0
    for(let j=0;j<length;j++){const i=(this.cursor-1-j+128)%128;if(this.power[i]>1e-12)variance+=(this.cross[i]-gain*this.power[i])**2/this.power[i]}
    const uncertainty=3*Math.sqrt(variance/total/(effective-1))
    return{gain,upper:gain+uncertainty,lower:gain-uncertainty,energyRatio:input/total}
  }

  update(cross: number, power: number, incoming: number): boolean {
    this.cross[this.cursor]=cross;this.power[this.cursor]=power;this.incoming[this.cursor]=incoming;this.cursor=(this.cursor+1)%128
    // Wall-clock observation length and energized-block count are different:
    // natural speech includes pauses, so a long window need not contain96
    // energized blocks to provide evidence spanning at least960ms.
    this.frames++
    const short=this.evidence(16,8,8),long=this.frames>=96?this.evidence(128,32,16):null
    if(short){this.gain=short.gain;this.upper=short.upper;this.lower=short.lower}
    if(long)this.longUpper=long.upper
    // Fast release needs an actual loss of incoming energy. Strong independent
    // speech can accidentally cancel a short correlation; it needs a much
    // longer observation instead. Neither branch mutes the incoming signal.
    if((short&&short.upper<.15&&short.energyRatio<.25)||(long&&long.upper<.15))this.absent=true
    else if(short&&short.lower>.2)this.absent=false
    return this.absent
  }
}
