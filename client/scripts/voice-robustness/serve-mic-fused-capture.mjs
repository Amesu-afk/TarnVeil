// Explicitly launched prepared recorder; no network uploads or automatic mic.
import {createServer} from 'node:http'
import {readFile,access,mkdir} from 'node:fs/promises'
import {resolve} from 'node:path'
import {writeWav} from '../wav.mjs'
import {atomicWrite,digest} from './checkpoint.mjs'
const root=resolve(process.argv[2]),repo=resolve('.'),plan=JSON.parse(await readFile(resolve(root,'plan.json'))),manifest=JSON.parse(await readFile(resolve(root,'runtime-manifest.json'))),routes={}
if(plan.captureConsentRequired!==true||plan.frames!==768000)throw Error('Consent-bound16s plan required')
const captureDirectory=resolve(plan.captureDirectory??root)
if(captureDirectory!==root&&captureDirectory!==resolve('D:/RuDiscord_test/output/voice-mic-overlap-check-20261022'))throw Error('Unexpected capture destination')
await mkdir(captureDirectory,{recursive:true})
for(const r of manifest.records){const name=r.name.endsWith('.mjs')?r.name:r.name+'.js',bytes=await readFile(resolve(root,'runtime',name));if(digest(bytes)!==r.javascriptSha256)throw Error('Runtime changed '+name);routes['/'+name]={bytes,type:'text/javascript'}}
for(const[k,p,hash]of [['repair',plan.smartnetModel,plan.smartnetSha256],['vad',plan.vadModel,plan.vadSha256]]){const bytes=await readFile(p);if(digest(bytes)!==hash)throw Error('Model changed');routes['/model/'+k+'.onnx']={bytes,type:'application/octet-stream'}}
const identity={planSha256:digest(await readFile(resolve(root,'plan.json'))),runtimeManifestSha256:digest(await readFile(resolve(root,'runtime-manifest.json')))}
routes['/config']={bytes:Buffer.from(JSON.stringify({...plan,runtimeIdentity:identity})),type:'application/json'}
routes['/']={bytes:Buffer.from(await readFile(resolve(root,'index.html'))),type:'text/html; charset=utf-8'}
const labels=['raw','model','gated','gain','unknown']
const server=createServer(async(req,res)=>{try{const path=new URL(req.url,'http://localhost').pathname;res.setHeader('Cache-Control','no-store');res.setHeader('Cross-Origin-Opener-Policy','same-origin');res.setHeader('Cross-Origin-Embedder-Policy','require-corp')
 if(req.method==='GET'){
  let route=routes[path]
  if(!route&&/^\/ort\/[\w.-]+\.(mjs|wasm)$/.test(path)){const bytes=await readFile(resolve(repo,'client/node_modules/onnxruntime-web/dist',path.split('/').at(-1)));route={bytes,type:path.endsWith('.wasm')?'application/wasm':'text/javascript'};routes[path]=route}
  if(!route){res.writeHead(404);res.end();return}res.writeHead(200,{'Content-Type':route.type});res.end(route.bytes);return
 }
 if(req.method==='POST'&&['/capture/audio','/capture/metadata'].includes(path)){
  const target=resolve(captureDirectory,path.endsWith('audio')?'raw.wav':'metadata.json');try{await access(target);res.writeHead(409);res.end('One capture exists; new folder and consent required');return}catch(e){if(e.code!=='ENOENT')throw e}
  const parts=[];let count=0;for await(const part of req){count+=part.length;if(count>20*1024*1024)throw Error('Capture too large');parts.push(part)}const bytes=Buffer.concat(parts)
  if(path.endsWith('audio')){
   if(bytes.length!==12+768000*5*4||bytes.readUInt32LE(0)!==768000||bytes.readUInt32LE(4)!==48000||bytes.readUInt32LE(8)!==5)throw Error('Wrong16s PCM')
   for(const[c,label]of labels.entries()){const x=new Float32Array(768000);for(let i=0;i<x.length;i++)x[i]=bytes.readFloatLE(12+(c*x.length+i)*4);if(!x.every(Number.isFinite))throw Error('Nonfinite');await atomicWrite(resolve(captureDirectory,label+'.wav'),writeWav(x,48000))}
  }else{const m=JSON.parse(bytes);if(m.frames!==768000||m.sampleRate!==48000||JSON.stringify(m.runtimeIdentity)!==JSON.stringify(identity))throw Error('Wrong capture identity');await atomicWrite(target,JSON.stringify(m,null,2))}
  res.writeHead(200);res.end('Saved locally');return
 }res.writeHead(405);res.end()
}catch(e){res.writeHead(500);res.end(String(e))}})
server.listen(0,'127.0.0.1',async()=>{const port=server.address().port;await atomicWrite(resolve(root,'server.json'),JSON.stringify({port,pid:process.pid,identity}));console.log('http://127.0.0.1:'+port+'/')})
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>server.close(()=>process.exit(0)))
