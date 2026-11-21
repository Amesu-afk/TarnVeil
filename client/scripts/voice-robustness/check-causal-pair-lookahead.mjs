// Compare causal prefixes to the complete frozen Python envelope, not to a second
// implementation of the new readiness shortcut.
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {StreamingSpeechProtection} from './streaming-speech-protection.ts'
import {atomicWrite,digest} from './checkpoint.mjs'
const root=resolve(process.argv[2]),fixtures=JSON.parse(await readFile(resolve(root,'oracle-fixtures.json')))
let maximum=0,compared=0,extraKnown=0,prefixes=0
for(const fixture of fixtures.cases){
 const bytes=await readFile(fixture.expected);assert.equal(digest(bytes),fixture.expectedSha256)
 const expected=new Float64Array(bytes.buffer,bytes.byteOffset,bytes.byteLength/8)
 for(const [ni,vi] of fixture.prefixes){
  prefixes++
  const gate=new StreamingSpeechProtection(.5,true,true),old=new StreamingSpeechProtection(.5)
  for(let i=0;i<=ni;i++)for(const g of [gate,old])assert(g.observeSmartNet(fixture.nn[i],i))
  for(let i=0;i<=vi;i++)for(const g of [gate,old])assert(g.observeVad(fixture.vad[i],i))
  for(let sample=0;sample<expected.length&&gate.ready(sample);sample++){
   maximum=Math.max(maximum,Math.abs(gate.gainAt(sample)-expected[sample]));compared++
   if(!old.ready(sample))extraKnown++
  }
  // Exercise render/fallback at both edges of the expanded 10ms interval.
  const from=Math.max(0,ni*480-752-128),input=new Float32Array(128).fill(.02)
  for(let start=from;start<Math.min(expected.length-128,from+768);start+=128){
   const output=new Float32Array(128),gain=new Float32Array(128),unknown=new Float32Array(128)
   gate.render(input,output,start,false,gain,unknown)
   for(let i=0;i<128;i++){
    if(unknown[i])assert.equal(output[i],input[i])
    else assert(Math.abs(output[i]-Math.fround(input[i]*expected[start+i]))<1e-9)
   }
  }
 }
}
assert(maximum<1e-12);assert(extraKnown>0)
const record={cases:fixtures.cases.length,prefixes,comparedKnownSamples:compared,extraKnownSamples:extraKnown,completeOracleMaxDifference:maximum,oracleSha256:fixtures.oracleSha256,scriptSha256:digest(await readFile(new URL(import.meta.url))),scope:'Lossless causal readiness only. Frozen final envelope unchanged across adversarial future onsets and exact thresholds. No browser/device performance claim.'}
await atomicWrite(resolve(root,'oracle-check.json'),JSON.stringify(record,null,2));console.log(JSON.stringify(record))
