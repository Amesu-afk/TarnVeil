// Research only: prevent reopening the same already-suppressed coherent impulse.
// No future frames, extra waveform buffer, target, speaker ID or model change.
import { Fft } from '../../src/lib/audio/gtcrnDsp'
const BINS=257,FRAME=512,LENGTH=1028
export class SmartNetImpulseRelease {
 private readonly fft=new Fft(FRAME)
 private readonly re=new Float32Array(FRAME)
 private readonly im=new Float32Array(FRAME)
 private readonly previousMagnitude=new Float32Array(BINS)
 private readonly previousMask=new Float32Array(BINS)
 private readonly magnitude=new Float32Array(BINS)
 private readonly mask=new Float32Array(BINS)
 private previousNorm=0
 private previousImpulse=false
 private previousRecognized=false
 heldSubframes=0
 heldBins=0
 reset():void{this.previousMagnitude.fill(0);this.previousMask.fill(0);this.previousNorm=0;this.previousImpulse=false;this.previousRecognized=false;this.heldSubframes=0;this.heldBins=0}
 apply(input:Float32Array,output:Float32Array):void{
  if(input.length!==LENGTH||output.length!==LENGTH)throw Error('Impulse release spectrum shape')
  for(let sub=0;sub<2;sub++){
   const base=sub*BINS*2;let inputPower=0,outputPower=0,dot=0
   for(let b=0;b<BINS;b++){
    const at=base+b*2,xr=input[at],xi=input[at+1],yr=output[at],yi=output[at+1],p=xr*xr+xi*xi,q=yr*yr+yi*yi,m=Math.sqrt(p)
    this.magnitude[b]=m;this.mask[b]=p>1e-24?Math.min(1,Math.sqrt(q/p)):1;inputPower+=p;outputPower+=q;dot+=m*this.previousMagnitude[b]
    this.re[b]=xr;this.im[b]=xi;if(b>0&&b<256){this.re[FRAME-b]=xr;this.im[FRAME-b]=-xi}
   }
   this.fft.transform(this.re,this.im,true);let ss=0,peak=0,slew=0,previous=0
   for(let i=0;i<FRAME;i++){const v=this.re[i]/FRAME;ss+=v*v;peak=Math.max(peak,Math.abs(v));if(i)slew=Math.max(slew,Math.abs(v-previous));previous=v}
   const impulse=inputPower>1e-16&&peak/Math.max(Math.sqrt(ss/FRAME),1e-12)>6&&slew/Math.max(peak,1e-12)>.3
   const ratio=Math.sqrt(outputPower/Math.max(inputPower,1e-24)),coherence=dot/Math.max(Math.sqrt(inputPower)*this.previousNorm,1e-24)
   if(impulse&&this.previousImpulse&&this.previousRecognized&&ratio>.5&&coherence>.98){
    let held=0
    for(let b=0;b<BINS;b++){const current=this.mask[b],desired=this.previousMask[b];if(current<=desired||current<1e-12)continue;const gain=desired/current,at=base+b*2;output[at]*=gain;output[at+1]*=gain;held++}
    if(held){this.heldSubframes++;this.heldBins+=held}
   }
   // Store the original NN mask, so a hold cannot recursively keep itself active.
   this.previousMagnitude.set(this.magnitude);this.previousMask.set(this.mask);this.previousNorm=Math.sqrt(inputPower);this.previousImpulse=impulse;this.previousRecognized=impulse&&ratio<=.25
  }
 }
}
