import {createServer} from 'node:http'
import {readFile,mkdir} from 'node:fs/promises'
import {resolve,dirname} from 'node:path'
import {fileURLToPath} from 'node:url'
import ts from '../../node_modules/typescript/lib/typescript.js'
import {writeWav} from '../wav.mjs'
import {atomicWrite,digest} from './checkpoint.mjs'
const scripts=dirname(fileURLToPath(import.meta.url)),repo=resolve(scripts,'../../..'),out=resolve(repo,process.argv[2]),plan=JSON.parse(await readFile(resolve(out,'plan.json'))),routes={}
for(const[name,hash]of Object.entries(plan.harness)){const bytes=await readFile(resolve(scripts,name));if(digest(bytes)!==hash)throw Error('Frozen harness changed: '+name);if(name!=='serve-comfort-floor-ablation.mjs')routes['/'+name]={bytes,type:'text/javascript'}}
for(const[name,hash]of Object.entries(plan.modules)){const bytes=await readFile(resolve(repo,'client/src/lib/audio',name+'.ts'));if(digest(bytes)!==hash)throw Error('Frozen module changed: '+name);routes['/'+name+'.js']={bytes:Buffer.from(ts.transpileModule(bytes.toString(),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ES2022}}).outputText),type:'text/javascript'}}
for(const scene of plan.cases){const bytes=await readFile(resolve(out,scene.input));if(digest(bytes)!==scene.sha256)throw Error('Fixture changed');routes['/fixture/'+scene.input]={bytes,type:'audio/wav'}}
routes['/config']={bytes:Buffer.from(JSON.stringify(plan)),type:'application/json'}
routes['/']={bytes:Buffer.from('<!doctype html><meta charset="utf-8"><h1>Comfort floor comparison</h1><p>Saved files only. Muted. No microphone.</p><button id="start">Run comfort comparison</button><pre id="status">Ready</pre><script type="module" src="/comfort-floor-ablation.mjs"></script>'),type:'text/html'}
const server=createServer(async(req,res)=>{try{const path=new URL(req.url,'http://localhost').pathname;res.setHeader('Cross-Origin-Opener-Policy','same-origin');res.setHeader('Cross-Origin-Embedder-Policy','require-corp');res.setHeader('Cache-Control','no-store')
 if(req.method==='GET'&&routes[path]){const route=routes[path];res.writeHead(200,{'Content-Type':route.type});res.end(route.bytes);return}
 if(req.method==='POST'&&/^\/capture\/[\w-]+\/(audio|metadata)$/.test(path)){const[,id,kind]=path.split('/').slice(1);if(!plan.cases.some(c=>c.id===id))throw Error('Unknown case');const folder=resolve(out,id);await mkdir(folder,{recursive:true});const chunks=[];let size=0;for await(const c of req){size+=c.length;if(size>24*1024*1024)throw Error('Capture too large');chunks.push(c)}const bytes=Buffer.concat(chunks)
  if(kind==='metadata')await atomicWrite(resolve(folder,'metadata.json'),JSON.stringify(JSON.parse(bytes),null,2))
  else{const n=bytes.readUInt32LE(0),rate=bytes.readUInt32LE(4),channels=bytes.readUInt32LE(8);if(rate!==48000||channels!==5||bytes.length!==12+n*20)throw Error('Invalid PCM');for(const[c,name]of ['input','voice','A','B','comfort'].entries()){const x=new Float32Array(n);for(let i=0;i<n;i++)x[i]=bytes.readFloatLE(12+(c*n+i)*4);if(!x.every(Number.isFinite))throw Error('Nonfinite');await atomicWrite(resolve(folder,name+'.wav'),writeWav(x,rate))}}
  res.writeHead(200);res.end('saved');return
 }res.writeHead(404);res.end('No route')
}catch(error){res.writeHead(500);res.end(String(error))}})
server.listen(0,'127.0.0.1',async()=>{const port=server.address().port;await atomicWrite(resolve(out,'server.json'),JSON.stringify({pid:process.pid,port}));console.log('http://127.0.0.1:'+port+'/')})
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>server.close(()=>process.exit(0)))
