import {createServer} from 'node:http'
import {readFile,writeFile,mkdir} from 'node:fs/promises'
import {resolve} from 'node:path'
import {readWav,writeWav} from '../wav.mjs'
import {digest,atomicWrite} from './checkpoint.mjs'
const [fixtureArg,outputArg]=process.argv.slice(2)
if(!outputArg)throw Error('Usage: serve-browser-opus.mjs public-reference.wav output/playwright/folder')
const fixture=await readFile(resolve(fixtureArg)),wave=readWav(fixture),folder=resolve(outputArg)
if(wave.sampleRate!==48000)throw Error('Expected 48kHz reference')
await mkdir(folder,{recursive:true})
const html=await readFile(new URL('./browser-opus.html',import.meta.url)),js=await readFile(new URL('./browser-opus.mjs',import.meta.url))
const server=createServer(async(req,res)=>{
  try{
    if(req.method==='GET'){
      const value=req.url==='/'?html:req.url==='/probe.mjs'?js:req.url==='/reference.wav'?fixture:null
      if(value){res.writeHead(200,{'Content-Type':req.url==='/probe.mjs'?'text/javascript':req.url==='/reference.wav'?'audio/wav':'text/html','Cache-Control':'no-store'});res.end(value);return}
    }
    if(req.method==='POST'&&['/capture','/metadata'].includes(req.url)){
      const pieces=[];let size=0
      for await(const chunk of req){size+=chunk.length;if(size>32*1024*1024)throw Error('Capture limit');pieces.push(chunk)}
      const body=Buffer.concat(pieces)
      if(req.url==='/capture'){
        const count=body.readUInt32LE(0),rate=body.readUInt32LE(4)
        if(rate!==48000||count>2000000||body.length!==8+8*count)throw Error('Invalid capture')
        const r=new Float32Array(count),x=new Float32Array(count)
        for(let i=0;i<count;i++){r[i]=body.readFloatLE(8+i*4);x[i]=body.readFloatLE(8+count*4+i*4)}
        if(!r.every(Number.isFinite)||!x.every(Number.isFinite))throw Error('Nonfinite capture')
        await atomicWrite(resolve(folder,'browser-reference.wav'),writeWav(r,rate));await atomicWrite(resolve(folder,'browser-return.wav'),writeWav(x,rate))
        console.log(JSON.stringify({captured:count,seconds:count/rate}))
      }else{
        const info=JSON.parse(body.toString());await atomicWrite(resolve(folder,'browser-metadata.json'),JSON.stringify({...info,sourceSha256:digest(fixture)},null,2));console.log('Browser metadata saved')
      }
      res.writeHead(200);res.end('saved');return
    }
    res.writeHead(404);res.end()
  }catch(e){res.writeHead(400);res.end(String(e));console.log(String(e))}
})
server.listen(0,'127.0.0.1',async()=>{const port=server.address().port;await writeFile(resolve(folder,'server.json'),JSON.stringify({port,pid:process.pid,localOnly:true}));console.log('Local probe http://127.0.0.1:'+port)})
for(const sig of ['SIGINT','SIGTERM'])process.on(sig,()=>server.close())
