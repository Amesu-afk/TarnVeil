// Research-only feature normalization. Inverse gain precedes ALL existing
// post-model guards; no change to audible volume or synthesis clocks.
export class ReferenceGainNormalizer {
  private gain=1
  private cursor=0
  private readonly peaks=new Float32Array(1024)
  constructor(private readonly maximum=8){if(!Number.isFinite(maximum)||maximum<1||maximum>16)throw Error('Invalid normalization limit')}
  reset():void{this.gain=1;this.cursor=0;this.peaks.fill(0)}
  update(spectrum:Float32Array,near:Float32Array,removed:Float32Array):number {
    if(spectrum.length!==1026||near.length!==480||removed.length!==480)throw Error('Normalization shape')
    let refPower=0,power=0,peak=0
    for(let i=0;i<480;i++){this.peaks[this.cursor]=Math.abs(near[i]);this.cursor=(this.cursor+1)%1024;refPower+=removed[i]*removed[i]}
    for(const v of this.peaks)peak=Math.max(peak,v)
    for(let b=1;b<513;b++)power+=(spectrum[b*2]**2+spectrum[b*2+1]**2)*(b===512?1:2)
    const rms=Math.sqrt(power/(1024*360))
    const target=refPower/480>1e-12&&rms>1e-7?Math.max(1,Math.min(this.maximum,.005/rms)):1
    this.gain+=(target>this.gain?.3:.6)*(target-this.gain)
    this.gain=Math.max(1,Math.min(this.gain,peak>0?.8/peak:this.maximum))
    return this.gain
  }
}
