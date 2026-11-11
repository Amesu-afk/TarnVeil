import { MessageChannel } from 'node:worker_threads'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as ort from 'onnxruntime-web/wasm'
import { NativeSmartNetTransport, createNativeSmartNetSession } from './smartnetNativeRuntime'

const sha='ddbd499da622d7017316407e7ab9fad310777b0338e7910c70ea3bfaa54b5b44'
const clicksSha='622fcdf43682d3d6a2562360e76a85888e350d391112750ec8a16a9aaeb71d13'
const channels: MessageChannel[]=[]
afterEach(()=>{vi.useRealTimers();for(const c of channels){c.port1.close();c.port2.close()}channels.length=0})
function reply(id:number,body:Uint8Array,status=0):Uint8Array{
  const packet=new Uint8Array(12+body.length),v=new DataView(packet.buffer)
  v.setUint32(0,id,true);v.setUint32(4,status,true);v.setUint32(8,body.length,true);packet.set(body,12);return packet
}
function setup(override?: (op:number,id:number,packet:Uint8Array)=>Uint8Array|null|undefined){
  const c=new MessageChannel();channels.push(c);const requests:Uint8Array[]=[]
  c.port2.onmessage=e=>{
    const packet=e.data as Uint8Array;requests.push(packet)
    const v=new DataView(packet.buffer,packet.byteOffset,packet.byteLength),id=v.getUint32(0,true),op=v.getUint32(4,true)
    const custom=override?.(op,id,packet)
    if(custom===null)return
    if(custom){c.port2.postMessage(custom);return}
    const body=op===1?new TextEncoder().encode(JSON.stringify({sessionId:id,modelSha256:sha,hiddenSize:513,provider:'CPUExecutionProvider'})):op===2?new Uint8Array(new Float32Array(2054).map((_,i)=>i/10000).buffer):new Uint8Array()
    c.port2.postMessage(reply(id,body))
  }
  const transport=new NativeSmartNetTransport({transport:'port',port:c.port1 as unknown as MessagePort})
  return {transport,requests,c}
}
function feeds(){return {spectrum:new ort.Tensor('float32',new Float32Array(1026).fill(.1),[1,1,513,2]),fine_spectrum:new ort.Tensor('float32',new Float32Array(1028).fill(.2),[1,1,2,257,2]),hidden:new ort.Tensor('float32',new Float32Array(513).fill(.3),[1,1,513]),previous_log_magnitude:new ort.Tensor('float32',new Float32Array(513).fill(.4),[1,513])}}
describe('native SmartNet binary boundary',()=>{
  it('expires a stalled native startup in time for the existing WASM fallback',async()=>{
    vi.useFakeTimers()
    const s=setup(()=>null),pending=s.transport.request(1,new Uint8Array(4))
    const result=Promise.allSettled([pending])
    let settled=false;void result.then(()=>{settled=true})
    await vi.advanceTimersByTimeAsync(2_999)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect((await result)[0].status).toBe('rejected')
    await expect(s.transport.request(1,new Uint8Array(4))).rejects.toThrow('unavailable')
  })
  it('validates frozen identity and preserves tensor order, full recurrent state and output views',async()=>{
    const s=setup(),session=await createNativeSmartNetSession(s.transport,'https://example.test/smartnet/quality-v5.onnx')
    expect(session?.runtimeKind).toBe('native-cpu');expect(session?.inputMetadata[2]).toMatchObject({shape:[1,1,513]})
    const output=await session!.run(feeds())
    const input=new Float32Array(s.requests[1].buffer,s.requests[1].byteOffset+16)
    expect([input[0],input[1026],input[2054],input[2567]]).toEqual([Math.fround(.1),Math.fround(.2),Math.fround(.3),Math.fround(.4)])
    expect(output.enhanced.data).toHaveLength(1028);expect(output.hidden_out.data).toHaveLength(513);expect(output.log_magnitude_out.data).toHaveLength(513)
    expect(output.hidden_out.data[0]).toBe(Math.fround(.1028));await session!.release();s.transport.close()
  })
  it('rejects another model hash and closes the entire transport',async()=>{
    const s=setup((op,id)=>op===1?reply(id,new TextEncoder().encode(JSON.stringify({sessionId:id,modelSha256:'wrong',hiddenSize:513,provider:'CPUExecutionProvider'}))):null)
    await expect(createNativeSmartNetSession(s.transport,'/quality-v5.onnx')).rejects.toThrow('identity')
    await expect(s.transport.request(1,new Uint8Array(4))).rejects.toThrow('unavailable')
  })
  it('rejects malformed output length before it can enter synthesis',async()=>{
    const s=setup((op,id)=>op===2?reply(id,new Uint8Array(4)):undefined)
    const session=await createNativeSmartNetSession(s.transport,'/quality-v5.onnx')
    await expect(session!.run(feeds())).rejects.toThrow('output size');s.transport.close()
  })
  it('rejects nonfinite input without sending an inference request',async()=>{
    const s=setup(),session=await createNativeSmartNetSession(s.transport,'/quality-v5.onnx'),input=feeds()
    const state=input.hidden.data as Float32Array
    state[512]=NaN
    await expect(session!.run(input)).rejects.toThrow('tensor');expect(s.requests).toHaveLength(1);s.transport.close()
  })
  it('bounds pending requests and rejects all of them on an unknown reply',async()=>{
    const s=setup(()=>null),one=s.transport.request(1,new Uint8Array(4)),two=s.transport.request(1,new Uint8Array(4))
    const rejected=Promise.allSettled([one,two])
    await expect(s.transport.request(1,new Uint8Array(4))).rejects.toThrow('queue')
    s.c.port2.postMessage(reply(999,new Uint8Array()))
    expect((await rejected).every(r=>r.status==='rejected')).toBe(true)
  })
  it('uses the legacy browser path for unsupported checkpoints without opening a native session',async()=>{
    const s=setup();expect(await createNativeSmartNetSession(s.transport,'/smartnet-v33-rooms.onnx')).toBeNull();expect(s.requests).toHaveLength(0);s.transport.close()
  })
  it('loads the current model and carries all three speech logits through the native protocol',async()=>{
    const s=setup((op,id)=>{
      if(op===1)return reply(id,new TextEncoder().encode(JSON.stringify({sessionId:id,modelSha256:clicksSha,hiddenSize:512,auxiliaryOutputs:3,provider:'CPUExecutionProvider'})))
      if(op===2)return reply(id,new Uint8Array(new Float32Array(1028+512+513+3).map((_,i)=>i/10000).buffer))
      return undefined
    })
    const session=await createNativeSmartNetSession(s.transport,'/smartnet-v54-clicks-v1.onnx')
    const input=feeds();input.hidden=new ort.Tensor('float32',new Float32Array(512).fill(.3),[1,1,512])
    const result=await session!.run(input)
    expect(new DataView(s.requests[0].buffer,s.requests[0].byteOffset).getUint32(12,true)).toBe(2)
    expect(result.log_magnitude_out.data).toHaveLength(513)
    expect(result.auxiliary_logits.dims).toEqual([1,1,3])
    expect(Array.from(result.auxiliary_logits.data as Float32Array)).toEqual([2053,2054,2055].map(i=>Math.fround(i/10000)))
    await session!.release();s.transport.close()
  })
  it('rejects a helper that cannot provide current model speech logits before running audio',async()=>{
    const s=setup((op,id)=>op===1?reply(id,new TextEncoder().encode(JSON.stringify({sessionId:id,modelSha256:clicksSha,hiddenSize:512,provider:'CPUExecutionProvider'}))):undefined)
    await expect(createNativeSmartNetSession(s.transport,'/smartnet-v54-clicks-v1.onnx')).rejects.toThrow('identity')
    expect(s.requests).toHaveLength(1);s.transport.close()
  })
  it('rejects a truncated current model output instead of accepting missing speech logits',async()=>{
    const s=setup((op,id)=>op===1?reply(id,new TextEncoder().encode(JSON.stringify({sessionId:id,modelSha256:clicksSha,hiddenSize:512,auxiliaryOutputs:3,provider:'CPUExecutionProvider'}))):op===2?reply(id,new Uint8Array((1028+512+513)*4)):undefined)
    const session=await createNativeSmartNetSession(s.transport,'/smartnet-v54-clicks-v1.onnx')
    const input=feeds();input.hidden=new ort.Tensor('float32',new Float32Array(512),[1,1,512])
    await expect(session!.run(input)).rejects.toThrow('output size');s.transport.close()
  })
})
