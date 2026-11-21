// Synthetic processor contract test. Does NOT load a browser or access a device.
import assert from 'node:assert/strict'
import vm from 'node:vm'
import {readFile} from 'node:fs/promises'
let Processor;const messages=[],context=vm.createContext({Float32Array,currentFrame:0,AudioWorkletProcessor:class{port={onmessage:null,postMessage:m=>messages.push(m)}},registerProcessor:(name,p)=>{assert.equal(name,'mic-click-capture');Processor=p}})
vm.runInContext(await readFile(new URL('./mic-click-capture-worklet.mjs',import.meta.url),'utf8'),context);const node=new Processor(),output=[[new Float32Array(128)]];node.process([[Float32Array.from({length:128},()=>.1)]],output);assert.equal(messages.length,0);node.port.onmessage({data:'start'})
for(let frame=0;frame<4500;frame++){context.currentFrame=128*frame;node.process([[Float32Array.from({length:128},()=>.1),Float32Array.from({length:128},()=>.3)]],output)}
assert.equal(messages.length,121);const chunks=messages.filter(m=>m.chunk);assert.equal(chunks.length,120);assert.ok(chunks.every(m=>m.chunk.length===4800&&m.chunk.every(v=>Math.abs(v-.2)<1e-7)));assert.equal(messages.at(-1).frames,576000);assert.equal(messages.at(-1).firstFrame,0);node.process([[new Float32Array(128)]],output);assert.equal(messages.length,121);console.log('Synthetic capture contract: exact12s, mono downmix, disabled-before-start, stops-once. No real microphone used.')
