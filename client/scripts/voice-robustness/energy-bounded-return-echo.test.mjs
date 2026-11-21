import test from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
registerHooks({resolve(s,c,next){try{return next(s,c)}catch(e){if(!s.startsWith('.'))throw e;return next(s+'.ts',c)}}})
const {EnergyBoundedReturnEcho}=await import('./energy-bounded-return-echo.ts')
const power=x=>x.reduce((s,v)=>s+v*v,0)
test('disappeared return cannot create sound from silence',()=>{
  const input=new Float32Array(480),output=Float32Array.from({length:480},(_,i)=>.1*Math.sin(i*.1))
  assert.equal(EnergyBoundedReturnEcho.boundSubtraction(input,output),true)
  assert.ok(output.every(v=>v===0))
})
test('arbitrary subtraction never increases block energy; useful subtraction is unchanged',()=>{
  let seed=5731;const random=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/2**32-.5)
  for(let n=0;n<200;n++){
    const input=Float32Array.from({length:480},random),output=Float32Array.from(input,v=>v-random()*4)
    EnergyBoundedReturnEcho.boundSubtraction(input,output);assert.ok(power(output)<=power(input)*(1+1e-7))
    const good=Float32Array.from(input,v=>v*.1),copy=good.slice();assert.equal(EnergyBoundedReturnEcho.boundSubtraction(input,good),false);assert.deepEqual(good,copy)
  }
})
test('invalid values are rejected and reset clears the bound counter',()=>{
  assert.throws(()=>EnergyBoundedReturnEcho.boundSubtraction(new Float32Array([NaN]),new Float32Array(1)))
  const filter=new EnergyBoundedReturnEcho();filter.boundedBlocks=10;filter.reset();assert.equal(filter.boundedBlocks,0);assert.equal(filter.delaySamples,null)
})
