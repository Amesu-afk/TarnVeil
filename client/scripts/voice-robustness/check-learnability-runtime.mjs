import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {atomicWrite,digest} from './checkpoint.mjs'
import {ConditionedResidualFeatures} from './conditioned-residual-features.mjs'
const root='E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10/voice-learnability-v1-20261023'
const ort=await import('../../node_modules/onnxruntime-web/dist/ort.wasm.min.mjs')
ort.env.wasm.wasmPaths=pathToFileURL(resolve('client/node_modules/onnxruntime-web/dist')+'/').href;ort.env.wasm.numThreads=1;ort.env.logLevel='error'
const read=async name=>{const b=await readFile(resolve(root,'feature-fixture',name));return new Float32Array(b.buffer,b.byteOffset,b.length/4)}
const raw=await read('raw.f32'),neural=await read('neural.f32'),expected=await read('expected.f32'),logits=await read('native-logits.f32'),state=await read('native-hidden.f32')
const model=await readFile(resolve(root,'projection-3000.onnx')),training=JSON.parse(await readFile(resolve(root,'training-result.json')))
assert.equal(digest(model),training.onnxSha256)
const session=await ort.InferenceSession.create(model),builder=new ConditionedResidualFeatures()
let hidden=new Float32Array(96),featureMax=0,logitsMax=0,stateMax=0,first
try{for(let at=0;at<40;at+=2){
 const feature=builder.build(raw.subarray(at*514,(at+2)*514),neural.subarray(at*514,(at+2)*514))
 if(at===0)first=feature.slice()
 for(let i=0;i<8*257;i++)for(let sub=0;sub<2;sub++)featureMax=Math.max(featureMax,Math.abs(feature[i*2+sub]-expected[i*40+at+sub]))
 const r=await session.run({features:new ort.Tensor('float32',feature,[1,8,257,2]),hidden:new ort.Tensor('float32',hidden,[1,1,96])})
 hidden=r.hidden_out.data
 for(let i=0;i<514;i++)logitsMax=Math.max(logitsMax,Math.abs(r.removal_logits.data[i]-logits[at*257+i]))
}
for(let i=0;i<96;i++)stateMax=Math.max(stateMax,Math.abs(hidden[i]-state[i]))
builder.reset();assert.deepEqual(builder.build(raw.subarray(0,1028),neural.subarray(0,1028)),first)
assert(featureMax<2e-5&&logitsMax<1e-5&&stateMax<1e-5,'Native / JS / WASM mismatch')
hidden=new Float32Array(96);let maximumRemoval=0,appliedBins=0
const zeros=new Float32Array(8*257*2)
for(let hop=0;hop<1200;hop++){
 const r=await session.run({features:new ort.Tensor('float32',zeros,[1,8,257,2]),hidden:new ort.Tensor('float32',hidden,[1,1,96])})
 hidden=r.hidden_out.data
 for(const logit of r.removal_logits.data){const p=1/(1+Math.exp(-logit));maximumRemoval=Math.max(maximumRemoval,p);if(p>.1)appliedBins++}
}
const result={modelSha256:digest(model),pythonJavascriptFeatureMaxDifference:featureMax,nativeOnnxVsWasmLogitsMaxDifference:logitsMax,nativeOnnxVsWasmHiddenMaxDifference:stateMax,
 resetExact:true,zeroInput:{seconds:12,maximumPredictedRemovalFraction:maximumRemoval,appliedBins},zeroSafe:appliedBins===0,
 runnerSha256:digest(await readFile(new URL(import.meta.url))),scope:'Streaming Node WASM parity and12s exact-zero mask safety only, not full browser deadlines, quiet-guard audio quality or capture proof.'}
await atomicWrite(resolve(root,'runtime-contract-checks.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result))
}finally{await session.release()}
