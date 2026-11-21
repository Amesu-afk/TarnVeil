// Local research worker. One pinned generic Silero session, no network audio.
import * as ort from '/ort/ort.wasm.min.mjs'
let session,port=null,state=new Float32Array(256),context=new Float32Array(64),generation=0,epoch=0,busy=false,next=0
const queue=[],times=[]
function reset(gen){generation=gen;epoch++;state=new Float32Array(256);context=new Float32Array(64);queue.length=0;next=0;times.length=0}
async function drain(){if(busy)return;busy=true
 try{while(queue.length){const item=queue.shift(),token=epoch;try{
  const input=new Float32Array(576);input.set(context)
  for(let i=0;i<512;i++)input[64+i]=Math.max(-1,Math.min(1,item.samples[i*3]*8))
  const started=performance.now(),result=await session.run({input:new ort.Tensor('float32',input,[1,576]),state:new ort.Tensor('float32',state,[2,1,128]),sr:new ort.Tensor('int64',new BigInt64Array([16000n]),[])})
  if(token!==epoch||item.generation!==generation)continue
  const probability=Number(result[session.outputNames[0]].data[0]),updated=result[session.outputNames[1]].data
  if(!Number.isFinite(probability)||probability<0||probability>1||updated.length!==256||!updated.every(Number.isFinite))throw Error('Invalid VAD output')
  state=new Float32Array(updated);context=input.slice(-64);times.push(performance.now()-started)
  port?.postMessage({type:'vad-result',generation,sequence:item.sequence,probability})
  if(times.length===300){const v=times.slice().sort((a,b)=>a-b);self.postMessage({type:'metrics',p50:v[150],p95:v[285],max:v.at(-1),count:v.length});times.length=0}
 }catch(error){if(token===epoch){port?.postMessage({type:'vad-failure',generation,reason:String(error)});self.postMessage({type:'failure',reason:String(error)});queue.length=0}}
 }}finally{busy=false}
}
function receive(event){const d=event.data
 if(d?.type==='reset'){if(Number.isSafeInteger(d.generation)&&d.generation>=generation)reset(d.generation);return}
 if(d?.type!=='vad-block'||d.generation!==generation)return
 if(d.sequence!==next||!(d.samples instanceof Float32Array)||d.samples.length!==1536||!d.samples.every(Number.isFinite)||queue.length>=4){port?.postMessage({type:'vad-failure',generation,reason:'vad-input-or-overrun'});return}
 next++;queue.push(d);void drain()
}
self.onmessage=async event=>{const d=event.data
 try{
  if(d.type==='initialize'){ort.env.wasm.wasmPaths=d.ortBase;ort.env.wasm.numThreads=1;ort.env.logLevel='error';session=await ort.InferenceSession.create(d.modelUrl,{executionProviders:['wasm'],graphOptimizationLevel:'all'});for(let i=0;i<3;i++){await session.run({input:new ort.Tensor('float32',new Float32Array(576),[1,576]),state:new ort.Tensor('float32',new Float32Array(256),[2,1,128]),sr:new ort.Tensor('int64',new BigInt64Array([16000n]),[])})}reset(0);self.postMessage({type:'ready'})}
  if(d.type==='connect'){port?.close();port=d.port;port.onmessage=receive;port.start();self.postMessage({type:'channel-ready'})}
  if(d.type==='research-failure'){port?.postMessage({type:'vad-failure',generation,reason:'injected-vad-failure'});self.postMessage({type:'failure',reason:'injected-vad-failure',researchInjection:true})}
  if(d.type==='disconnect'){port?.close();port=null;reset(generation+1)}
 }catch(error){self.postMessage({type:'error',message:String(error)})}
}
