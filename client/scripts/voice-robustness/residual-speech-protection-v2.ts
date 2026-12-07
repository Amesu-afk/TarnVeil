import { Fft } from '../../src/lib/audio/fft'

const BINS=257,FRAME=512,LENGTH=1028
const LAGS=[0,4,8,12,16,20,24,-4,-8,-12,-16,-20,-24]
const clip=(v:number)=>Math.max(0,Math.min(1,v))

export interface EchoRestoreEvidence {
  frames: number
  impulseHold: number
  refTotal: number
  voiced: number
  independentFrame: number
  modelEvidence: number
  sustain: number
  quiet: number
  weight: number
}

/**
 * Research-only v2 view of ResidualSpeechProtection. Impulse, pitch,
 * coherence and persistence state machines are kept identical to the existing
 * guard; only the restoration weight policy is new. The old module's stale
 * gtcrnDsp import is intentionally not used or modified.
 */
export class ResidualSpeechProtectionV2 {
  private readonly fft=new Fft(FRAME)
  private readonly re=new Float32Array(FRAME)
  private readonly im=new Float32Array(FRAME)
  private readonly nearPower=new Float64Array(BINS*LAGS.length)
  private readonly refPower=new Float64Array(BINS*LAGS.length)
  private readonly crossRe=new Float64Array(BINS*LAGS.length)
  private readonly crossIm=new Float64Array(BINS*LAGS.length)
  private readonly nearHistory=new Float32Array(25*BINS*2)
  private readonly refHistory=new Float32Array(25*BINS*2)
  private coherenceCursor=0
  private readonly magnitudes=new Float32Array(6*BINS)
  private readonly current=new Float32Array(BINS)
  private readonly correlations=new Float64Array(163)
  private readonly pitchRing=new Float32Array(512)
  private readonly window=Float64Array.from({length:FRAME},(_,i)=>i>=16&&i<496?.5-.5*Math.cos(2*Math.PI*(i-16)/480):0)
  private cursor=0
  private pitchCursor=0
  private pitchCount=0
  private previousRaw=0
  private previousHigh=0
  private frames=0
  private impulseHold=0
  private modelHold=0
  private sustain=0
  coarsePeaks=0
  rejectedImpulses=0
  lastGlobalCoherence=0
  lastEvidence: EchoRestoreEvidence[]=[]

  reset():void {
    for(const a of [this.nearPower,this.refPower,this.crossRe,this.crossIm,this.magnitudes,this.current,this.pitchRing,this.nearHistory,this.refHistory])a.fill(0)
    this.coherenceCursor=this.cursor=this.pitchCursor=this.pitchCount=this.previousRaw=this.previousHigh=this.frames=this.impulseHold=this.modelHold=this.sustain=0
    this.coarsePeaks=this.rejectedImpulses=this.lastGlobalCoherence=0;this.lastEvidence=[]
  }

  observe(spectrum:Float32Array):void{
    if(spectrum.length!==1026)throw Error('Residual guard long spectrum shape')
    let maximum=0;const power=(b:number)=>spectrum[b*2]**2+spectrum[b*2+1]**2
    for(let b=2;b<128;b++)maximum=Math.max(maximum,power(b))
    let peaks=0;for(let b=2;b<128;b++){const p=power(b);if(p>maximum*.005&&p>power(b-1)&&p>=power(b+1)&&p>1.15*(power(b-1)+power(b+1))/2)peaks++}
    this.coarsePeaks=peaks
  }

