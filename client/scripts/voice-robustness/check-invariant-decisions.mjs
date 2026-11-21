import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {StreamingSpeechProtection} from './streaming-speech-protection.ts'
import {atomicWrite,digest} from './checkpoint.mjs'
const root=resolve(process.argv[2]),fixtures=JSON.parse(await readFile(resolve(root,'oracle-fixtures.json')))
let checked=0,unity=0,zeros=0,unknown=0
for(const f of fixtures.cases){const bytes=await readFile(f.expected),expected=new Float64Array(bytes.buffer,bytes.byteOffset,bytes.byteLength/8)
 for(const[ni,vi]of f.prefixes){const g=new StreamingSpeechProtection(.5,true,true,true)
  for(let i=0;i<=ni;i++)g.observeSmartNet(f.nn[i],i)
  for(let i=0;i<=vi;i++)g.observeVad(f.vad[i],i)
  const start=Math.max(0,Math.min(ni*480-512,vi*1536)-256)
  for(let at=start;at<Math.min(start+2048,expected.length-128);at+=128){
   const x=Float32Array.from({length:128},(_,i)=>i%3===0?0:.02),y=new Float32Array(128),flags=new Float32Array(128)
   g.render(x,y,at,false,undefined,flags)
   for(let i=0;i<128;i++){checked++;if(flags[i]===1){unknown++;assert.equal(y[i],x[i])}else if(flags[i]===3){zeros++;assert.equal(x[i],0);assert.equal(y[i],0)}else assert(Math.abs(y[i]-Math.fround(x[i]*expected[at+i]))<1e-9)}
  }
  unity+=g.stats().protectedUnitySamples
 }
}
assert(zeros>0&&unity>0&&unknown>0)
const g=new StreamingSpeechProtection(.5,true,true,true),x=new Float32Array(128).fill(1e-30),y=new Float32Array(128),flags=new Float32Array(128)
g.render(x,y,1000,false,undefined,flags);assert(flags.every(v=>v===1));assert.deepEqual(x,y)
g.fail('test');x.fill(0);g.render(x,y,1128,false,undefined,flags);assert(flags.every(v=>v===2))
g.reset();assert.equal(g.stats().invariantZeroSamples,0);assert.equal(g.stats().protectedUnitySamples,0)
const result={checkedSamples:checked,lateEvidenceUnitySamples:unity,lateEvidenceExactZeroSamples:zeros,unresolvedNonzeroSamples:unknown,tinyNonzeroIsNotZero:true,failureStillFallback:true,oracleSha256:fixtures.oracleSha256,scriptSha256:digest(await readFile(new URL(import.meta.url))),scope:'Exact zero and already-unity decisions invariant to every future protection addition; late zero evidence remains explicitly flagged3. No amplitude floor or speech threshold change.'}
await atomicWrite(resolve(root,'invariant-check.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result))
