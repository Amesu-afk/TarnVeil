import {test} from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
registerHooks({resolve(s,c,next){try{return next(s,c)}catch(e){if(!s.startsWith('.'))throw e;return next(s+'.ts',c)}}})
const {LinearReturnEcho}=await import('./linear-return-echo.ts')
function noise(length,seed,scale){
  const a=new Float32Array(length)
  for(let i=0;i<length;i++){seed=(Math.imul(seed,1664525)+1013904223)|0;a[i]=(((seed>>>0)/2147483648)-1)*scale}
  return a
}
function run(processor,reference,incoming){
  const out=new Float32Array(incoming.length)
  for(let at=0;at<out.length;at+=480)processor.process(reference.subarray(at,at+480),incoming.subarray(at,at+480),out.subarray(at,at+480))
  return out
}
function energy(x){return x.reduce((s,v)=>s+v*v,0)}
test('freezes adaptation when independent speech starts, retaining established echo subtraction',()=>{
  const n=8*48000,reference=noise(n,23,.05),desired=noise(n,51,.025),echo=new Float32Array(n),input=new Float32Array(n)
  desired.fill(0,0,3*48000)
  for(let i=3840;i<n;i++)echo[i]=reference[i-3840]*.3
  for(let i=0;i<n;i++)input[i]=desired[i]+echo[i]
  const p=new LinearReturnEcho(),out=run(p,reference,input),error=out.map((v,i)=>v-desired[i])
  const improvement=10*Math.log10(energy(echo.subarray(4*48000))/energy(error.subarray(4*48000)))
  assert.ok(improvement>12,`Double-talk improvement ${improvement} dB`)
  assert.equal(p.state,'active')
})
test('unrelated ordinary and quiet audio is bit-exact without enrollment',()=>{
  for(const scale of [.05,.00005]){
    const x=noise(3*48000,17,scale),y=noise(3*48000,99,scale)
    assert.deepEqual(run(new LinearReturnEcho(),x,y),y)
  }
})
test('supports a zero-delay return without a spurious 16-sample offset',()=>{
  const x=noise(4*48000,37,.05),y=x.map(v=>v*.3),out=run(new LinearReturnEcho(),x,y)
  assert.ok(energy(out.subarray(2*48000))<energy(y.subarray(2*48000))*1e-4)
})
test('a new source generation cannot inherit a learned echo or poisoned input',()=>{
  const p=new LinearReturnEcho(),x=noise(3*48000,101,.05)
  run(p,x,x.map(v=>v*.3));assert.notEqual(p.delaySamples,null);p.reset()
  const bad=new Float32Array(480);bad[1]=NaN
  assert.throws(()=>p.process(bad,new Float32Array(480),new Float32Array(480)),/Invalid audio/)
  const other=noise(x.length,199,.03)
  assert.deepEqual(run(p,x,other),other)
})
