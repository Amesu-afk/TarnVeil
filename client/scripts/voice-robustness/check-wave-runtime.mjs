import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {WaveReconstructionFeatures} from './wave-reconstruction-features.mjs'
import {atomicWrite,digest} from './checkpoint.mjs'
const root=resolve('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10',process.argv.includes('--curriculum')?'voice-wave-reconstruction-v4-20261023':process.argv.includes('--balanced-tasks')?'voice-wave-reconstruction-v3-20261023':process.argv.includes('--current-basis')?'voice-wave-reconstruction-v2-20261023':'voice-wave-reconstruction-v1-20261023'),preflight=process.argv.includes('--features-only'),folder=resolve(root,preflight?'preflight-features':'runtime-fixture')
const read=async name=>{const b=await readFile(resolve(folder,name));return new Float32Array(b.buffer.slice(b.byteOffset,b.byteOffset+b.length))}
const raw=await read('raw.f32'),processed=await read('processed.f32'),expected=await read('features.f32'),expectedScale=await read('scale.f32'),builder=new WaveReconstructionFeatures()
// Different delivery chunk sizes must not change causal feature history.
const features=new Float32Array(3*raw.length),scale=new Float32Array(raw.length)
for(let at=0;at<raw.length;at+=128){const end=Math.min(raw.length,at+128),r=builder.build(raw.subarray(at,end),processed.subarray(at,end));scale.set(r.scale,at);for(let c=0;c<3;c++)features.set(r.features.subarray(c*(end-at),(c+1)*(end-at)),c*raw.length+at)}
let featureMax=0,scaleMax=0
for(let i=0;i<features.length;i++)featureMax=Math.max(featureMax,Math.abs(features[i]-expected[i]))
for(let i=0;i<scale.length;i++)scaleMax=Math.max(scaleMax,Math.abs(scale[i]-expectedScale[i]))
assert(featureMax<=2e-5&&scaleMax<=1e-7,'Wave feature mismatch '+JSON.stringify({featureMax,scaleMax}))
builder.reset();const reset=builder.build(raw,processed);assert.deepEqual(reset.features,features);assert.deepEqual(reset.scale,scale)
if(preflight){const result={featureMax,scaleMax,chunkAndResetExact:true};await atomicWrite(resolve(root,'feature-preflight-checks.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));process.exit(0)}
const ort=await import('../../node_modules/onnxruntime-web/dist/ort.wasm.min.mjs')
ort.env.wasm.wasmPaths=pathToFileURL(resolve('client/node_modules/onnxruntime-web/dist')+'/').href;ort.env.wasm.numThreads=1;ort.env.logLevel='error'
const bytes=await readFile(resolve(root,'wave-4000.onnx')),training=JSON.parse(await readFile(resolve(root,'training-result.json')));assert.equal(digest(bytes),training.onnxSha256)
const session=await ort.InferenceSession.create(bytes),times=[];let maximum=0,zeroMaximum=0
try{for(const start of [0,4800,7680]){
 const window=new Float32Array(3*4608),begin=start-3648
 for(let c=0;c<3;c++)for(let i=0;i<4608;i++){const source=begin+i;if(source>=0&&source<raw.length)window[c*4608+i]=features[c*raw.length+source]}
 const before=performance.now(),r=await session.run({features:new ort.Tensor('float32',window,[1,3,4608]),scale:new ort.Tensor('float32',scale.slice(start,start+480),[1,480])});times.push(performance.now()-before)
 const reference=await read(start+'-native.f32');for(let i=0;i<480;i++)maximum=Math.max(maximum,Math.abs(r.correction.data[i]-reference[i]))
}
const r=await session.run({features:new ort.Tensor('float32',new Float32Array(3*4608),[1,3,4608]),scale:new ort.Tensor('float32',new Float32Array(480).fill(1e-6),[1,480])})
for(const v of r.correction.data)zeroMaximum=Math.max(zeroMaximum,Math.abs(v))
assert(maximum<=1e-6&&zeroMaximum===0,'Wave export/zero mismatch '+JSON.stringify({maximum,zeroMaximum}))
const result={modelSha256:digest(bytes),featureMax,scaleMax,chunkAndResetExact:true,nativeVsWasmCorrectionMaximumDifference:maximum,zeroMaximumCorrection:zeroMaximum,
 firstThreeInferenceMs:times,runnerSha256:digest(await readFile(new URL(import.meta.url))),scope:'Feature and trained static graph parity with exact-zero output only. Three timings are diagnostic, not browser deadline or long-call certification. Declared future487 samples; full audio quality remains separate.'}
await atomicWrite(resolve(root,'runtime-contract-checks.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result))
}finally{await session.release()}
