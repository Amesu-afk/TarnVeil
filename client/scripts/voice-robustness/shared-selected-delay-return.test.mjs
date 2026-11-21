import test from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
registerHooks({resolve(s,c,next){try{return next(s,c)}catch(e){if(!s.startsWith('.'))throw e;return next(s+'.ts',c)}}})
const {LinearReturnEcho:Original}=await import('./selected-delay-return.ts')
const {LinearReturnEcho:Shared}=await import('./shared-selected-delay-return.ts')
test('shared predictor survives reset and repeated frame buffers without changing samples',()=>{
 const shared=new Shared(),reference=new Float32Array(480),input=new Float32Array(480),a=new Float32Array(480),b=new Float32Array(480)
 for(let pass=0;pass<2;pass++){
  if(pass)shared.reset()
  const original=new Original()
  for(let block=0;block<800;block++){
   for(let i=0;i<480;i++){
    const at=block*480+i,t=at/48000,delay=block<500?3840:7680,q=(at-delay)/48000
    reference[i]=.06*(Math.sin(2*Math.PI*(151*t+.6*Math.sin(3*t)))+.4*Math.sin(2*Math.PI*421*t))
    input[i]=at>=delay?.018*(Math.sin(2*Math.PI*(151*q+.6*Math.sin(3*q)))+.4*Math.sin(2*Math.PI*421*q)):0
    if(block>300&&block<650)input[i]+=.003*Math.sin(at*.033)
   }
   shared.process(reference,input,a);original.process(reference,input,b)
   assert.ok(a.every((v,i)=>Object.is(v,b[i])),`pass ${pass}, block ${block}`)
  }
  assert.equal(shared.selectedBlocks,original.selectedBlocks)
  assert.equal(shared.rejectedDelayMoves,original.rejectedDelayMoves)
 }
})
