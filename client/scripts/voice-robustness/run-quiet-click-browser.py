"""Drive the Playwright CLI with fresh browser processes for frozen replay plans."""
import argparse,hashlib,json,re,shlex,subprocess,time,urllib.request
from pathlib import Path
p=argparse.ArgumentParser();p.add_argument('--root',default='output/voice-quiet-click-validation-20261021');a=p.parse_args()
repo=Path(__file__).resolve().parents[3];root=(repo/a.root).resolve();bash='C:/Program Files/Git/bin/bash.exe';wrapper='/c/Users/vanek/.codex/skills/playwright/scripts/playwright_cli.sh'
load=lambda p:json.loads(p.read_text(encoding='utf-8'));sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
def cli(*args):
 r=subprocess.run([bash,'-lc',shlex.join([wrapper,'--session','quietclick',*args])],cwd=repo,capture_output=True,text=True,timeout=45)
 if r.returncode:raise RuntimeError(r.stdout+r.stderr)
 return r.stdout
def result(text):return json.JSONDecoder().raw_decode(text.split('### Result\n',1)[1].lstrip())[0]
plans=load(root/'browser-plans.json');completed=[]
try:
 for plan in plans:
  folder=Path(plan['output']);scene=plan['cases'][0];branch=plan['modelIdentity']['branch'];ident=scene+'--'+branch;metadata=folder/(scene+'--protect12-bounded-v1')/'metadata.json'
  if metadata.exists():
   m=load(metadata);assert m['modelIdentity']==plan['modelIdentity']and m['sourceStartFrame']-m['stats']['sourceOriginFrame']==96000
   completed.append(ident);print(json.dumps({'id':ident,'alreadyCaptured':True}),flush=True);continue
  for name,digest in plan['harness'].items():assert sha(Path(__file__).parent/name)==digest,'Pending harness changed after freeze'
  server=None
  try:
   existingConfig=None
   if (folder/'server.json').exists():
    url='http://127.0.0.1:'+str(load(folder/'server.json')['port'])+'/'
    try:
     with urllib.request.urlopen(url+'config',timeout=3)as r:existingConfig=json.load(r)
    except (OSError,ValueError):pass
   if existingConfig is None:
    server=subprocess.Popen(['node','client/scripts/voice-robustness/serve-public-pipeline-audit.mjs',str(folder),'custom',str(root/(ident+'-browser-plan.json'))],cwd=repo,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True)
    url=server.stdout.readline().strip()
    if not re.fullmatch(r'http://127\.0\.0\.1:\d+/',url):raise RuntimeError('Invalid server startup '+url)
   with urllib.request.urlopen(url+'config',timeout=10)as r:config=json.load(r)
   assert config['modelIdentity']==plan['modelIdentity']and config['fixedSourceLeadSamples']==96000
   cli('open',url);snapshot=cli('snapshot');inline=re.search(r'```yaml\n(.*?)```',snapshot,re.S);match=re.search(r'\[Snapshot\]\(([^)]+)\)',snapshot)
   if inline:content=inline[1]
   elif match:content=(repo/match[1].replace('\\','/')).read_text(encoding='utf-8')
   else:raise RuntimeError('Missing CLI snapshot '+snapshot)
   ref=re.search(r'button "Run public pipeline audit" \[ref=(e\d+)\]',content)
   if not ref:raise RuntimeError('Run button absent from fresh snapshot')
   cli('click',ref[1]);deadline=time.monotonic()+90
   while True:
    state=result(cli('eval','({done:window.auditDone,error:window.auditError,results:window.auditResults})'))
    if state.get('error'):raise RuntimeError(state['error'])
    if state.get('done'):break
    if time.monotonic()>deadline:raise TimeoutError(ident)
    time.sleep(2)
   assert metadata.exists();m=load(metadata);assert m['modelIdentity']==plan['modelIdentity']and m['sourceStartFrame']-m['stats']['sourceOriginFrame']==96000
   completed.append(ident);print(json.dumps({'id':ident,'stats':m['stats'],'failures':m['failures']}),flush=True)
  finally:
   cli('close')
   if server:server.terminate();server.wait(timeout=10)
finally:
 record={'completed':completed,'driverSha256':sha(Path(__file__)),'scope':'Muted digital replay via Playwright CLI, no microphone access.'}
 (root/('browser-driver-attempt-'+str(time.time_ns())+'.json')).write_text(json.dumps(record,indent=2),encoding='utf-8')
 (root/'browser-driver-result.json').write_text(json.dumps(record,indent=2),encoding='utf-8')
