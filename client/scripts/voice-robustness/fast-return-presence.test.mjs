import test from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
registerHooks({resolve(s,c,next){try{return next(s,c)}catch(e){if(!s.startsWith('.'))throw e;return next(s+'.ts',c)}}})
const {SpectralReturnPresence}=await import('./fast-spectral-return-presence.ts')
const {LinearReturnEcho:Fast}=await import('./fast-return-echo.ts')
const noise=(n,seed,scale)=>Float32Array.from({length:n},()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return (seed/2**32-.5)*scale})
function voice(at,f0){let v=0;for(let h=2;h<=30;h++)v+=Math.sin(2*Math.PI*at*f0*h/48000)/h;return v*.01}
test('coherent partial returns with either prediction polarity are not declared absent',()=>{
 for(const polarity of [-1,1])for(const scale of [.05,.1,.25,1]){
  const p=new SpectralReturnPresence(),r=new Float32Array(480),x=new Float32Array(480)
  for(let frame=0;frame<200;frame++){for(let i=0;i<480;i++){r[i]=voice(frame*480+i,147)*polarity;x[i]=r[i]*scale}p.update(r,x,true);assert.equal(p.absent,false,`gain=${scale}`)}
 }
})
test('different foreground pitches preserve a coherent return and recover after disappearance',()=>{
 for(const pitch of [131,197,263]){
  const p=new SpectralReturnPresence(),r=new Float32Array(480),x=new Float32Array(480)
  for(let frame=0;frame<500;frame++){
   for(let i=0;i<480;i++){const at=frame*480+i;r[i]=voice(at,173);x[i]=voice(at,pitch)*2+(frame<200||frame>=350?r[i]:0)}
   p.update(r,x,true)
   if(frame===150)assert.equal(p.absent,false)
   if(frame===280)assert.equal(p.absent,true)
   if(frame===450)assert.equal(p.absent,false)
  }
 }
})
test('untrusted path and reset never retain an absence decision',()=>{
 const p=new SpectralReturnPresence(),r=noise(480,42,.1),x=new Float32Array(480)
 for(let n=0;n<30;n++)p.update(r,x,true)
 assert.equal(p.absent,true);assert.equal(p.update(r,x,false),false);p.reset();assert.equal(p.absent,false)
})
test('partial coherent return survives different overlapping foreground voices',()=>{
 for(const scale of [.1,.25,1])for(const pitch of [139,227]){
  const p=new SpectralReturnPresence(),r=new Float32Array(480),x=new Float32Array(480)
  for(let frame=0;frame<180;frame++){
   for(let i=0;i<480;i++){const at=frame*480+i;r[i]=voice(at,173);x[i]=r[i]*scale+voice(at,pitch)}
   p.update(r,x,true);assert.equal(p.absent,false,`gain=${scale},foreground=${pitch}`)
  }
 }
})
test('fast engine preserves unrelated faint input and resets its release state',()=>{
 const r=noise(144000,42,.1),x=noise(144000,91,.000001),p=new Fast(),out=new Float32Array(480)
 for(let at=0;at<r.length;at+=480){p.process(r.subarray(at,at+480),x.subarray(at,at+480),out);assert.deepEqual(out,x.subarray(at,at+480))}
 p.reset();assert.equal(p.spectralReleaseBlocks,0);assert.equal(p.delaySamples,null)
})
