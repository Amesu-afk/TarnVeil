// Replay exact public JS/Worker/Worklet/model on loopback, without accounts or GUM.
import {createServer} from 'node:http'
import {readFile,mkdir,access} from 'node:fs/promises'
import {resolve,dirname} from 'node:path'
import {fileURLToPath} from 'node:url'
import ts from '../../node_modules/typescript/lib/typescript.js'
import {readWav,writeWav} from '../wav.mjs'
import {atomicWrite,digest} from './checkpoint.mjs'
const scripts=dirname(fileURLToPath(import.meta.url)),repo=resolve(scripts,'../../..'),out=resolve(repo,process.argv[2]??'output/playwright/public-voice-audit-20261021'),cache=resolve(out,'public-assets'),records=[]
await mkdir(cache,{recursive:true})
const sources={};for(const name of ['public-pipeline-audit.mjs','public-audit-source-worklet.mjs','chain-probe-runtime.mjs']){const bytes=await readFile(resolve(scripts,name));sources['/'+name]={bytes,type:'text/javascript'}}
for(const name of ['voiceLeveler','comfortNoise']){const bytes=await readFile(resolve(repo,'client/src/lib/audio',name+'.ts'));sources['/'+name+'.js']={bytes:Buffer.from(ts.transpileModule(bytes.toString(),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ES2022}}).outputText),type:'text/javascript'};records.push({localModule:name,sha256:digest(bytes)})}
const plan=process.argv[4]?JSON.parse(await readFile(resolve(process.argv[4]))):null
const corpus=resolve(repo,plan?.corpus??'output/voice-robustness-20261018/click-holdout/click'),manifest=JSON.parse(await readFile(resolve(corpus,'cases.json'))),cold=process.argv[3]==='cold-off',cases=manifest.cases.filter(c=>(plan?.cases??(cold?['p231-mouse1-a18']:['p231-mouse1-a0','p231-mouse1-a18'])).includes(c.id))
if(plan&&(cases.length!==1||cases.length!==plan.cases.length))throw Error('One fresh page/Worker per planned scene required')
const routes={...sources,'/config':{bytes:Buffer.from(JSON.stringify({cases,publicFactory:'/assets/ExpandableAvatar-CLHJKQ6l.js',exportName:'T',...(cold?{profiles:['off'],resetLikeTransport:true}:{}),...(plan?{profiles:['protect12-bounded-v1'],resetLikeTransport:true,modelIdentity:plan.modelIdentity,fixedSourceLeadSamples:96000,...(plan.comfortSeed===undefined?{}:{comfortSeed:plan.comfortSeed})}:{})})),type:'application/json'},'/':{bytes:Buffer.from('<!doctype html><meta charset="utf-8"><title>Public SmartNet pipeline audit</title><h1>Public SmartNet pipeline audit</h1><p>Saved public audio. Muted. No microphone, account or call.</p><button id="start">Run public pipeline audit</button><pre id="status">Ready</pre><script type="module" src="/public-pipeline-audit.mjs"></script>'),type:'text/html'}}
if(plan){const bytes=await readFile(resolve(plan.modelPath));if(digest(bytes)!==plan.modelIdentity.sha256)throw Error('Planned model hash changed');routes['/smartnet/smartnet-v54-psa.onnx']={bytes,type:'application/octet-stream'};records.push({localModelOverride:true,path:'/smartnet/smartnet-v54-psa.onnx',source:plan.modelPath,sha256:digest(bytes),bytes:bytes.length});for(const name of ['serve-public-pipeline-audit.mjs','public-pipeline-audit.mjs','public-audit-source-worklet.mjs','chain-probe-runtime.mjs'])records.push({harness:name,sha256:digest(await readFile(resolve(scripts,name)))})}
for(const scene of cases)for(const key of ['input','target']){const bytes=await readFile(resolve(corpus,scene[key]));routes['/fixture/'+scene[key]]={bytes,type:'audio/wav'};records.push({fixture:scene[key],sha256:digest(bytes)})}
const pending=new Map()
// Concurrent asset fetches must not rename the same manifest simultaneously on Windows.
let manifestWrite=Promise.resolve()
function persistManifest(){const write=manifestWrite.then(()=>atomicWrite(resolve(out,'served-source.json'),JSON.stringify({records,boundary:plan?'Public JS/Worker/Worklet unchanged, explicitly recorded LOCAL model override; current local post-model leveler/comfort. Fresh page plus caller RESET; fixed full source prefix. Loopback only, no capture AEC/account/RTP.':'Exact public assets unchanged; post-model leveler/comfort modules from current local source. Loopback public-wave replay, no native capture/AEC, account or RTP.'},null,2)));manifestWrite=write.catch(()=>{});return write}
async function publicAsset(path){
 if(pending.has(path))return pending.get(path)
 const promise=(async()=>{const url='https://tarnveil.ru'+path,r=await fetch(url);if(!r.ok)throw Error('Public asset '+r.status+' '+path);const bytes=Buffer.from(await r.arrayBuffer());if(bytes.length>80*1024*1024)throw Error('Asset too large');const name=path.replaceAll('/','_');await atomicWrite(resolve(cache,name),bytes);const row={url,path,sha256:digest(bytes),bytes:bytes.length,contentType:r.headers.get('content-type'),etag:r.headers.get('etag')};records.push(row);await persistManifest();return{bytes,type:r.headers.get('content-type')??(path.endsWith('.js')||path.endsWith('.mjs')?'text/javascript':'application/octet-stream')}})();pending.set(path,promise);return promise
}
const server=createServer(async(req,res)=>{try{
 const path=new URL(req.url,'http://localhost').pathname
 res.setHeader('Cross-Origin-Opener-Policy','same-origin');res.setHeader('Cross-Origin-Embedder-Policy','require-corp');res.setHeader('Cache-Control','no-store')
 if(req.method==='GET'){
  const r=routes[path]??((/^\/assets\/[\w.-]+\.(js|wasm)$/.test(path)||/^\/gtcrn\/ort\/[\w.-]+\.(mjs|js|wasm)$/.test(path)||path==='/smartnet/smartnet-v54-psa.onnx')?await publicAsset(path):null)
  if(!r){res.writeHead(404);res.end('Not a public static audit route');return}res.writeHead(200,{'Content-Type':r.type});res.end(r.bytes);return
 }
 if(req.method==='POST'&&/^\/capture\/[\w-]+\/(audio|metadata)$/.test(path)){
  const[,id,kind]=path.split('/').slice(1);const folder=resolve(out,id);await mkdir(folder,{recursive:true});const chunks=[];let size=0;for await(const c of req){size+=c.length;if(size>32*1024*1024)throw Error('Capture too large');chunks.push(c)}const bytes=Buffer.concat(chunks)
  if(kind==='metadata'){await atomicWrite(resolve(folder,'metadata.json'),JSON.stringify(JSON.parse(bytes),null,2))}else{const n=bytes.readUInt32LE(0),rate=bytes.readUInt32LE(4),channels=bytes.readUInt32LE(8);if(rate!==48000||channels!==4||bytes.length!==12+n*16)throw Error('Invalid PCM');for(const[c,label]of ['raw','model','full','target'].entries()){const x=new Float32Array(n);for(let i=0;i<n;i++)x[i]=bytes.readFloatLE(12+(c*n+i)*4);if(!x.every(Number.isFinite))throw Error('Nonfinite');await atomicWrite(resolve(folder,label+'.wav'),writeWav(x,rate))}}
  res.writeHead(200);res.end('saved');return
 }
 res.writeHead(405);res.end('Unsupported')
}catch(e){res.writeHead(500);res.end(String(e));console.error(String(e))}})
server.listen(0,'127.0.0.1',async()=>{const port=server.address().port;await atomicWrite(resolve(out,'server.json'),JSON.stringify({pid:process.pid,port}));console.log('http://127.0.0.1:'+port+'/')})
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>server.close(()=>process.exit(0)))
