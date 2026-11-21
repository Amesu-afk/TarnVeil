import {readFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {atomicWrite,digest} from './checkpoint.mjs'
const root=resolve('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10',process.argv.includes('--neural-basis')?'voice-neural-basis-residual-20261023':'voice-conditioned-residual-v2-20261023')
const ort=await import('../../node_modules/onnxruntime-web/dist/ort.wasm.min.mjs')
ort.env.wasm.wasmPaths=pathToFileURL(resolve('client/node_modules/onnxruntime-web/dist')+'/').href
ort.env.wasm.numThreads=1;ort.env.logLevel='error'
const read=async name=>{const b=await readFile(resolve(root,'feature-fixture',name));return new Float32Array(b.buffer,b.byteOffset,b.length/4)}
const source=await read('expected.f32'),mask=await read('native-mask.f32'),logits=await read('native-logits.f32'),state=await read('native-hidden.f32')
const model=await readFile(resolve(root,'conditioned-3000.onnx')),session=await ort.InferenceSession.create(model)
let hidden=new Float32Array(96),maskMax=0,logitsMax=0,stateMax=0
try{for(let at=0;at<40;at+=2){
 const features=new Float32Array(8*257*2)
 for(let i=0;i<8*257;i++){features[i*2]=source[i*40+at];features[i*2+1]=source[i*40+at+1]}
 const r=await session.run({features:new ort.Tensor('float32',features,[1,8,257,2]),hidden:new ort.Tensor('float32',hidden,[1,1,96])})
 hidden=r.hidden_out.data
 for(let i=0;i<1028;i++)maskMax=Math.max(maskMax,Math.abs(r.correction_mask.data[i]-mask[at*514+i]))
 for(let i=0;i<2;i++)logitsMax=Math.max(logitsMax,Math.abs(r.confidence_logits.data[i]-logits[at+i]))
}
for(let i=0;i<96;i++)stateMax=Math.max(stateMax,Math.abs(hidden[i]-state[i]))
}finally{await session.release()}
if(![maskMax,logitsMax,stateMax].every(x=>Number.isFinite(x)&&x<1e-5))throw Error('Native / WASM mismatch '+JSON.stringify({maskMax,logitsMax,stateMax}))
const result={modelSha256:digest(model),maskMax,logitsMax,stateMax,passed:true,scope:'Native ONNX vs streaming WASM on 40 fixed fine frames; no audio quality or deadline acceptance.'}
await atomicWrite(resolve(root,'wasm-export-checks.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result))
