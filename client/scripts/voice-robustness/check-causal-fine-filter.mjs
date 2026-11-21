import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {CausalFineFilter} from './causal-fine-filter.ts'
const root=resolve(process.argv[2]),plan=JSON.parse(await readFile(resolve(root,'dsp-fixtures.json')))
const f32=async p=>{const b=await readFile(resolve(root,p));return new Float32Array(b.buffer,b.byteOffset,b.byteLength/4)}
const raw=await f32('raw.f32'),base=await f32('base.f32'),c=await f32('coefficients.f32'),gold=await f32('expected.f32'),dsp=new CausalFineFilter(),output=base.slice();let max=0
for(let at=0;at<raw.length;at+=1028){const hop=at/1028;dsp.apply(raw.subarray(at,at+1028),output.subarray(at,at+1028),c.subarray(hop*5140,(hop+1)*5140))}
for(let i=0;i<gold.length;i++)max=Math.max(max,Math.abs(gold[i]-output[i]));assert(max<1e-7)
dsp.reset();const reset=base.subarray(0,1028).slice();dsp.apply(raw.subarray(0,1028),reset,c.subarray(0,5140));assert.deepEqual(reset,output.subarray(0,1028))
const zero=raw.subarray(0,1028).slice(),copy=zero.slice();dsp.reset();dsp.apply(zero,copy,new Float32Array(5140));assert.deepEqual(copy,zero)
assert.throws(()=>dsp.apply(new Float32Array(1),new Float32Array(1028),new Float32Array(5140)))
console.log(JSON.stringify({pythonFloat32MaxDifference:max,resetExact:true,zeroCorrectionExact:true,shapeRejects:true,scope:plan.scope}))
