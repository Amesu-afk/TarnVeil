import test from 'node:test'
import assert from 'node:assert/strict'
import {sharpenEstimatedNoise} from './smartnet-postfilter.mjs'

test('zero beta and equal/boosted bins are exactly unchanged',()=>{
 const raw=Float32Array.of(.4,.3,0,0,.1,.2),out=Float32Array.of(.4,.3,0,0,.2,.4),before=out.slice()
 sharpenEstimatedNoise(raw,out,0);assert.deepEqual(out,before)
 sharpenEstimatedNoise(raw,out,.1);assert.deepEqual(out,before)
})
test('extra attenuation cannot add energy or rotate the model phase',()=>{
 const raw=Float32Array.of(1,.2,.3,.5),out=Float32Array.of(.1,-.02,-.03,.05),old=out.slice()
 sharpenEstimatedNoise(raw,out,.1)
 for(let i=0;i<out.length;i+=2){
  assert.ok(out[i]**2+out[i+1]**2<=old[i]**2+old[i+1]**2)
  assert.ok(Math.abs(old[i]*out[i+1]-old[i+1]*out[i])<1e-9)
 }
})
test('processing one frame cannot depend on another frame',()=>{
 const raw=Float32Array.of(1,0),a=Float32Array.of(.1,.02),b=a.slice()
 sharpenEstimatedNoise(raw,a,.02)
 sharpenEstimatedNoise(Float32Array.of(2,1),Float32Array.of(.01,.02),.1)
 sharpenEstimatedNoise(raw,b,.02);assert.deepEqual(a,b)
})