  /** Returns one restoration weight per 240-sample subframe. */
  echoRestoreWeights(input:Float32Array,reference:Float32Array,output:Float32Array,rawDb:number):Float32Array {
    if([input,reference,output].some(x=>x.length!==LENGTH))throw Error('Residual guard spectrum shape')
    if(!Number.isFinite(rawDb))throw Error('Residual guard rawDb must be finite')
    const weights=new Float32Array(2)
    this.lastEvidence=[]
    for(let sub=0;sub<2;sub++){
      const base=sub*BINS*2;this.im.fill(0);let refTotal=0,maximum=0
      for(let b=0;b<BINS;b++){
        const at=base+b*2,xr=input[at],xi=input[at+1],rr=reference[at],ri=reference[at+1],p=xr*xr+xi*xi,r=rr*rr+ri*ri
        this.current[b]=Math.sqrt(p);refTotal+=r
        if(b>=3&&b<=64)maximum=Math.max(maximum,p)
        this.re[b]=xr;this.im[b]=xi;if(b>0&&b<256){this.re[FRAME-b]=xr;this.im[FRAME-b]=-xi}
      }
      this.nearHistory.set(input.subarray(base,base+BINS*2),this.coherenceCursor*BINS*2);this.refHistory.set(reference.subarray(base,base+BINS*2),this.coherenceCursor*BINS*2)
      for(let k=0;k<LAGS.length;k++){
        const lag=LAGS[k],nx=((this.coherenceCursor-Math.max(0,-lag)+25)%25)*BINS*2,rx=((this.coherenceCursor-Math.max(0,lag)+25)%25)*BINS*2
        for(let b=0;b<BINS;b++){const at=k*BINS+b,xr=this.nearHistory[nx+b*2],xi=this.nearHistory[nx+b*2+1],rr=this.refHistory[rx+b*2],ri=this.refHistory[rx+b*2+1];this.nearPower[at]+=.01*(xr*xr+xi*xi-this.nearPower[at]);this.refPower[at]+=.01*(rr*rr+ri*ri-this.refPower[at]);this.crossRe[at]+=.01*(xr*rr+xi*ri-this.crossRe[at]);this.crossIm[at]+=.01*(xi*rr-xr*ri-this.crossIm[at])}
      }
      this.coherenceCursor=(this.coherenceCursor+1)%25
      this.fft.transform(this.re,this.im,true)
      let power=0,peak=0,slew=0,last=0
      for(let i=0;i<FRAME;i++){const v=this.re[i]/FRAME;power+=v*v;peak=Math.max(peak,Math.abs(v));if(i)slew=Math.max(slew,Math.abs(v-last));last=v}
      const impulse=peak/Math.max(Math.sqrt(power/FRAME),1e-12)>3.5&&slew/Math.max(peak,1e-12)>.15
      this.impulseHold=impulse?12:Math.max(0,this.impulseHold-1);if(impulse)this.rejectedImpulses++
      for(let i=136;i<376;i+=4){let v=0;for(let j=0;j<4;j++)v+=this.re[i+j]/(FRAME*this.window[i+j]);v/=4;const hp=v-this.previousRaw+.95*this.previousHigh;this.previousRaw=v;this.previousHigh=hp;this.pitchRing[this.pitchCursor]=hp;this.pitchCursor=(this.pitchCursor+1)%512;this.pitchCount=Math.min(512,this.pitchCount+1)}
      let pitch=0
      const correlations=this.correlations;correlations.fill(0)
      if(this.pitchCount===512)for(let lag=3;lag<=162;lag++){
        let xy=0,xx=0,yy=0
        for(let i=lag;i<512;i++){const a=this.pitchRing[(this.pitchCursor+i)%512],b=this.pitchRing[(this.pitchCursor+i-lag+512)%512];xy+=a*b;xx+=a*a;yy+=b*b}
        correlations[lag]=xy/Math.max(Math.sqrt(xx*yy),1e-20)
      }
      let maximumPeak=0
      for(let lag=4;lag<162;lag++)if(correlations[lag]>correlations[lag-1]&&correlations[lag]>=correlations[lag+1])maximumPeak=Math.max(maximumPeak,correlations[lag])
      for(let lag=4;lag<162;lag++)if(correlations[lag]>correlations[lag-1]&&correlations[lag]>=correlations[lag+1]&&correlations[lag]>=maximumPeak*.98){pitch=lag>=20?maximumPeak:0;break}
      let peaks=0
      for(let b=4;b<64;b++){const p=this.current[b]**2;if(p>maximum*.01&&p>this.current[b-1]**2&&p>=this.current[b+1]**2&&p>1.15*(this.current[b-1]**2+this.current[b+1]**2)/2)peaks++}
      let modelInput=0,modelOutput=0;for(let b=1;b<86;b++){const at=base+b*2;modelInput+=input[at]**2+input[at+1]**2;modelOutput+=output[at]**2+output[at+1]**2}
      let modelEvidence=clip((Math.sqrt(modelOutput/Math.max(modelInput,1e-24))-.2)/.3)
      let coherentPower=0,bandPower=0
      for(let b=1;b<38;b++){let c=0;for(let k=0;k<LAGS.length;k++){const at=k*BINS+b;c=Math.max(c,(this.crossRe[at]**2+this.crossIm[at]**2)/Math.max(this.nearPower[at]*this.refPower[at],1e-30))}const p=this.current[b]**2;coherentPower+=p*Math.min(1,c);bandPower+=p}
      this.lastGlobalCoherence=coherentPower/Math.max(bandPower,1e-24)
      const independentFrame=clip((.5-this.lastGlobalCoherence)/.25)
      const voiced=clip((pitch-.55)/.2)*(this.coarsePeaks>=3||peaks>=3?1:0)
      if(modelEvidence>.8&&voiced>.6&&independentFrame>.8)this.modelHold=40;else this.modelHold=Math.max(0,this.modelHold-1)
      if(this.modelHold>0&&voiced>.6)modelEvidence=1
      this.sustain+=(voiced>this.sustain?.25:.4)*(voiced-this.sustain)
      const quiet=clip((-24-rawDb)/6)
      const weight=this.frames>=24&&this.impulseHold===0&&refTotal>1e-10&&voiced>.6&&independentFrame>.8&&modelEvidence>.8&&this.sustain>.35?quiet:0
      weights[sub]=weight
      this.lastEvidence.push({frames:this.frames,impulseHold:this.impulseHold,refTotal,voiced,independentFrame,modelEvidence,sustain:this.sustain,quiet,weight})
      this.magnitudes.set(this.current,this.cursor*BINS);this.cursor=(this.cursor+1)%6;this.frames++
    }
    return weights
  }

  echoRestoreWeight(input:Float32Array,reference:Float32Array,output:Float32Array,rawDb:number):number {
    const weights=this.echoRestoreWeights(input,reference,output,rawDb)
    return Math.max(weights[0],weights[1])
  }

}
