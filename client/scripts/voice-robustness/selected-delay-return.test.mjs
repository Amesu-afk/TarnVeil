import test from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
registerHooks({resolve(s,c,next){try{return next(s,c)}catch(e){if(!s.startsWith('.'))throw e;return next(s+'.ts',c)}}})
const {LinearReturnEcho}=await import('./selected-delay-return.ts')
class Fake{constructor(gain){this.gain=gain}reset(){}process(r,x,y){for(let i=0;i<480;i++)y[i]=x[i]-this.gain*r[i]}}
function run(candidateGain,change=false){const base=new Fake(.2),candidate=new Fake(candidateGain),selector=new LinearReturnEcho(base,candidate),r=new Float32Array(480),x=new Float32Array(480),y=new Float32Array(480);let before=0,after=0,postBefore=0,postAfter=0
 for(let n=0;n<400;n++){if(change&&n===200)candidate.gain=.8;for(let i=0;i<480;i++){const at=n*480+i;r[i]=Math.sin(at*.031)*.03;const near=Math.cos(at*.057)*.007;x[i]=near+.3*r[i]}selector.process(r,x,y);if(n>100&&n<190)for(let i=0;i<480;i++){const near=Math.cos((n*480+i)*.057)*.007;before+=(Math.fround(x[i]-.2*r[i])-near)**2;after+=(y[i]-near)**2}if(n>=200)for(let i=0;i<480;i++){const near=Math.cos((n*480+i)*.057)*.007;postBefore+=(Math.fround(x[i]-.2*r[i])-near)**2;postAfter+=(y[i]-near)**2}}
 return{selector,before,after,postBefore,postAfter}}
test('promotes a persistently better prior-trained prediction',()=>{const r=run(.3);assert.ok(r.selector.selectedBlocks>100);assert.ok(r.after<r.before*.01)})
test('a worse shadow cannot override baseline',()=>{const r=run(.7);assert.equal(r.selector.selectedBlocks,0);assert.ok(Math.abs(r.after-r.before)<1e-12)})
test('new contradictory evidence releases the shadow without a long tail',()=>{const r=run(.3,true);assert.ok(10*Math.log10(r.postBefore/r.postAfter)>-.2)})
test('identical predictions stay byte exact and reset loses selection history',()=>{const a=new Fake(.3),b=new Fake(.3),g=new LinearReturnEcho(a,b),r=new Float32Array(480).fill(.1),x=new Float32Array(480).fill(.01),y=new Float32Array(480),expected=new Float32Array(480);a.process(r,x,expected);for(let n=0;n<100;n++){g.process(r,x,y);assert.deepEqual(y,expected)}g.reset();assert.equal(g.selectedBlocks,0);assert.equal(g.lower,-Infinity)})
