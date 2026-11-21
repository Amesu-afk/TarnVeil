import {readFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {atomicWrite,digest} from './checkpoint.mjs'
const root='E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10/voice-projective-residual-20261023'
const ort=await import('../../node_modules/onnxruntime-web/dist/ort.wasm.min.mjs')
ort.env.wasm.wasmPaths=pathToFileURL(resolve('client/node_modules/onnxruntime-web/dist')+'/').href;ort.env.wasm.numThreads=1;ort.env.logLevel='error'
const read=async name=>{const b=await readFile(resolve(root,'feature-fixture',name));return new Float32Array(b.buffer,b.byteOffset,b.length/4)}
const features=await read('expected.f32'),logits=await read('native-logits.f32'),state=await read('native-hidden.f32')
const model=await readFile(resolve(root,'projection-4000.onnx')),session=await ort.InferenceSession.create(model)
let hidden=new Float32Array(96),logitsMax=0,stateMax=0
try{for(let at=0;at<40;at+=2){
 const block=new Float32Array(8*257*2)
 for(let i=0;i<8*257;i++){block[i*2]=features[i*40+at];block[i*2+1]=features[i*40+at+1]}
 const r=await session.run({features:new ort.Tensor('float32',block,[1,8,257,2]),hidden:new ort.Tensor('float32',hidden,[1,1,96])})
 hidden=r.hidden_out.data
 for(let i=0;i<514;i++)logitsMax=Math.max(logitsMax,Math.abs(r.removal_logits.data[i]-logits[at*257+i]))
}
for(let i=0;i<96;i++)stateMax=Math.max(stateMax,Math.abs(hidden[i]-state[i]))
}finally{await session.release()}
if(![logitsMax,stateMax].every(v=>Number.isFinite(v)&&v<1e-5))throw Error('Native/WASM mismatch '+JSON.stringify({logitsMax,stateMax}))
const result={modelSha256:digest(model),logitsMax,stateMax,passed:true,scope:'Trained native streaming ONNX vs WASM; no audio-quality acceptance.'}
await atomicWrite(resolve(root,'wasm-export-checks.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result))
