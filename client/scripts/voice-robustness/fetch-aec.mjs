// No npm install or lifecycle scripts; extract only a pinned, verified package.
import {mkdir,writeFile} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {gunzipSync} from 'node:zlib'
import {resolve} from 'node:path'
const output=process.argv[2]
if(!output)throw Error('Usage: node fetch-aec.mjs output/vendor')
const url='https://registry.npmjs.org/@ennuicastr/webrtcaec3.js/-/webrtcaec3.js-0.3.0.tgz'
const integrity='ZfijX3Pzqr2zY2nTBE+APGB4X8q3up5vqQgmuolCvC2WTYYWvivf3GGVFZnTr6n/kZa9w3Y5P4ugwcrOmsqXZQ=='
const response=await fetch(url);if(!response.ok)throw Error(`HTTP ${response.status}`)
const bytes=Buffer.from(await response.arrayBuffer())
if(createHash('sha512').update(bytes).digest('base64')!==integrity)throw Error('AEC3 integrity mismatch')
const tar=gunzipSync(bytes), allowed=new Set(['package/dist/webrtcaec3-0.3.0.js','package/dist/webrtcaec3-0.3.0.wasm','package/package.json','package/README.md','package/license.js','package/dist/webrtcaec3.types.d.ts'])
for(let at=0;at+512<=tar.length;){
  const name=tar.subarray(at,at+100).toString().replace(/\0.*$/s,'')
  if(!name)break
  const size=parseInt(tar.subarray(at+124,at+136).toString().replace(/\0.*$/s,'').trim(),8)
  if(!Number.isSafeInteger(size)||size<0||at+512+size>tar.length)throw Error('Invalid archive')
  if(allowed.has(name)){
    const path=resolve(output,name);await mkdir(resolve(path,'..'),{recursive:true})
    await writeFile(path,tar.subarray(at+512,at+512+size));allowed.delete(name)
  }
  at+=512+Math.ceil(size/512)*512
}
if(allowed.size)throw Error('Incomplete AEC3 package')
await writeFile(resolve(output,'provenance.json'),JSON.stringify({url,version:'0.3.0',integrity:'sha512-'+integrity,licenses:'BSD-3-Clause WebRTC, Apache-2.0 components; see bundled license.js',boundary:'Experimental external WASM dependency; not installed in client or loaded by production'},null,2))
console.log('Verified AEC3 0.3.0 extracted')
