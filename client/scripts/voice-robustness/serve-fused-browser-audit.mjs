import {createServer} from 'node:http'
import {readFile,mkdir} from 'node:fs/promises'
import {resolve,dirname} from 'node:path'
import {fileURLToPath} from 'node:url'
import {writeWav} from '../wav.mjs'
import {atomicWrite,digest} from './checkpoint.mjs'
const scripts=dirname(fileURLToPath(import.meta.url)),repo=resolve(scripts,'../../..'),root=resolve(process.argv[2]),plan=JSON.parse(await readFile(resolve(root,'plan.json'))),manifest=JSON.parse(await readFile(resolve(root,'runtime-manifest.json'))),routes={},records=[]
for(const row of manifest.records){const name=row.name.endsWith('.mjs')?row.name:row.name+'.js',path=resolve(root,'runtime',name),bytes=await readFile(path);if(digest(bytes)!==row.javascriptSha256)throw Error('Runtime hash mismatch '+name);routes['/'+name]={bytes,type:'text/javascript'};records.push({path,sha256:digest(bytes)})}
for(const[key,path]of [['repair',plan.smartnetModel],['vad',plan.vadModel]]){const bytes=await readFile(path);if(digest(bytes)!==plan[key==='repair'?'smartnetSha256':'vadSha256'])throw Error('Model hash mismatch');routes['/model/'+key+'.onnx']={bytes,type:'application/octet-stream'};records.push({path,sha256:digest(bytes)})}
for(const scene of plan.cases)for(const key of ['input','target']){const bytes=await readFile(scene[key]);if(digest(bytes)!==scene[key+'Sha256'])throw Error('Fixture hash mismatch');routes['/fixture/'+scene.id+'/'+key]={bytes,type:'audio/wav'};records.push({path:scene[key],sha256:digest(bytes)})}
const identity={planSha256:digest(await readFile(resolve(root,'plan.json'))),runtimeManifestSha256:digest(await readFile(resolve(root,'runtime-manifest.json')))}
routes['/config']={bytes:Buffer.from(JSON.stringify({...plan,runtimeIdentity:identity})),type:'application/json'};if(plan.browserEntry&&!/^[\w-]+\.mjs$/.test(plan.browserEntry))throw Error('Invalid local browser entry');routes['/']={bytes:Buffer.from('<!doctype html><meta charset="utf-8"><h1>Saved-audio browser research</h1><p>Local only. Muted. No microphone.</p><button id="start">Run fused browser check</button><pre id="status">Ready</pre><script type="module" src="/'+(plan.browserEntry??'fused-browser-audit.mjs')+'"></script>'),type:'text/html'}
const server=createServer(async(req,res)=>{try{const path=new URL(req.url,'http://localhost').pathname;res.setHeader('Cross-Origin-Opener-Policy','same-origin');res.setHeader('Cross-Origin-Embedder-Policy','require-corp');res.setHeader('Cache-Control','no-store')
 if(req.method==='GET'){
  let route=routes[path]
  if(!route&&/^\/ort\/[\w.-]+\.(mjs|wasm)$/.test(path)){const local=resolve(repo,'client/node_modules/onnxruntime-web/dist',path.split('/').at(-1)),bytes=await readFile(local);route={bytes,type:path.endsWith('.wasm')?'application/wasm':'text/javascript'};routes[path]=route;records.push({path:local,sha256:digest(bytes)})}
  if(!route){res.writeHead(404);res.end('No route');return}res.writeHead(200,{'Content-Type':route.type});res.end(route.bytes);return
 }
 if(req.method==='POST'&&/^\/capture\/[\w-]+\/(audio|metadata)$/.test(path)){const[,id,kind]=path.split('/').slice(1);if(!plan.cases.some(c=>c.id===id))throw Error('Unknown case');const folder=resolve(root,'captures',id);await mkdir(folder,{recursive:true});let size=0;const chunks=[];for await(const chunk of req){size+=chunk.length;if(size>48*1024*1024)throw Error('Capture too large');chunks.push(chunk)}const bytes=Buffer.concat(chunks)
  if(kind==='metadata')await atomicWrite(resolve(folder,'metadata.json'),JSON.stringify(JSON.parse(bytes),null,2))
  else{const n=bytes.readUInt32LE(0),rate=bytes.readUInt32LE(4),channels=bytes.readUInt32LE(8),labels=plan.captureLabels??['raw','model','gated','gain','unknown','full-A','full-B','target'];if(labels.some(s=>!/^[-\w]+$/.test(s))||rate!==48000||channels!==labels.length||bytes.length!==12+n*channels*4)throw Error('Invalid PCM');for(const[c,name]of labels.entries()){const x=new Float32Array(n);for(let i=0;i<n;i++)x[i]=bytes.readFloatLE(12+(c*n+i)*4);if(!x.every(Number.isFinite))throw Error('Nonfinite');await atomicWrite(resolve(folder,name+'.wav'),writeWav(x,rate))}}
  await atomicWrite(resolve(root,'served-source.json'),JSON.stringify({identity,records,scope:plan.scope},null,2));res.writeHead(200);res.end('saved');return
 }res.writeHead(404);res.end('No route')
}catch(error){res.writeHead(500);res.end(String(error));console.error(String(error))}})
server.listen(0,'127.0.0.1',async()=>{const port=server.address().port;await atomicWrite(resolve(root,'server.json'),JSON.stringify({pid:process.pid,port}));console.log('http://127.0.0.1:'+port+'/')})
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>server.close(()=>process.exit(0)))
