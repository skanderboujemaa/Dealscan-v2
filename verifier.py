from pathlib import Path
import json,hashlib
root=Path(__file__).resolve().parent
m=json.loads((root/'MANIFEST.json').read_text())
for key,h in m['files'].items():
 p=root/key
 if not p.is_file() or hashlib.sha256(p.read_bytes()).hexdigest()!=h: raise SystemExit('Écart '+key)
print(len(m['files']),'empreintes conformes')
