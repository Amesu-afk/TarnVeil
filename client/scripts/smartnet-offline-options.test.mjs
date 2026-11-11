import test from 'node:test'
import assert from 'node:assert/strict'
import {parseSmartNetOfflineArgs as parse} from './smartnet-offline-options.mjs'
test('legacy invocation remains model-only and is marked implicit',()=>{
  assert.deepEqual(parse(['in.wav','out.wav']),{input:'in.wav',output:'out.wav',model:null,maskLookahead:false,profile:'model-only',profileExplicit:false})
})
test('current production neural profile is explicit',()=>{
  assert.equal(parse(['in.wav','out.wav','--profile','production']).profile,'production')
  assert.equal(parse(['--profile','model-only','in.wav','out.wav']).profileExplicit,true)
})
test('production cannot silently borrow a future mask',()=>{
  assert.throws(()=>parse(['in.wav','out.wav','--profile','production','--mask-lookahead']),/mask-lookahead/)
})
test('historical mask experiment remains explicitly reproducible',()=>{
  assert.equal(parse(['in.wav','out.wav','--mask-lookahead']).maskLookahead,true)
  assert.equal(parse(['in.wav','out.wav','--mask-lookahead','--no-mask-lookahead']).maskLookahead,false)
})
test('missing or unknown profile/model arguments fail before loading a model',()=>{
  for(const args of [['--profile'],['--model','--mask-lookahead'],['--profile','wrong'],['--unknown']])assert.throws(()=>parse(['in.wav','out.wav',...args]))
})
test('input/output are required',()=>{
  assert.throws(()=>parse(['in.wav']))
  assert.throws(()=>parse(['in.wav','out.wav','extra.wav']))
})
