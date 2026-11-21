// Production baseline and separately derived protected research runtime.
// No application defaults or public deployment are modified.
import {readFile,mkdir,access} from 'node:fs/promises'
import {resolve,dirname} from 'node:path'
import {fileURLToPath} from 'node:url'
import {createServer} from '../../node_modules/vite/dist/node/index.js'
import ts from '../../node_modules/typescript/lib/typescript.js'
import {readWav,writeWav} from '../wav.mjs'
import {digest,atomicWrite} from './checkpoint.mjs'
const scripts=dirname(fileURLToPath(import.meta.url)),client=resolve(scripts,'../..'),repo=resolve(client,'..')
const [configArg,outArg]=process.argv.slice(2)
if(!outArg)throw Error('Usage: serve-protected-probe.mjs case.json fresh-output')
const folder=resolve(outArg),configBytes=await readFile(resolve(configArg)),config=JSON.parse(configBytes)
if(![1,.1,.03].includes(config.desiredScale)||!['direct','room','no-echo','disappears'].includes(config.echoProfile))throw Error('Invalid scene')
await mkdir(folder,{recursive:true});try{await access(resolve(folder,'chain-metadata.json'));throw Error('Existing capture')}catch(e){if(e.code!=='ENOENT')throw e}
const routes=new Map(),provenance={configSha256:digest(configBytes),config,sources:[],fixtures:[],serverSha256:digest(await readFile(fileURLToPath(import.meta.url)))}
for(const [url,path]of [['/reference.wav',config.reference],['/desired.wav',config.desired]]){
 const bytes=await readFile(resolve(path)),w=readWav(bytes);if(w.sampleRate!==48000)throw Error('Expected48k')
 const served=url==='/desired.wav'?writeWav(w.samples.map(v=>v*config.desiredScale),48000):bytes
 routes.set(url,{bytes:served,type:'audio/wav'});provenance.fixtures.push({url,path:resolve(path),originalSha256:digest(bytes),servedSha256:digest(served)})
}
routes.set('/__voice-probe/config.json',{bytes:Buffer.from(JSON.stringify(config)),type:'application/json'})
const replayFolder=resolve(repo,'output/voice-quiet-20261019/replay-fixtures')
for(const name of ['near','removed','target']){try{const bytes=await readFile(resolve(replayFolder,name+'.wav'));routes.set('/replay-'+name+'.wav',{bytes,type:'audio/wav'});provenance.fixtures.push({path:resolve(replayFolder,name+'.wav'),servedSha256:digest(bytes)})}catch(e){if(e.code!=='ENOENT')throw e}}
try{const bytes=await readFile(resolve(replayFolder,'config.json'));routes.set('/replay-config.json',{bytes,type:'application/json'});provenance.fixtures.push({path:resolve(replayFolder,'config.json'),servedSha256:digest(bytes)})}catch(e){if(e.code!=='ENOENT')throw e}
routes.set('/__voice-probe/replay',{bytes:Buffer.from('<!doctype html><meta charset="utf-8"><title>Quiet voice runtime replay</title><h1>Quiet voice: exact input replay</h1><p>Public audio. Muted. No microphone.</p><button id="start">Run paired runtime</button><pre id="status">Ready</pre><script type="module" src="/scripts/voice-robustness/protected-replay-browser.mjs"></script>'),type:'text/html'})
routes.set('/__voice-probe/physical',{bytes:Buffer.from('<!doctype html><html lang="ru"><meta charset="utf-8"><title>Проверка гарнитуры Razer</title><style>body{font:20px system-ui;max-width:850px;margin:40px auto;background:#111827;color:#e5e7eb;padding:24px}button{font:inherit;padding:14px}#signal{font-size:32px;color:#93c5fd}pre{white-space:pre-wrap;font-size:14px}</style><h1>Проверка тихой речи</h1><p>Наденьте гарнитуру Razer. После подготовки будет отсчёт 3 секунды. Первые 4 секунды молчите, затем читайте фразу по сигналу. Запись длится 15 секунд и сохраняется только на этом ПК.</p><p>В наушниках негромко прозвучит контрольная речь.</p><blockquote>Проверка тихой речи. Я говорю спокойно, затем чуть тише. Начало и конец слов должны остаться разборчивыми.</blockquote><button id="start">Начать проверку</button><p id="signal">Ожидание</p><pre id="status">Микрофон ещё не включён.</pre><script type="module" src="/scripts/voice-robustness/physical-quiet-browser.mjs"></script></html>'),type:'text/html'})
for(const [url,path]of [['/dsp.js','../../src/lib/audio/gtcrnDsp.ts'],['/evidence.js','./reference-evidence.ts'],['/linear.js','./fast-return-echo.ts'],['/stable.js','./stable-return-echo.ts'],['/presence.js','./return-presence.ts'],['/spectral.js','./fast-spectral-return-presence.ts']]){
 const bytes=await readFile(resolve(scripts,path));let code=ts.transpileModule(bytes.toString(),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ES2022}}).outputText
 for(const [before,after]of [['../../src/lib/audio/gtcrnDsp','/dsp.js'],['./reference-evidence','/evidence.js'],['./stable-return-echo','/stable.js'],['./return-presence','/presence.js'],['./fast-spectral-return-presence','/spectral.js']])code=code.replaceAll("'"+before+"'","'"+after+"'")
 routes.set(url,{bytes:Buffer.from(code),type:'text/javascript'});provenance.sources.push({path:resolve(scripts,path),sourceSha256:digest(bytes),servedSha256:digest(Buffer.from(code)),url})
}
const worklet=await readFile(resolve(scripts,'reference-aec-worklet.mjs'));routes.set('/sender-worklet.mjs',{bytes:worklet,type:'text/javascript'})
for(const name of ['smartnet.ts','smartnetWorker.ts','smartnetWorklet.ts','smartnetDsp.ts','smartnetPlayout.ts','smartnetQuietProtection.ts','smartnetDiagnostics.ts','smartnetNativeRuntime.ts','smartnetNativeBridge.ts','audioTuning.ts','workletLoader.ts']){
 const path=resolve(client,'src/lib/audio',name);provenance.sources.push({path,sourceSha256:digest(await readFile(path))})
}
for(const name of ['protected-chain-browser.mjs','protected-replay-browser.mjs','physical-quiet-browser.mjs','protected-smartnet.ts','protected-smartnet-worker.ts','protected-smartnet-worklet.ts','residual-speech-protection.ts','chain-probe-runtime.mjs','reference-aec-worklet.mjs']){
 const path=resolve(scripts,name);provenance.sources.push({path,sourceSha256:digest(await readFile(path))})
}
const model=resolve(client,'smartnet-assets/smartnet-v54-psa.onnx');provenance.modelSha256=digest(await readFile(model));if(provenance.modelSha256!=='37009b8639e3e1eb65d065b4b93e4053bf59485e8baed4e5afe50b4b8cdff5ce')throw Error('Unexpected model')
provenance.residualProtection='reference-independent-quiet-v12'
provenance.quietProtection='protect12-bounded-v1'
routes.set('/__voice-probe/',{bytes:Buffer.from('<!doctype html><meta charset="utf-8"><title>SmartNet echo chain research</title><h1>SmartNet echo chain</h1><p>Public test fixtures only. Muted playback. No physical microphone.</p><button id="start">Run RTP plus SmartNet comparison</button><button id="native">Run fake capture compatibility check</button><pre id="status">Ready</pre><script type="module" src="/scripts/voice-robustness/protected-chain-browser.mjs"></script>'),type:'text/html'})
const names=['render-reference','microphone-mix','echo-filter','smartnet-baseline','smartnet-chain','desired-target','caller-baseline','caller-chain','caller-target']
const plugin={name:'isolated-voice-chain-probe',configureServer(server){server.middlewares.use(async(req,res,next)=>{
 try{
  if(req.method==='GET'&&routes.has(req.url)){const r=routes.get(req.url);res.writeHead(200,{'Content-Type':r.type,'Cache-Control':'no-store'});res.end(r.bytes);return}
  if(req.method==='POST'&&['/__voice-probe/capture','/__voice-probe/metadata','/__voice-probe/physical-capture','/__voice-probe/physical-metadata','/__voice-probe/replay-capture','/__voice-probe/replay-metadata','/__voice-probe/smoke-capture','/__voice-probe/smoke-metadata'].includes(req.url)){
   const chunks=[];let size=0;for await(const c of req){size+=c.length;if(size>48*1024*1024)throw Error('Capture too large');chunks.push(c)}const bytes=Buffer.concat(chunks),smoke=req.url.includes('smoke-'),replay=req.url.includes('replay-'),physical=req.url.includes('physical-'),destination=smoke?resolve(folder,'native-smoke'):replay?resolve(folder,'replay'):physical?resolve(folder,'physical'):folder;await mkdir(destination,{recursive:true})
   if(req.url.endsWith('capture')){
    const count=bytes.readUInt32LE(0),rate=bytes.readUInt32LE(4),channels=bytes.readUInt32LE(8),labels=smoke?['fake-native-input','fake-smartnet-output']:replay?['near','removed','baseline','protected','target']:physical?['capture-aec-off','capture-aec-on','fast','baseline','protected','render','removed']:names
    if(rate!==48000||channels!==labels.length||count>1250000||bytes.length!==12+count*channels*4)throw Error('Invalid capture')
    for(let c=0;c<channels;c++){const x=new Float32Array(count);for(let i=0;i<count;i++)x[i]=bytes.readFloatLE(12+(c*count+i)*4);if(!x.every(Number.isFinite))throw Error('Nonfinite');await atomicWrite(resolve(destination,labels[c]+'.wav'),writeWav(x,rate))}
   }else await atomicWrite(resolve(destination,smoke?'smoke-metadata.json':'chain-metadata.json'),JSON.stringify({...JSON.parse(bytes),provenanceSha256:digest(Buffer.from(JSON.stringify(provenance,null,2)))},null,2))
   res.writeHead(200);res.end('saved');return
  }next()
 }catch(e){res.writeHead(400);res.end(String(e))}
})}}
const server=await createServer({root:client,configFile:resolve(client,'vite.config.ts'),plugins:[plugin],server:{host:'127.0.0.1',port:0,strictPort:false,hmr:false}})
await server.listen();const port=server.httpServer.address().port
await atomicWrite(resolve(folder,'served-source.json'),JSON.stringify(provenance,null,2));await atomicWrite(resolve(folder,'server.json'),JSON.stringify({pid:process.pid,port}));console.log('Chain probe http://127.0.0.1:'+port+'/__voice-probe/')
for(const sig of ['SIGINT','SIGTERM'])process.on(sig,async()=>{await server.close();process.exit(0)})
