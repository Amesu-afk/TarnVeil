// Windows CPU assets are versioned by checksum; model selection never downloads weights.
import {readFile,writeFile,mkdir,copyFile,stat,unlink} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {join} from 'node:path'

const root=fileURLToPath(new URL('../',import.meta.url)),assets=join(root,'smartnet-native-assets')
const version='1.28.0',archiveName=`onnxruntime-win-x64-${version}.zip`
const archiveSha='abef733dacbe2f571547a7150b479b5cb9cc0df22f96c24983a42cadb1b4f8bc'
const runtimeSha='18370c375f07357fa5874344a9d9ac17e6b6fe1eb18b1dd209d79483b4470257'
const digest=bytes=>createHash('sha256').update(bytes).digest('hex')
const valid=async(file,sha)=>{try{return digest(await readFile(file))===sha}catch{return false}}
if(process.platform!=='win32'||process.arch!=='x64')throw Error('SmartNet native assets currently support Windows x64')
await mkdir(assets,{recursive:true})
if(!await valid(join(assets,'onnxruntime.dll'),runtimeSha)){
  const supplied=process.argv.find(x=>x.startsWith('--archive='))?.slice(10)
  const zip=supplied??join(root,'src-tauri','target',archiveName)
  if(!supplied)await mkdir(join(root,'src-tauri','target'),{recursive:true})
  if(!await valid(zip,archiveSha)){
    if(supplied)throw Error('Supplied ORT archive checksum mismatch')
    const response=await fetch(`https://github.com/microsoft/onnxruntime/releases/download/v${version}/${archiveName}`)
    if(!response.ok)throw Error(`Official ORT archive HTTP ${response.status}`)
    const bytes=new Uint8Array(await response.arrayBuffer())
    if(digest(bytes)!==archiveSha)throw Error('Official ORT archive checksum mismatch')
    await writeFile(zip,bytes)
  }
  const extraction=`Add-Type -AssemblyName System.IO.Compression.FileSystem
$taskZip=[IO.Compression.ZipFile]::OpenRead($env:TARNVEIL_NATIVE_ZIP)
try {
  foreach($taskName in @('lib/onnxruntime.dll','lib/onnxruntime_providers_shared.dll','LICENSE','ThirdPartyNotices.txt')) {
    $taskEntry=$taskZip.GetEntry('onnxruntime-win-x64-1.28.0/'+$taskName)
    if(-not $taskEntry) { if($taskName.EndsWith('.dll')) { throw 'Missing native runtime DLL' }; continue }
    $taskDestination=[IO.Path]::Combine($env:TARNVEIL_NATIVE_ASSETS,[IO.Path]::GetFileName($taskName))
    [IO.Compression.ZipFileExtensions]::ExtractToFile($taskEntry,$taskDestination,$true)
  }
} finally { $taskZip.Dispose() }`
  const result=spawnSync('powershell.exe',['-NoProfile','-Command',extraction],{stdio:'inherit',windowsHide:true,env:{...process.env,TARNVEIL_NATIVE_ZIP:zip,TARNVEIL_NATIVE_ASSETS:assets}})
  if(result.status!==0||!await valid(join(assets,'onnxruntime.dll'),runtimeSha))throw Error('Native runtime extraction failed')
}
const currentContract=JSON.parse(await readFile(join(root,'smartnet-assets','smartnet-v54-clicks-v1.json'),'utf8'))
const models=[
  {id:'smartnet-v54-psa',source:join(root,'smartnet-assets','smartnet-v54-psa.onnx'),sha256:'37009b8639e3e1eb65d065b4b93e4053bf59485e8baed4e5afe50b4b8cdff5ce'},
  {id:'smartnet-v54-clicks-v1',source:join(root,'smartnet-assets',currentContract.file),sha256:currentContract.sha256},
]
if(process.argv.includes('--qa-v5'))models.push({id:'smartnet-v5-candidate',source:join(root,'..','output','playwright','smart-release-prep-2026-10-05','candidate.onnx'),sha256:'ddbd499da622d7017316407e7ab9fad310777b0338e7910c70ea3bfaa54b5b44'})
else await unlink(join(assets,'smartnet-v5-candidate.onnx')).catch(e=>{if(e.code!=='ENOENT')throw e})
for(const m of models){
  if(!await valid(m.source,m.sha256))throw Error(`Frozen native model checksum mismatch: ${m.id}`)
  await copyFile(m.source,join(assets,m.id+'.onnx'))
}
if(!process.argv.includes('--assets-only')){
  const result=spawnSync('cargo',['build','--locked','--release','--manifest-path',join(root,'smartnet-native','Cargo.toml'),'--target-dir',join(root,'src-tauri','target')],{stdio:'inherit',windowsHide:true})
  if(result.status!==0)throw Error('Native helper build failed')
  await copyFile(join(root,'src-tauri','target','release','tarnveil-smartnet-native.exe'),join(assets,'tarnveil-smartnet-native.exe'))
}
const manifest={version,provider:'CPUExecutionProvider',archiveSha256:archiveSha,runtimeSha256:runtimeSha,source:`https://github.com/microsoft/onnxruntime/releases/tag/v${version}`,models:models.map(({id,sha256})=>({id,sha256}))}
await writeFile(join(assets,'manifest.json'),JSON.stringify(manifest,null,2)+'\n')
console.log(JSON.stringify({assets,models:manifest.models,bytes:(await stat(join(assets,'onnxruntime.dll'))).size}))
