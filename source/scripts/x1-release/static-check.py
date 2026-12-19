from pathlib import Path
import re, sys
root=Path.cwd()
patterns=[re.compile(x) for x in [r'-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----',r'\bghp_[A-Za-z0-9]{30,}\b',r'\bgithub_pat_[A-Za-z0-9_]{30,}\b',r'\bsk-proj-[A-Za-z0-9_-]{30,}\b',r'\bsk_live_[A-Za-z0-9]{16,}\b']]
findings=[]
for p in sorted(root.rglob('*')):
    if not p.is_file() or any(k in p.parts for k in ('node_modules','.git','.output','.wrangler')): continue
    if p.name.startswith('.env') or p.suffix in ('.pem','.key','.p12','.pfx'):
        findings.append(str(p));continue
    try: s=p.read_text(encoding='utf-8')
    except UnicodeError: continue
    if any(x.search(s) for x in patterns): findings.append(str(p))
print('Static key/file scan:',len(findings),'candidate findings (no secret values printed)')
for p in findings: print(p)
sys.exit(bool(findings))
