import test from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
registerHooks({resolve(s,c,next){try{return next(s,c)}catch(e){if(!s.startsWith('.'))throw e;return next(s+'.ts',c)}}})
const {SpectralReturnPresence}=await import('./spectral-return-presence.ts')
function voice(sample,f0){let v=0;for(let h=2;h<=20;h++)v+=Math.sin(2*Math.PI*sample*f0*h/48000)/h;return v*.01}
test('harmonic return can disappear under a different foreground voice and recover',()=>{
  const p=new SpectralReturnPresence(),r=new Float32Array(480),x=new Float32Array(480)
  let missing=false,recovered=false
  for(let frame=0;frame<800;frame++){
    for(let i=0;i<480;i++){const at=frame*480+i;r[i]=voice(at,180);x[i]=voice(at,235)*2+(frame<300||frame>=600?r[i]:0)}
    p.update(r,x,true)
    if(frame===250)assert.equal(p.absent,false)
    if(frame===400)missing=p.absent
    if(frame===700)recovered=!p.absent
  }
  assert.ok(missing);assert.ok(recovered);p.reset();assert.equal(p.absent,false)
})
test('a coherent quiet return is not mistaken for zero return',()=>{
  for(const scale of [.1,.25,1]){
    const p=new SpectralReturnPresence(),r=new Float32Array(480),x=new Float32Array(480)
    for(let frame=0;frame<200;frame++){for(let i=0;i<480;i++){r[i]=voice(frame*480+i,180);x[i]=r[i]*scale}p.update(r,x,true);assert.equal(p.absent,false)}
  }
})
