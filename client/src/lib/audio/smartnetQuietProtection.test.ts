import { describe, expect, it } from 'vitest'
import { SmartNetQuietProtection } from './smartnetQuietProtection'
import type { SmartNetQuietProtectionProfile } from './smartnetQuietProtection'

const length = 1028, half = 514
function input(level: number): Float32Array {
  const x = new Float32Array(length)
  x[20] = x[half + 20] = level
  // Upper frequency and DC bins are outside the protective taper.
  x[400] = x[half + 400] = level / 2
  return x
}
function output(x: Float32Array): Float32Array {
  const y = new Float32Array(length)
  for (let at=0;at<length;at+=2) { y[at]=x[at]*.001; y[at+1]=x[at]*.04 }
  y[400]=y[half+400]=-.2
  y[0]=y[half]=-.001
  return y
}
function calibrate(guard: SmartNetQuietProtection): void {
  const background=input(.003)
  for(let i=0;i<20;i++)guard.apply(background,output(background))
}

describe.each(['protect12-v1', 'protect12-bounded-v1'] as SmartNetQuietProtectionProfile[])('SmartNet quiet protection %s', profile => {
  it('preserves an inactive neural result exactly, including negative values', () => {
    const guard=new SmartNetQuietProtection(profile),x=new Float32Array(length),y=new Float32Array(length).fill(-.001),original=y.slice()
    for(let i=0;i<1000;i++)guard.apply(x,y)
    expect(y).toEqual(original)
  })

  it('raises the in-phase component while preserving quadrature and inactive bins', () => {
    const guard=new SmartNetQuietProtection(profile);calibrate(guard)
    const x=input(1);let y=output(x)
    for(let i=0;i<8;i++){y=output(x);guard.apply(x,y)}
    expect(y[20]).toBeGreaterThan(.2)
    expect(y[21]).toBeCloseTo(.04,7)
    expect(y[400]).toBe(Math.fround(-.2))
    expect(y[0]).toBeCloseTo(-.001,7)
    const alreadyPreserved=output(x);alreadyPreserved[20]=.7
    guard.apply(x,alreadyPreserved)
    expect(alreadyPreserved[20]).toBeCloseTo(.7,7)
  })

  it('does not use a later subframe to change the current subframe', () => {
    const a=new SmartNetQuietProtection(profile),b=new SmartNetQuietProtection(profile);calibrate(a);calibrate(b)
    const xa=input(1),xb=xa.slice();xb[half+20]=10
    const ya=output(xa),yb=output(xb);a.apply(xa,ya);b.apply(xb,yb)
    expect(ya.subarray(0,half)).toEqual(yb.subarray(0,half))
  })

  it('clears calibration and persistence on a new source generation', () => {
    const guard=new SmartNetQuietProtection(profile),fresh=new SmartNetQuietProtection(profile);calibrate(guard)
    const x=input(1)
    for(let i=0;i<8;i++)guard.apply(x,output(x))
    guard.reset()
    for(let i=0;i<10;i++){const a=output(x),b=output(x);guard.apply(x,a);fresh.apply(x,b);expect(a).toEqual(b)}
  })

  it('rejects an incompatible analysis or output grid', () => {
    const guard=new SmartNetQuietProtection(profile)
    expect(()=>guard.apply(new Float32Array(514),new Float32Array(length))).toThrow('spectrum shape')
    expect(()=>guard.apply(new Float32Array(length),new Float32Array(514))).toThrow('spectrum shape')
  })
})

it('bounds a new spectral burst without muting the neural result or sustained quiet sound', () => {
  const a=new SmartNetQuietProtection('protect12-v1'),b=new SmartNetQuietProtection('protect12-bounded-v1')
  calibrate(a);calibrate(b)
  const x=input(1),unbounded=output(x),bounded=output(x)
  a.apply(x,unbounded);b.apply(x,bounded)
  expect(unbounded[half+20]).toBeGreaterThan(.03)
  expect(bounded[half+20]).toBeCloseTo(.001,7)
  expect(bounded[half+21]).toBeCloseTo(.04,7)
  for(let i=0;i<8;i++){const steady=output(x);b.apply(x,steady);if(i===7)expect(steady[half+20]).toBeGreaterThan(.2)}
})
