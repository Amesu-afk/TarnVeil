import { Fft } from '../../src/lib/audio/gtcrnDsp'

// For a precisely learned path, check whether its spectral peaks still carry
// the predicted in-phase return. Unrelated voiced speech can dominate the
// broadband dot product while matching only a minority of reference harmonics.
export class SpectralReturnPresence {
  private readonly fft=new Fft(4096)
  private readonly reference=new Float32Array(4096)
  private readonly incoming=new Float32Array(4096)
  private readonly pr=new Float32Array(4096)
  private readonly pi=new Float32Array(4096)
  private readonly xr=new Float32Array(4096)
  private readonly xi=new Float32Array(4096)
  private readonly power=new Float64Array(2049)
  private readonly window=Float32Array.from({length:4096},(_,i)=>.5-.5*Math.cos(2*Math.PI*i/4095))
  private cursor=0
  private frames=0
  private votes=0
  private recovery=0
  absent=false
  peaks=0
  quartile25=1
  median=1
  quartile75=1

  reset():void{this.reference.fill(0);this.incoming.fill(0);this.cursor=this.frames=this.votes=this.recovery=0;this.absent=false;this.peaks=0;this.quartile25=this.median=this.quartile75=1}

  update(prediction:Float32Array,incoming:Float32Array,precise:boolean):boolean{
    for(let i=0;i<480;i++){this.reference[this.cursor]=prediction[i];this.incoming[this.cursor]=incoming[i];this.cursor=(this.cursor+1)%4096}
    this.frames++
    if(!precise){this.absent=false;this.votes=this.recovery=0;return false}
    if(this.frames<9||this.frames%4)return this.absent
    this.pi.fill(0);this.xi.fill(0)
    for(let i=0;i<4096;i++){const at=(this.cursor+i)%4096;this.pr[i]=this.reference[at]*this.window[i];this.xr[i]=this.incoming[at]*this.window[i]}
    this.fft.transform(this.pr,this.pi);this.fft.transform(this.xr,this.xi)
    const first=Math.ceil(300*4096/48000),last=Math.floor(7000*4096/48000);let maximum=0
    for(let k=first-1;k<=last+1;k++){this.power[k]=this.pr[k]**2+this.pi[k]**2;if(k>=first&&k<=last)maximum=Math.max(maximum,this.power[k])}
    const gains:number[]=[]
    if(maximum>1e-12)for(let k=first;k<=last;k++){
      const p=this.power[k]
      if(p>maximum*.001&&p>this.power[k-1]&&p>=this.power[k+1])gains.push((this.xr[k]*this.pr[k]+this.xi[k]*this.pi[k])/p)
    }
    this.peaks=gains.length
    if(gains.length<8){this.votes=this.recovery=0;return this.absent}
    gains.sort((a,b)=>a-b)
    const quantile=(q:number)=>{const at=q*(gains.length-1),lo=Math.floor(at),hi=Math.ceil(at);return gains[lo]+(gains[hi]-gains[lo])*(at-lo)}
    this.quartile25=quantile(.25);this.median=quantile(.5);this.quartile75=quantile(.75)
    const missing=this.quartile75<.15&&this.median<.05&&this.quartile25<=.02
    const returned=this.quartile25>.2||(this.quartile25>.05&&this.quartile75-this.quartile25<.05)
    this.votes=missing?this.votes+1:0;this.recovery=returned?this.recovery+1:0
    // A single broad, signed near-zero observation already corroborates absence
    // across many peaks. Coherent partial returns retain their positive median.
    const decisive=gains.length>=24&&this.quartile75<.1&&this.median<.025&&this.quartile25<0
    if(decisive||this.votes>=2)this.absent=true
    else if(this.recovery>=2)this.absent=false
    return this.absent
  }
}
