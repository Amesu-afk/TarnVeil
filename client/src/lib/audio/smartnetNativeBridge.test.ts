import {afterEach,describe,expect,it,vi} from 'vitest'
const mocks=vi.hoisted(()=>({invoke:vi.fn()}))
vi.mock('@tauri-apps/api/core',()=>({invoke:mocks.invoke}))
import {createNativeSmartNetBridge} from './smartnetNativeBridge'
afterEach(()=>{vi.unstubAllGlobals();vi.unstubAllEnvs();vi.clearAllMocks()})
describe('native desktop backend selection',()=>{
 it('keeps normal packaged Tauri on WASM while its installed native channel is slower',async()=>{
  vi.stubEnv('DEV',false);vi.stubGlobal('window',{__TAURI_INTERNALS__:{}})
  expect(await createNativeSmartNetBridge()).toBeNull();expect(mocks.invoke).not.toHaveBeenCalled()
 })
 it('allows the same Tauri engine in explicitly opted-in QA and releases its capability',async()=>{
  vi.stubEnv('DEV',false);vi.stubGlobal('window',{__TAURI_INTERNALS__:{},__TARNVEIL_SMARTNET_NATIVE_QA__:true})
  const token='0123456789abcdef0123456789abcdef',url='http://smartnet.localhost/session/'+token
  mocks.invoke.mockResolvedValue(url)
  const bridge=await createNativeSmartNetBridge();expect(bridge?.endpoint).toEqual({transport:'fetch',url})
  bridge!.dispose();expect(mocks.invoke).toHaveBeenLastCalledWith('smartnet_native_close',{token})
 })
})
