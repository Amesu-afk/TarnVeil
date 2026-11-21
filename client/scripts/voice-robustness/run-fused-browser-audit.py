"""Loopback-only research runner using the existing Playwright CLI skill."""
import argparse,json,re,shlex,subprocess,time
from pathlib import Path
p=argparse.ArgumentParser();p.add_argument('--root',required=True);a=p.parse_args();repo=Path(__file__).resolve().parents[3];root=Path(a.root).resolve();assert not(root/'driver-result.json').exists()
def cli(*args):
 command=['/c/Users/vanek/.codex/skills/playwright/scripts/playwright_cli.sh','--session','fusedaudit',*args];r=subprocess.run(['C:/Program Files/Git/bin/bash.exe','-lc',shlex.join(command)],cwd=repo,capture_output=True,text=True,timeout=45)
 if r.returncode:raise RuntimeError(r.stdout+r.stderr)
 return r.stdout
server=subprocess.Popen(['node','client/scripts/voice-robustness/serve-fused-browser-audit.mjs',str(root)],cwd=repo,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True)
try:
 url=server.stdout.readline().strip();assert re.fullmatch(r'http://127\.0\.0\.1:\d+/',url),url;cli('open',url);snapshot=cli('snapshot');inline=re.search(r'```yaml\n(.*?)```',snapshot,re.S)
 if inline:content=inline[1]
 else:
  match=re.search(r'\[Snapshot\]\(([^)]+)\)',snapshot);assert match,snapshot;content=(repo/match[1].replace('\\','/')).read_text(encoding='utf-8')
 ref=re.search(r'button "Run fused browser check" \[ref=(e\d+)\]',content);assert ref,content;cli('click',ref[1]);deadline=time.monotonic()+180
 while True:
  response=cli('eval','({done:window.auditDone,error:window.auditError,results:window.auditResults})');state=json.JSONDecoder().raw_decode(response.split('### Result\n',1)[1].lstrip())[0]
  if state.get('error'):raise RuntimeError(state['error'])
  if state.get('done'):break
  if time.monotonic()>deadline:raise TimeoutError('Fused browser audit')
  time.sleep(3)
 assert len(state['results'])==len(json.loads((root/'plan.json').read_text(encoding='utf-8'))['cases']);(root/'driver-result.json').write_text(json.dumps(state,indent=2),encoding='utf-8');print(json.dumps(state))
finally:
 try:cli('close')
 finally:server.terminate();server.wait(timeout=10)
