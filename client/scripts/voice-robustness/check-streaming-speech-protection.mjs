import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {StreamingSpeechProtection} from './streaming-speech-protection.ts'
const root=resolve(process.argv[2]),fixtures=JSON.parse(await readFile(resolve(root,'envelope-fixtures.json'))),results=[]
for(const fixture of fixtures){const bytes=await readFile(fixture.expected),expected=new Float64Array(bytes.buffer,bytes.byteOffset,bytes.length/8),gate=new StreamingSpeechProtection(.5)
 fixture.silero.forEach((p,i)=>assert(gate.observeVad(p,i)));fixture.smartnet.forEach((p,i)=>assert(gate.observeSmartNet(p,i)))
 let maximum=0;for(let i=0;i<expected.length;i++)maximum=Math.max(maximum,Math.abs(gate.gainAt(i)-expected[i]));assert(maximum<1e-12,fixture.id+' '+maximum)
 const snapshot=gate.stats(),sampled=[];for(let i=0;i<expected.length;i+=37)sampled.push(gate.gainAt(i));gate.reset();assert.equal(gate.stats().renderedSamples,0);fixture.silero.forEach((p,i)=>gate.observeVad(p,i));fixture.smartnet.forEach((p,i)=>gate.observeSmartNet(p,i));for(let i=0,j=0;i<expected.length;i+=37,j++)assert.equal(gate.gainAt(i),sampled[j]);results.push({id:fixture.id,independentFrozenPythonEnvelopeMaxDifference:maximum,resetExact:true,spans:snapshot.retainedSpans})
}
const input=new Float32Array(128).fill(.02),output=new Float32Array(128),gate=new StreamingSpeechProtection(.5)
gate.render(input,output,0);assert.deepEqual(output,input);assert.equal(gate.unknownSamples,128)
assert(!gate.observeVad(.8,1));assert.equal(gate.failed,'vad-sequence');gate.render(input,output,128);assert.deepEqual(output,input);assert.equal(gate.fallbackSamples,128)
gate.reset();for(let i=0;i<100;i++){gate.observeVad(0,i);gate.observeSmartNet(0,i)};gate.render(input,output,1000);assert(output.every(v=>Math.abs(v-.02*gate.floor)<1e-8));gate.render(input,output,1200,true);assert.deepEqual(output,input)
gate.reset();for(let i=0;i<100;i++){gate.observeVad(1,i);gate.observeSmartNet(1,i)}gate.render(input,output,1000);assert.deepEqual(input,output)
// The optional timing trace must not change any audio or readiness decision.
const plain=new StreamingSpeechProtection(.5),traced=new StreamingSpeechProtection(.5,true)
for(let hop=0;hop<400;hop++){
 if(hop%3===0)for(const g of [plain,traced])g.observeVad((hop%17)/16,hop/3)
 for(const g of [plain,traced])g.observeSmartNet((hop%11)/10,hop)
 const start=hop*480-500,a=new Float32Array(128),b=new Float32Array(128)
 plain.render(input,a,start);traced.render(input,b,start);assert.deepEqual(a,b)
}
assert.equal(plain.unknownSamples,traced.unknownSamples)
const trace=traced.stats().deadlineTrace;assert.equal(trace.unknownVadOnly+trace.unknownNnOnly+trace.unknownBoth,traced.unknownSamples)
assert(trace.misses.length>0);traced.reset();assert.equal(traced.stats().deadlineTrace.misses.length,0)
console.log(JSON.stringify({fixtures:results,lateEvidenceKeepsAudioExact:true,invalidSequenceKeepsAudioExact:true,zeroSpeechAttenuates:true,speechProtectionKeepsAudioExact:true,scope:'Independent frozen-envelope parity plus speech-preserving fallback/reset; browser scheduling is separately measured.'}))
