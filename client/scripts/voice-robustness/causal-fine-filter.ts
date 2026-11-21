// Isolated research DSP: past raw fine spectra only, no future-frame buffering.
const BINS=257,TAPS=5,LENGTH=2*BINS*2,COEFFICIENTS=2*BINS*TAPS*2
export class CausalFineFilter {
  private readonly history=new Float32Array((TAPS-1)*BINS*2)
  private cursor=0
  reset():void{this.history.fill(0);this.cursor=0}
  apply(raw:Float32Array,enhanced:Float32Array,coefficients:Float32Array):void{
    if(raw.length!==LENGTH||enhanced.length!==LENGTH||coefficients.length!==COEFFICIENTS)throw Error('Fine filter shape')
    if(!raw.every(Number.isFinite)||!enhanced.every(Number.isFinite)||!coefficients.every(Number.isFinite))throw Error('Fine filter nonfinite')
    for(let sub=0;sub<2;sub++){
      for(let bin=0;bin<BINS;bin++){
        const at=(sub*BINS+bin)*2
        let re=0,im=0
        for(let tap=0;tap<TAPS;tap++){
          const c=((sub*BINS+bin)*TAPS+tap)*2
          const prior=tap===0?at:((this.cursor-tap+TAPS-1)%(TAPS-1))*BINS*2+bin*2
          const xr=tap===0?raw[prior]:this.history[prior],xi=tap===0?raw[prior+1]:this.history[prior+1]
          re+=xr*coefficients[c]-xi*coefficients[c+1]
          im+=xi*coefficients[c]+xr*coefficients[c+1]
        }
        const limit=Math.hypot(enhanced[at],enhanced[at+1])*.75,size=Math.hypot(re,im,1e-12)
        const factor=Math.min(1,limit/size)
        enhanced[at]+=re*factor;enhanced[at+1]+=im*factor
      }
      this.history.set(raw.subarray(sub*BINS*2,(sub+1)*BINS*2),this.cursor*BINS*2)
      this.cursor=(this.cursor+1)%(TAPS-1)
    }
  }
}
