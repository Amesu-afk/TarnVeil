// Streaming feature contract for the separate post-neural residual estimator.
const f=Math.fround,BINS=257,CHANNELS=8
export class ConditionedResidualFeatures {
 constructor(){this.energy=new Float32Array(20);this.previous=new Float32Array(BINS);this.cursor=0;this.output=new Float32Array(CHANNELS*BINS*2)}
 reset(){this.energy.fill(0);this.previous.fill(0);this.cursor=0;this.output.fill(0)}
 build(raw,neural){
  if(raw.length!==1028||neural.length!==1028)throw Error('Conditioned residual feature shape')
  for(let sub=0;sub<2;sub++){
   const offset=sub*BINS*2;let energy=0
   for(let b=0;b<BINS;b++){const i=offset+b*2;energy+=f(f(raw[i]*raw[i])+f(raw[i+1]*raw[i+1]))}
   this.energy[this.cursor]=f(energy/BINS);this.cursor=(this.cursor+1)%20
   let sum=0;for(let i=0;i<20;i++)sum+=this.energy[i]
   const scale=f(Math.sqrt(f(f(sum/20)+1e-12)))
   for(let b=0;b<BINS;b++){
    const i=offset+b*2,xr=raw[i],xi=raw[i+1],yr=neural[i],yi=neural[i+1]
    const xp=f(f(xr*xr)+f(xi*xi)),yp=f(f(yr*yr)+f(yi*yi))
    const lx=f(Math.log1p(f(f(Math.sqrt(xp))/scale))),ly=f(Math.log1p(f(f(Math.sqrt(yp))/scale)))
    const values=[f(xr/scale),f(xi/scale),f(yr/scale),f(yi/scale),lx,ly,f(lx-ly),f(lx-this.previous[b])]
    for(let c=0;c<CHANNELS;c++)this.output[(c*BINS+b)*2+sub]=values[c]
    this.previous[b]=lx
   }
  }
  return this.output
 }
}
