import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import vm from 'node:vm'
const variants=await Promise.all(['sender-aec-worklet.mjs','paired-aec-worklet.mjs'].map(async name=>({name,bytes:await readFile(new URL('./'+name,import.meta.url),'utf8')})))
function bridge(bytes,fail=false){
  let Processor
  class Filter{state='active';delaySamples=null;updates=0;reset(){}process(r,x,y){if(fail)throw Error('fixture engine failure');y.set(x)}}
  const context={Float32Array,AudioWorkletProcessor:class{port={onmessage:null,postMessage(){}}},SilenceSafeReturnEcho:Filter,registerProcessor:(_,p)=>Processor=p}
  vm.runInNewContext(bytes.replace(/^import[^\r\n]+[\r\n]/,''),context)
  return new Processor()
}
function feed(p,n=4096){const output=new Float32Array(n),input=Float32Array.from({length:n},(_,i)=>(i+1)/10000)
  for(let at=0;at<n;at+=128){const block=input.subarray(at,at+128),out=[new Float32Array(128)];p.process([[block],[block]],[out]);output.set(out[0],at)}return{output,input}}
for(const {name,bytes}of variants){
test(name+': frame bridge has exactly480 samples delay across128-sample boundaries',()=>{const {input,output}=feed(bridge(bytes));assert.ok(output.subarray(0,480).every(v=>v===0));assert.deepEqual(output.subarray(480),input.subarray(0,input.length-480))})
test(name+': failed engine retains the same delayed dry timeline',()=>{const p=bridge(bytes,true),{input,output}=feed(p);assert.deepEqual(output.subarray(480),input.subarray(0,input.length-480));assert.match(p.failure,/fixture engine failure/)})
test(name+': reset clears queued samples from a previous source',()=>{const p=bridge(bytes);feed(p);p.port.onmessage({data:'reset'});const {input,output}=feed(p);assert.ok(output.subarray(0,480).every(v=>v===0));assert.deepEqual(output.subarray(480),input.subarray(0,input.length-480))})
}
