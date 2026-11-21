import {readFile,mkdir} from 'node:fs/promises'
import {registerHooks} from 'node:module'
import {resolve} from 'node:path'
import {readWav,writeWav} from '../wav.mjs'
import {digest,atomicWrite} from './checkpoint.mjs'
registerHooks({resolve(s,c,next){try{return next(s,c)}catch(e){if(!s.startsWith('.'))throw e;return next(s+'.ts',c)}}})
const {ResidualSpeechProtection}=await import('./residual-speech-protection.ts'),{SmartNetMultiresStft}=await import('../../src/lib/audio/smartnetDsp.ts')
const [cacheArg,captureArg,outArg,profileFilter]=process.argv.slice(2),cache=resolve(cacheArg),capture=resolve(captureArg),out=resolve(outArg);await mkdir(out,{recursive:true});const meta=JSON.parse(await readFile(resolve(cache,'cache.json'))),arrays={}
for(const [key,value]of Object.entries(meta.files)){const bytes=await readFile(resolve(cache,key+'.f32'));if(digest(bytes)!==value.sha256)throw Error('Changed cache');arrays[key]=new Float32Array(bytes.buffer,bytes.byteOffset,bytes.byteLength/4)}
const target=readWav(await readFile(resolve(capture,'desired-target.wav'))).samples,baseline=readWav(await readFile(resolve(cache,'baseline.wav'))).samples
const profiles={default:{},noPitch:{noPitch:true},noCoherence:{noCoherence:true},noPersistence:{noPersistence:true},noModelGate:{noModelGate:true},noPitchCoherence:{noPitch:true,noCoherence:true},noPitchPersistence:{noPitch:true,noPersistence:true},noPitchCoherencePersistence:{noPitch:true,noCoherence:true,noPersistence:true}}
const results=[]
for(const [name,options]of Object.entries(profiles)){
 if(profileFilter&&profileFilter!==name)continue
 const guard=new ResidualSpeechProtection(options),synth=new SmartNetMultiresStft(),full=new Float32Array(meta.total),produced=new Float32Array(480)
 for(let frame=0;frame<meta.total/480;frame++){const spec=arrays.baseline.slice(frame*1028,(frame+1)*1028);guard.observe(arrays.long.subarray(frame*1026,(frame+1)*1026));guard.apply(arrays.fine.subarray(frame*1028,(frame+1)*1028),arrays.reference.subarray(frame*1028,(frame+1)*1028),spec);synth.synthesize(spec,produced);full.set(produced,frame*480)}
 const y=full.slice(meta.prefix+304+480,meta.prefix+304+480+meta.length),windows=[]
 for(const [start,end]of [[3,5.5],[6.5,9.5],[10.5,13.5],[17.5,19.5]]){let a=0,b=0,ss=0,sy=0;for(let i=start*48000;i<end*48000;i++){const s=target[i];a+=(baseline[i]-s)**2;b+=(y[i]-s)**2;ss+=s*s;sy+=s*y[i]}windows.push({start,end,gainDb:ss>1e-20?20*Math.log10(Math.max(Math.abs(sy/ss),1e-12)):null,errorGainDb:10*Math.log10(Math.max(a,1e-24)/Math.max(b,1e-24))})}
 await atomicWrite(resolve(out,name+'.wav'),writeWav(y,48000));results.push({name,options,windows,protectedBins:guard.protectedBins});console.log(JSON.stringify(results.at(-1)))
}
await atomicWrite(resolve(out,'results.json'),JSON.stringify({guardSha256:digest(await readFile(new URL('./residual-speech-protection.ts',import.meta.url))),cacheSha256:digest(await readFile(resolve(cache,'cache.json'))),results},null,2))
