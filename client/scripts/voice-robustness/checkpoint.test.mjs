import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdir,mkdtemp,writeFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {digest,atomicWrite,loadProgress,saveProgress} from './checkpoint.mjs'
const root=fileURLToPath(new URL('../../../output/voice-robustness-20261018/checkpoint-tests/',import.meta.url))
await mkdir(root,{recursive:true})
test('resume verifies identity, completed WAVs and missing-file failures',async()=>{
  const folder=await mkdtemp(resolve(root,'run-')),identity={corpus:'fixed',model:'fixed'}
  assert.deepEqual(await loadProgress(folder,identity),[])
  const bytes=Buffer.from('completed test audio')
  await atomicWrite(resolve(folder,'case.wav'),bytes)
  const rows=[{id:'case',sha256:digest(bytes)}];await saveProgress(folder,identity,rows)
  assert.deepEqual(await loadProgress(folder,identity),rows)
  await assert.rejects(()=>loadProgress(folder,{...identity,model:'changed'}),/identity/)
  await writeFile(resolve(folder,'case.wav'),'truncated')
  await assert.rejects(()=>loadProgress(folder,identity),/Changed checkpoint WAV/)
  await saveProgress(folder,identity,[{id:'missing',sha256:digest(bytes)}])
  await assert.rejects(()=>loadProgress(folder,identity),/ENOENT/)
})
test('interrupted zero-filled or truncated metadata is rejected without echoing its body',async()=>{
  const folder=await mkdtemp(resolve(root,'corrupt-')),identity={corpus:'fixed'}
  await writeFile(resolve(folder,'progress.json'),Buffer.alloc(1024))
  await assert.rejects(()=>loadProgress(folder,identity),/Corrupt checkpoint: zero-filled content/)
  await writeFile(resolve(folder,'progress.json'),'{"identity":')
  await assert.rejects(()=>loadProgress(folder,identity),/Corrupt checkpoint: invalid JSON/)
  await saveProgress(folder,identity,[]);assert.deepEqual(await loadProgress(folder,identity),[])
})
