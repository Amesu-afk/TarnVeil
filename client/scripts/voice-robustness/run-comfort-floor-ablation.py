"""Run a loopback-only post-stage comparison with the Playwright CLI."""
import argparse
import json
import re
import shlex
import subprocess
import time
from pathlib import Path

p = argparse.ArgumentParser()
p.add_argument('--root', default='output/playwright/comfort-floor-ablation-20261022')
a = p.parse_args()
repo = Path(__file__).resolve().parents[3]
root = (repo / a.root).resolve()
assert not (root / 'driver-result.json').exists()


def cli(*args):
    command = ['/c/Users/vanek/.codex/skills/playwright/scripts/playwright_cli.sh', '--session', 'comfortfloor', *args]
    result = subprocess.run(['C:/Program Files/Git/bin/bash.exe', '-lc', shlex.join(command)], cwd=repo, capture_output=True, text=True, timeout=45)
    if result.returncode:
        raise RuntimeError(result.stdout + result.stderr)
    return result.stdout


server = subprocess.Popen(['node', 'client/scripts/voice-robustness/serve-comfort-floor-ablation.mjs', str(root)], cwd=repo, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
try:
    url = server.stdout.readline().strip()
    assert re.fullmatch(r'http://127\.0\.0\.1:\d+/', url), url
    cli('open', url)
    snapshot = cli('snapshot')
    inline = re.search(r'```yaml\n(.*?)```', snapshot, re.S)
    if inline:
        content = inline[1]
    else:
        match = re.search(r'\[Snapshot\]\(([^)]+)\)', snapshot)
        assert match, snapshot
        content = (repo / match[1].replace('\\', '/')).read_text(encoding='utf-8')
    reference = re.search(r'button "Run comfort comparison" \[ref=(e\d+)\]', content)
    assert reference, content
    cli('click', reference[1])
    deadline = time.monotonic() + 120
    while True:
        response = cli('eval', '({done:window.auditDone,error:window.auditError,results:window.auditResults})')
        state = json.JSONDecoder().raw_decode(response.split('### Result\n', 1)[1].lstrip())[0]
        if state.get('error'):
            raise RuntimeError(state['error'])
        if state.get('done'):
            break
        if time.monotonic() > deadline:
            raise TimeoutError('Comfort comparison')
        time.sleep(3)
    assert len(state['results']) == len(json.loads((root / 'plan.json').read_text())['cases'])
    (root / 'driver-result.json').write_text(json.dumps(state, indent=2), encoding='utf-8')
    print(json.dumps(state))
finally:
    try:
        cli('close')
    finally:
        server.terminate()
        server.wait(timeout=10)
