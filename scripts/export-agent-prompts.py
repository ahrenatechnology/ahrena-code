"""Export inspectable agent instructions from the same snapshot used by the runtime."""
import base64
import gzip
import json
from pathlib import Path
import re

repo = Path(__file__).resolve().parents[1]
metadata = (repo / 'packages/contracts/src/frameworkAgents.ts').read_text()
revision = re.search(r'FRAMEWORK_REVISION = "([0-9a-f]+)"', metadata).group(1)
bundle = (repo / 'apps/server/src/ahrena/frameworkBundle.ts').read_text()
files = json.loads(gzip.decompress(base64.b64decode(re.search(r'FRAMEWORK_BUNDLE =\s*"([^"]+)"', bundle).group(1))))
target = repo / 'apps/web/public/agents/prompts' / revision
target.mkdir(parents=True, exist_ok=True)
for source in re.findall(r'source: "([^"]+)"', metadata):
    body = re.sub(r'^---\r?\n[\s\S]*?\r?\n---\r?\n', '', files[source])
    (target / Path(source).with_suffix(".txt").name).write_text(body)
print(f'Exported agent prompts from {revision}')

auto = (repo / "apps/server/src/ahrena/autoInstructions.ts").read_text()
communication = re.sub(r"^---\r?\n[\s\S]*?\r?\n---\r?\n", "", files["foundation/rules/person-facing-text.md"])
(target / "auto.txt").write_text(re.search(r"AHRENA_AUTO_INSTRUCTIONS = `([\s\S]*?)`;", auto).group(1) + "\n\n" + communication)
