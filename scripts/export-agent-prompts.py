"""Export inspectable agent instructions from the same snapshot used by the runtime."""
import base64
import gzip
import json
from pathlib import Path
import re
import subprocess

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

communication = re.sub(r"^---\r?\n[\s\S]*?\r?\n---\r?\n", "", files["foundation/rules/person-facing-text.md"])
# The Auto export is built by the source itself so it cannot drift from it.
script = "import { autoExportText } from './src/ahrena/autoInstructions.ts'; process.stdout.write(autoExportText(JSON.parse(process.argv[1])));"
auto = subprocess.run(["node", "--input-type=module", "-e", script, json.dumps(communication)], cwd=repo / "apps/server", check=True, capture_output=True, text=True).stdout
(target / "auto.txt").write_text(auto)
