import assert from 'node:assert/strict'
import {readFile,writeFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {ConditionedResidualFeatures} from './conditioned-residual-features.mjs'
const root=resolve('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10',process.argv.includes('--neural-basis')?'voice-neural-basis-residual-20261023':'voice-conditioned-residual-v2-20261023'),folder=resolve(root,'feature-fixture')
const read=async name=>{const b=await readFile(resolve(folder,name));return new Float32Array(b.buffer,b.byteOffset,b.byteLength/4)}
const raw=await read('raw.f32'),neural=await read('neural.f32'),expected=await read('expected.f32'),frames=raw.length/514,features=new ConditionedResidualFeatures();let max=0,first
for(let hop=0;hop<frames/2;hop++){
 const actual=features.build(raw.subarray(hop*1028,(hop+1)*1028),neural.subarray(hop*1028,(hop+1)*1028));if(hop===0)first=actual.slice()
 for(let c=0;c<8;c++)for(let bin=0;bin<257;bin++)for(let sub=0;sub<2;sub++)max=Math.max(max,Math.abs(actual[(c*257+bin)*2+sub]-expected[(c*257+bin)*frames+hop*2+sub]))
}
assert(max<2e-5,'Streaming feature mismatch '+max);features.reset();assert.deepEqual(features.build(raw.subarray(0,1028),neural.subarray(0,1028)),first)
assert.throws(()=>features.build(new Float32Array(1),new Float32Array(1028)))
const result={pythonVsStreamingJavascriptFeatureMaxDifference:max,resetExact:true,shapeRejects:true,scope:'Feature contract only; trained ONNX checked separately, no browser deadlines or audio-quality acceptance.'};await writeFile(resolve(root,'feature-checks.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result))
