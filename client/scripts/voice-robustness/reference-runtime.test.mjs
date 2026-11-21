import {readFile} from 'node:fs/promises'
import vm from 'node:vm'
import test from 'node:test'
import assert from 'node:assert/strict'
import ts from '../../node_modules/typescript/lib/typescript.js'
import {readFileSync} from 'node:fs'
import {resolve,dirname} from 'node:path'
import {fileURLToPath} from 'node:url'
const echoSource=(await readFile(new URL('./reference-aec-worklet.mjs',import.meta.url),'utf8')).replace(/^import[^\r\n]+[\r\n]/,'')
function echo(fail=false){let Processor;const scope={currentFrame:0,Float32Array,AudioWorkletProcessor:class{port={postMessage(){}}},SilenceSafeReturnEcho:class{reset(){}process(r,x,y){if(fail)throw Error('test failure');for(let i=0;i<x.length;i++)y[i]=x[i]*.5}},registerProcessor:(n,p)=>Processor=p};vm.runInNewContext(echoSource,scope);return new Processor()}
test('removed-reference sidechain has exactly the same480sample clock as near output',()=>{
 const p=echo(),input=Float32Array.from({length:4096},(_,i)=>i/4096),a=new Float32Array(4096),b=new Float32Array(4096)
 for(let at=0;at<input.length;at+=128){const out=new Float32Array(128),aux=new Float32Array(128);p.process([[new Float32Array(128)],[input.subarray(at,at+128)]],[[out],[aux]]);a.set(out,at);b.set(aux,at)}
 for(let i=0;i<input.length;i++){assert.equal(a[i],i<480?0:input[i-480]*.5);assert.equal(b[i],a[i])}
 p.port.onmessage({data:'reset'});const out=new Float32Array(128),aux=new Float32Array(128);p.process([[],[]],[[out],[aux]]);assert.ok(out.every(v=>v===0)&&aux.every(v=>v===0))
})
test('failed echo processor keeps delayed dry near and zero restoration reference',()=>{
 const p=echo(true);let n=0
 for(let at=0;at<1024;at+=128){const out=new Float32Array(128),aux=new Float32Array(128);p.process([[],[new Float32Array(128).fill(.25)]],[[out],[aux]]);for(const v of out)assert.equal(v,n++<480?0:.25);assert.ok(aux.every(v=>v===0))}
})
function worklet(){let Processor;const sent=[],scope={currentFrame:0,Float32Array,AudioWorkletProcessor:class{port={postMessage(){}}},registerProcessor:(n,p)=>Processor=p},context=vm.createContext(scope),cache=new Map()
 const load=path=>{if(cache.has(path))return cache.get(path);const exports={};cache.set(path,exports);const source=readFileSync(path,'utf8').replaceAll('import.meta.env.DEV','false'),code=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;vm.runInContext('(function(exports,require){'+code+'\n})',context)(exports,s=>load(resolve(dirname(path),s+'.ts')));return exports}
 load(fileURLToPath(new URL('./protected-smartnet-worklet.ts',import.meta.url)));const p=new Processor();p.port.onmessage({data:{type:'connect',port:{start(){},close(){},postMessage(v,transfer){sent.push({v,transfer})}}}});return{p,sent,scope}}
test('near/reference blocks travel atomically with one sequence and generation',()=>{
 const {p,sent,scope}=worklet();for(let block=0;block<4;block++){scope.currentFrame=block*128;p.process([[Float32Array.from({length:128},(_,i)=>block*128+i)],[Float32Array.from({length:128},(_,i)=>-(block*128+i))]],[[new Float32Array(128)]])}
 const {v,transfer}=sent[0];assert.equal(v.type,'block');assert.equal(v.generation,0);assert.equal(v.sequence,0);assert.equal(transfer.length,2);assert.equal(v.samples.length,480);assert.equal(v.reference.length,480)
 for(let i=0;i<480;i++){assert.equal(v.samples[i],i);assert.equal(v.reference[i],-i)}
})
test('reset discards partial old sidechain and missing reference remains zero',()=>{
 const {p,sent}=worklet();p.process([[new Float32Array(128).fill(9)],[new Float32Array(128).fill(7)]],[[new Float32Array(128)]]);p.port.onmessage({data:{type:'RESET'}})
 for(let i=0;i<4;i++)p.process([[new Float32Array(128).fill(.1)]],[[new Float32Array(128)]])
 const blocks=sent.filter(x=>x.v.type==='block');assert.equal(blocks.length,1);assert.equal(blocks[0].v.generation,1);assert.equal(blocks[0].v.sequence,0);assert.ok(blocks[0].v.reference.every(v=>v===0));assert.ok(blocks[0].v.samples.every(v=>v===Math.fround(.1)))
})
