// Float64 rolling power, periodically re-summed, with Float32 feature outputs.
export class WaveReconstructionFeatures {
 constructor(){this.history=new Float64Array(960);this.cursor=0;this.energy=0}
 reset(){this.history.fill(0);this.cursor=0;this.energy=0}
 build(raw,processed){
  if(raw.length!==processed.length)throw Error('Aligned raw/processed samples required')
  const length=raw.length,features=new Float32Array(3*length),scale=new Float32Array(length)
  for(let i=0;i<length;i++){
   const x=raw[i],y=processed[i],power=x*x+y*y
   this.energy+=power-this.history[this.cursor];this.history[this.cursor]=power;this.cursor++
   if(this.cursor===960){this.cursor=0;this.energy=0;for(const value of this.history)this.energy+=value}
   const s=Math.fround(Math.sqrt(Math.max(0,this.energy)/960+1e-12));scale[i]=s
   const xn=Math.fround(x/s),yn=Math.fround(y/s)
   // NumPy applies these element-wise operations in Float32.
   const ratio=Math.fround(s/.01),level=Math.fround(Math.max(-3,Math.min(3,Math.fround(Math.log10(ratio))))/3)
   features[i]=xn;features[length+i]=yn;features[2*length+i]=Math.fround(xn*level)
  }
  return {features,scale}
 }
}

