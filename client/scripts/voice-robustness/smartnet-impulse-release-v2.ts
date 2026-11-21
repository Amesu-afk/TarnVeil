// Research v2: retain a recognized impulse through its next overlap window.
// Windowing changes spectral shape; identify old energy in the known272-sample
// overlap instead. Current NN mask is stored unmodified, so holds do not recurse.
import { Fft } from '../../src/lib/audio/gtcrnDsp'
const BINS=257,FRAME=512,LENGTH=1028,OVERLAP=272
export class SmartNetImpulseRelease {
 private readonly fft=new Fft(FRAME)
 private readonly re=new Float32Array(FRAME)
 private readonly im=new Float32Array(FRAME)
 private previousImpulse=false
 private previousRecognized=false
 heldSubframes=0
 heldBins=0
 reset():void{this.previousImpulse=false;this.previousRecognized=false;this.heldSubframes=0;this.heldBins=0}
 apply(input:Float32Array,output:Float32Array):void{
  if(input.length!==LENGTH||output.length!==LENGTH)throw Error('Impulse release spectrum shape')
  for(let sub=0;sub<2;sub++){
   const base=sub*BINS*2;let inputPower=0,outputPower=0
   for(let b=0;b<BINS;b++){
    const at=base+b*2,xr=input[at],xi=input[at+1],yr=output[at],yi=output[at+1];inputPower+=xr*xr+xi*xi;outputPower+=yr*yr+yi*yi
    this.re[b]=xr;this.im[b]=xi;if(b>0&&b<256){this.re[FRAME-b]=xr;this.im[FRAME-b]=-xi}
   }
   this.fft.transform(this.re,this.im,true);let ss=0,knownEnergy=0,peak=0,peakAt=0,slew=0,previous=0
   for(let i=0;i<FRAME;i++){const v=this.re[i]/FRAME;ss+=v*v;if(i<OVERLAP)knownEnergy+=v*v;if(Math.abs(v)>peak){peak=Math.abs(v);peakAt=i}if(i)slew=Math.max(slew,Math.abs(v-previous));previous=v}
   const impulse=inputPower>1e-16&&peak/Math.max(Math.sqrt(ss/FRAME),1e-12)>6&&slew/Math.max(peak,1e-12)>.3,ratio=Math.sqrt(outputPower/Math.max(inputPower,1e-24))
   if(impulse&&this.previousImpulse&&this.previousRecognized&&ratio>.5&&peakAt<OVERLAP&&knownEnergy>ss-knownEnergy){
    let held=0
    for(let b=0;b<BINS;b++){const at=base+b*2,p=input[at]**2+input[at+1]**2,q=output[at]**2+output[at+1]**2;if(p<=1e-24||q<=p*.0625)continue;const gain=.25/Math.sqrt(q/p);output[at]*=gain;output[at+1]*=gain;held++}
    if(held){this.heldSubframes++;this.heldBins+=held}
   }
   this.previousImpulse=impulse;this.previousRecognized=impulse&&ratio<=.25
  }
 }
}
