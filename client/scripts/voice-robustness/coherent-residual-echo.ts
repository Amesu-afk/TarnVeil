// Causal reference-conditioned correction on SmartNet's existing fine grid.
const BINS=257,STRIDE=514,LENGTH=1028,LAGS=[0,1,2,3,4,5,6,7,8,9,10,11,12,16,20,24]
const clip=(v:number)=>Math.max(0,Math.min(1,v))
export class CoherentResidualEcho {
  private readonly slowR=new Float64Array(BINS*LAGS.length)
  private readonly slowRe=new Float64Array(BINS*LAGS.length)
  private readonly slowIm=new Float64Array(BINS*LAGS.length)
  private readonly fastR=new Float64Array(BINS*LAGS.length)
  private readonly fastRe=new Float64Array(BINS*LAGS.length)
  private readonly fastIm=new Float64Array(BINS*LAGS.length)
  private readonly slowX=new Float64Array(BINS)
  private readonly fastX=new Float64Array(BINS)
  private readonly excited=new Uint32Array(BINS*LAGS.length)
  private readonly history=new Float32Array(25*STRIDE)
  private readonly selected=new Int16Array(BINS)
  private readonly predictionRe=new Float64Array(BINS)
  private readonly predictionIm=new Float64Array(BINS)
  private readonly confidence=new Float64Array(BINS)
  private readonly variance=new Float64Array(BINS)
  private cursor=0
  correctedBins=0
  correctedSubframes=0
  innovationVetoes=0
  independentSubframes=0
  selectedDelayedBins=0
  constructor(private readonly strength=.8,private readonly minimumCoherence=.7){if(strength<0||strength>1||minimumCoherence<.5||minimumCoherence>=1)throw Error('Invalid residual profile')}
  reset():void{for(const a of [this.slowR,this.slowRe,this.slowIm,this.fastR,this.fastRe,this.fastIm,this.slowX,this.fastX,this.excited,this.history,this.selected,this.predictionRe,this.predictionIm,this.confidence,this.variance])a.fill(0);this.cursor=this.correctedBins=this.correctedSubframes=this.innovationVetoes=this.independentSubframes=this.selectedDelayedBins=0}
  apply(reference:Float32Array,output:Float32Array,raw:Float32Array=output):void {
    if(reference.length!==LENGTH||output.length!==LENGTH||raw.length!==LENGTH)throw Error('Residual spectrum shape')
    for(let sub=0;sub<2;sub++){
      this.history.set(reference.subarray(sub*STRIDE,(sub+1)*STRIDE),this.cursor*STRIDE);this.selected.fill(-1)
      let totalInnovation=0,totalVariance=0,supported=0,changed=false
      // Current samples cannot train their own correction. Hypotheses are
      // earlier reference frames at causal delays0..120ms.
      for(let b=1;b<=85;b++){
        const at=sub*STRIDE+b*2,xr=raw[at],xi=raw[at+1];let best=0
        for(let k=0;k<LAGS.length;k++){
          const ix=k*BINS+b;if(this.excited[ix]<64)continue
          const slow=(this.slowRe[ix]**2+this.slowIm[ix]**2)/Math.max(this.slowR[ix]*this.slowX[b],1e-30),fast=(this.fastRe[ix]**2+this.fastIm[ix]**2)/Math.max(this.fastR[ix]*this.fastX[b],1e-30)
          const score=clip((slow-this.minimumCoherence)/(1-this.minimumCoherence))*clip((fast-.45)/.4);if(score<=best)continue
          const refAt=((this.cursor-LAGS[k]+25)%25)*STRIDE+b*2,rr=this.history[refAt],ri=this.history[refAt+1];if(rr*rr+ri*ri<1e-12)continue
          const hr=this.slowRe[ix]/this.slowR[ix],hi=this.slowIm[ix]/this.slowR[ix]
          this.predictionRe[b]=hr*rr-hi*ri;this.predictionIm[b]=hr*ri+hi*rr;this.variance[b]=Math.max(this.slowX[b]*(1-Math.min(1,slow)),this.slowX[b]*.01,1e-20);this.confidence[b]=score;this.selected[b]=k;best=score
        }
        if(this.selected[b]>=0){totalInnovation+=(xr-this.predictionRe[b])**2+(xi-this.predictionIm[b])**2;totalVariance+=this.variance[b];supported++}
      }
      const independent=supported>=8&&totalInnovation>16*totalVariance;if(independent)this.independentSubframes++
      for(let b=1;b<=85;b++){
        const at=sub*STRIDE+b*2,xr=raw[at],xi=raw[at+1],x=xr*xr+xi*xi,yr=output[at],yi=output[at+1],k=this.selected[b]
        if(!independent&&k>=0&&x>1e-18&&yr*yr+yi*yi>1e-18){
          const pr=this.predictionRe[b],pi=this.predictionIm[b],p=pr*pr+pi*pi,innovation=(xr-pr)**2+(xi-pi)**2,agreement=xr*pr+xi*pi
          if(innovation>16*this.variance[b]||agreement<=0||p>1.5625*x)this.innovationVetoes++
          else{
            const weight=this.strength*this.confidence[b],gr=(yr*xr+yi*xi)/x,gi=(yi*xr-yr*xi)/x
            output[at]=yr-weight*(gr*pr-gi*pi);output[at+1]=yi-weight*(gr*pi+gi*pr);changed=true;this.correctedBins++;if(LAGS[k])this.selectedDelayedBins++
          }
        }
        // Always update from raw observations, not corrected model output.
        for(let lag=0;lag<LAGS.length;lag++){
          const ix=lag*BINS+b,refAt=((this.cursor-LAGS[lag]+25)%25)*STRIDE+b*2,rr=this.history[refAt],ri=this.history[refAt+1],r=rr*rr+ri*ri,re=xr*rr+xi*ri,im=xi*rr-xr*ri
          this.slowR[ix]+=.03*(r-this.slowR[ix]);this.slowRe[ix]+=.03*(re-this.slowRe[ix]);this.slowIm[ix]+=.03*(im-this.slowIm[ix]);this.fastR[ix]+=.2*(r-this.fastR[ix]);this.fastRe[ix]+=.2*(re-this.fastRe[ix]);this.fastIm[ix]+=.2*(im-this.fastIm[ix]);if(r>1e-12)this.excited[ix]++
        }
        this.slowX[b]+=.03*(x-this.slowX[b]);this.fastX[b]+=.2*(x-this.fastX[b])
      }
      if(changed)this.correctedSubframes++;this.cursor=(this.cursor+1)%25
    }
  }
}
