import {createServer} from 'node:http'
import {readFile,writeFile,mkdir,access} from 'node:fs/promises'
import {resolve} from 'node:path'
import ts from '../../node_modules/typescript/lib/typescript.js'
import {readWav,writeWav} from '../wav.mjs'
import {digest,atomicWrite} from './checkpoint.mjs'
const [refArg,desiredArg,outArg,scaleArg='1',echoProfile='direct',engine='fast']=process.argv.slice(2)
if(!outArg)throw Error('Usage: serve-phase-fast-aec.mjs reference48k.wav desired48k.wav fresh-output')
const desiredScale=Number(scaleArg);if(![1,.1,.03].includes(desiredScale)||!['direct','room','no-echo','disappears'].includes(echoProfile))throw Error('Invalid research condition')
if(engine!=='fast')throw Error('Invalid engine')
const folder=resolve(outArg);await mkdir(folder,{recursive:true})
try{await access(resolve(folder,'sender-metadata.json'));throw Error('Existing capture; use a new output folder')}catch(e){if(e.code!=='ENOENT')throw e}
const routes=new Map(),provenance={sources:[],fixtures:[],desiredScale,echoProfile,engine}
for(const [url,path]of [['/reference.wav',refArg],['/desired.wav',desiredArg]]){
  const bytes=await readFile(resolve(path)),wave=readWav(bytes);if(wave.sampleRate!==48000)throw Error('Expected 48kHz');const served=url==='/desired.wav'?writeWav(wave.samples.map(v=>v*desiredScale),48000):bytes;routes.set(url,{bytes:served,type:'audio/wav'});provenance.fixtures.push({url,path:resolve(path),originalSha256:digest(bytes),servedSha256:digest(served)})
}
routes.set('/config.json',{bytes:Buffer.from(JSON.stringify({desiredScale,echoProfile,engine})),type:'application/json'})
const sources=[['/dsp.js','../../src/lib/audio/gtcrnDsp.ts'],['/evidence.js','./reference-evidence.ts'],['/linear.js','./fast-return-echo.ts'],['/stable.js','./stable-return-echo.ts'],['/presence.js','./return-presence.ts'],['/spectral.js','./fast-spectral-return-presence.ts']]
for(const [url,path]of sources){
  const bytes=await readFile(new URL(path,import.meta.url));let code=ts.transpileModule(bytes.toString(),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ES2022}}).outputText
  for(const [before,after]of [['../../src/lib/audio/gtcrnDsp','/dsp.js'],['./reference-evidence','/evidence.js'],['./stable-return-echo','/stable.js'],['./return-presence','/presence.js'],['./fast-spectral-return-presence','/spectral.js']])code=code.replaceAll("'"+before+"'","'"+after+"'")
  routes.set(url,{bytes:Buffer.from(code),type:'text/javascript'});provenance.sources.push({url,sourceSha256:digest(bytes),servedSha256:digest(Buffer.from(code))})
}
for(const [url,path]of [['/probe.mjs','./phase-aec-browser.mjs'],['/sender-worklet.mjs','./phase-aec-worklet.mjs']]){const bytes=await readFile(new URL(path,import.meta.url));routes.set(url,{bytes,type:'text/javascript'});provenance.sources.push({url,sourceSha256:digest(bytes),servedSha256:digest(bytes)})}
routes.set('/',{bytes:Buffer.from('<!doctype html><meta charset="utf-8"><title>Sender AEC research</title><h1>Sender AEC research</h1><p>Public corpus only. No microphone or audible output.</p><button id="start">Run sender AEC comparison</button><pre id="status">Ready</pre><script type="module" src="/probe.mjs"></script>'),type:'text/html'})
provenance.typescriptVersion=ts.version;provenance.serverSha256=digest(await readFile(new URL('./serve-phase-fast-aec.mjs',import.meta.url)));await atomicWrite(resolve(folder,'served-source.json'),JSON.stringify(provenance,null,2))
const names=['friend-reference','friend-raw','friend-processed','friend-target','caller-raw','caller-processed','caller-target']
const server=createServer(async(req,res)=>{try{
  if(req.method==='GET'&&routes.has(req.url)){const r=routes.get(req.url);res.writeHead(200,{'Content-Type':r.type,'Cache-Control':'no-store'});res.end(r.bytes);return}
  if(req.method==='POST'&&['/capture','/metadata'].includes(req.url)){
    const chunks=[];let size=0;for await(const c of req){size+=c.length;if(size>32*1024*1024)throw Error('Limit');chunks.push(c)}const body=Buffer.concat(chunks)
    if(req.url==='/capture'){
      const n=body.readUInt32LE(0),rate=body.readUInt32LE(4),channels=body.readUInt32LE(8);if(channels!==7||rate!==48000||n>1100000||body.length!==12+n*channels*4)throw Error('Invalid capture')
      for(let c=0;c<channels;c++){const x=new Float32Array(n);for(let i=0;i<n;i++)x[i]=body.readFloatLE(12+(c*n+i)*4);if(!x.every(Number.isFinite))throw Error('Nonfinite');await atomicWrite(resolve(folder,names[c]+'.wav'),writeWav(x,rate))}
    }else await atomicWrite(resolve(folder,'sender-metadata.json'),JSON.stringify({...JSON.parse(body.toString()),provenanceSha256:digest(Buffer.from(JSON.stringify(provenance,null,2)))},null,2))
    res.writeHead(200);res.end('saved');return
  }res.writeHead(404);res.end()
}catch(e){res.writeHead(400);res.end(String(e))}})
server.listen(0,'127.0.0.1',async()=>{const port=server.address().port;await writeFile(resolve(folder,'server.json'),JSON.stringify({pid:process.pid,port}));console.log('Sender probe http://127.0.0.1:'+port)})
for(const sig of ['SIGINT','SIGTERM'])process.on(sig,()=>server.close())
