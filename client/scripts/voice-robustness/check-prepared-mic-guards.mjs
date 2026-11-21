// Execute load/error paths with explicit mocks. No browser or real media device.
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {atomicWrite,digest} from './checkpoint.mjs'
const file=new URL('./mic-fused-capture-browser.mjs',import.meta.url),source=await readFile(file,'utf8'),body=source.replace(/^import [^\r\n]*\r?\n/m,'')
const rows=[]
for(const [name,devices]of [['no-razer',[]],['fake-razer',[{kind:'audioinput',label:'Razer USB Sound Card fake',deviceId:'fake'}]],['init-failure',[{kind:'audioinput',label:'Razer USB Sound Card',deviceId:'razer'}]]]){
 const elements={start:{disabled:false},status:{textContent:''},signal:{textContent:''}},window={},calls={enumerate:0,mic:0,context:0,fetch:0}
 const navigator={mediaDevices:{async enumerateDevices(){calls.enumerate++;return devices},async getUserMedia(){calls.mic++;throw Error('Real media must never be called by this check')}}}
 const fetch=async()=>{calls.fetch++;return{async json(){return{captureConsentRequired:true,frames:768000}}}}
 const AudioContext=function(){calls.context++;throw Error('Explicit mocked preparation failure')}
 new Function('document','navigator','fetch','AudioContext','window',body)({querySelector:q=>elements[q.slice(1)]},navigator,fetch,AudioContext,window)
 assert.deepEqual(calls,{enumerate:0,mic:0,context:0,fetch:0});assert.equal(typeof elements.start.onclick,'function')
 await elements.start.onclick();assert.equal(calls.mic,0);assert.equal(calls.enumerate,1);assert(window.captureError)
 rows.push({case:name,noAccessOnLoad:true,noMicRequestOnRejectedRoute:true,errorShown:true,calls})
}
const record={rows,scriptSha256:digest(await readFile(file)),scope:'Mocked module-load and rejection guards only. No real capture, input settings, DSP deadlines or positive microphone path tested.'}
await atomicWrite(resolve(process.argv[2],'prepared-guards.json'),JSON.stringify(record,null,2));console.log(JSON.stringify(record))
