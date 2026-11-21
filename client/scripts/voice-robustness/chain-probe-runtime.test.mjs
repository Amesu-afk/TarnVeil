import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import {captureCode,encodeCapture,opusSdp} from './chain-probe-runtime.mjs'
test('capture encoding keeps channel order and global first-frame timestamp',()=>{
 let Type;const messages=[],context={currentFrame:256,Float32Array,AudioWorkletProcessor:class{port={onmessage:null,postMessage(v){messages.push(v)}}},registerProcessor:(_,p)=>Type=p};vm.runInNewContext(captureCode,context);const p=new Type();p.port.onmessage({data:'start'});p.process([[new Float32Array(128).fill(.1)],[new Float32Array(128).fill(.2)]],[[new Float32Array(128)]]);p.port.onmessage({data:'finish'});assert.equal(messages.at(-1).firstFrame,256)
 const {payload,count}=encodeCapture([messages[0].channels],2),header=new DataView(payload);assert.equal(count,128);assert.equal(header.getUint32(8,true),2);assert.equal(new Float32Array(payload,12,128)[0],Math.fround(.1));assert.equal(new Float32Array(payload,12+128*4,128)[0],Math.fround(.2))
})
test('Opus comparison uses the same64k mono FEC parameters',()=>{const s=opusSdp('a=rtpmap:111 opus/48000/2\r\na=fmtp:111 minptime=10;stereo=1;maxaveragebitrate=32000\r\n');assert.match(s,/maxaveragebitrate=64000/);assert.match(s,/stereo=0/);assert.match(s,/useinbandfec=1/);assert.doesNotMatch(s,/32000/)})
