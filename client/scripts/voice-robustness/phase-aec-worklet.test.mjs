import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import vm from 'node:vm'
const bytes=await readFile(new URL('./phase-aec-worklet.mjs',import.meta.url),'utf8')
class BlockFilter {
 state='active';delaySamples=null;updates=0;frames=0
 reset(){}
 process(r,x,y){let mean=0;for(const v of r)mean+=v;mean/=480;this.frames++;mean*=1+(this.frames%10)*.01;for(let i=0;i<480;i++)y[i]=x[i]-mean}
}
function make(){
 let Processor;const messages=[]
 const context={currentFrame:0,Float32Array,AudioWorkletProcessor:class{port={onmessage:null,postMessage(v){messages.push(v)}}},SilenceSafeReturnEcho:BlockFilter,registerProcessor:(_,p)=>Processor=p}
 vm.runInNewContext(bytes.replace(/^import[^\r\n]+[\r\n]/,''),context)
 return{p:new Processor(),context,messages}
}
test('declared capture phase reconstructs block-dependent output at every128/480 phase',()=>{
 for(let quantum=4;quantum<=18;quantum++){
  const {p,context,messages}=make(),origin=2048,start=quantum*128,n=8192,input=new Float32Array(n),live=new Float32Array(n)
  for(let i=start+512;i<n;i++)input[i]=Math.sin(i*.031)*.2
  for(let at=0;at<n;at+=128){context.currentFrame=origin+at;const block=input.subarray(at,at+128),out=new Float32Array(128);p.process([[block],[block]],[[out]]);live.set(out,at)}
  p.port.onmessage({data:'stats'});assert.equal(messages.at(-1).firstProcessFrame,origin)
  const captureStartFrame=origin+start,phase=captureStartFrame-messages.at(-1).firstProcessFrame-480,length=3840,total=Math.ceil((length+phase)/480)*480,r=new Float32Array(total),x=new Float32Array(total),output=new Float32Array(total)
  for(let i=0;i<length;i++){const source=start+i-480;r[phase+i]=x[phase+i]=source>=0?input[source]:0}
  const filter=new BlockFilter();for(let at=0;at<total;at+=480)filter.process(r.subarray(at,at+480),x.subarray(at,at+480),output.subarray(at,at+480))
  assert.deepEqual(output.subarray(phase,phase+length-480),live.subarray(start,start+length-480),`phase=${phase}`)
 }
})
test('reset records the new first processing frame',()=>{
 const {p,context,messages}=make(),z=new Float32Array(128)
 context.currentFrame=128;p.process([[z],[z]],[[new Float32Array(128)]]);p.port.onmessage({data:'reset'})
 context.currentFrame=2048;p.process([[z],[z]],[[new Float32Array(128)]]);p.port.onmessage({data:'stats'});assert.equal(messages.at(-1).firstProcessFrame,2048)
})
