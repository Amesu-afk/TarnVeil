import {readFile,open,rename} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {resolve} from 'node:path'
export const digest=bytes=>createHash('sha256').update(bytes).digest('hex')
let sequence=0
export async function atomicWrite(path,bytes){
  const temporary=path+'.tmp-'+process.pid+'-'+sequence++,handle=await open(temporary,'wx')
  try{await handle.writeFile(bytes);await handle.sync()}finally{await handle.close()}
  await rename(temporary,path)
}
export async function loadProgress(folder,identity){
  try{
    const source=await readFile(resolve(folder,'progress.json'),'utf8')
    if(source.includes('\0'))throw Error('Corrupt checkpoint: zero-filled content; use a fresh output name')
    let data
    try{data=JSON.parse(source)}catch{throw Error('Corrupt checkpoint: invalid JSON; use a fresh output name')}
    if(!data||!Array.isArray(data.rows)||!data.identity)throw Error('Corrupt checkpoint: invalid structure')
    if(JSON.stringify(data.identity)!==JSON.stringify(identity))throw Error('Changed experiment identity; use a new output name')
    const seen=new Set()
    for(const row of data.rows){
      if(seen.has(row.id))throw Error('Duplicate checkpoint case');seen.add(row.id)
      if(digest(await readFile(resolve(folder,row.id+'.wav')))!==row.sha256)throw Error('Changed checkpoint WAV: '+row.id)
    }
    return data.rows
  }catch(e){if(e.code==='ENOENT'&&e.path===resolve(folder,'progress.json'))return [];throw e}
}
export async function saveProgress(folder,identity,rows){await atomicWrite(resolve(folder,'progress.json'),JSON.stringify({identity,rows},null,2))}
