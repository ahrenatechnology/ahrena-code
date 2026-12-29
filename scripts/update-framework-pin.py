"""Move the framework pin to a clean checkout's HEAD and regenerate everything derived from it.

Usage: python3 scripts/update-framework-pin.py <framework-checkout>

The catalog fields no agent definition carries (an agent's type and specialties, a plugin's
specialty) are kept from the current catalog by id. A new agent or plugin without them, or an
agent that left the framework with no successor recorded, stops the run before any file moves.
"""

from __future__ import annotations

import json
import re
import shutil
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
AGENTS_TS = "packages/contracts/src/frameworkAgents.ts"
SKILLS_TS = "packages/contracts/src/frameworkSkills.ts"
RUNTIME_TEST = "apps/server/src/ahrena/frameworkRuntime.test.ts"
BUNDLE_TS = "apps/server/src/ahrena/frameworkBundle.ts"
REGENERATED = (
    BUNDLE_TS,
    "apps/server/src/ahrena/__snapshots__/auto-instructions.main.txt",
    "apps/server/src/ahrena/__snapshots__/auto-coordination-prompt.main.txt",
    "apps/server/src/provider/agentContextBudget.json",
)
PROMPTS_DIR = "apps/web/public/agents/prompts"
SNAPSHOT_TESTS = ("src/ahrena/autoPersona.test.ts", "src/provider/AgentContextBudget.test.ts")
AGENT_FIELDS = ("name", "role", "description", "tools", "model")
LINE_WIDTH = 100
AGENTS_START = "export const FRAMEWORK_AGENTS = ["
PLUGINS_START = "const PLUGIN_SKILLS = ["
COMPATIBLE_START = "COMPATIBLE_FRAMEWORK_REVISIONS = ["
LIST_END = "\n] as const;\n"
AGENT_SKILLS_START = re.compile(r"export const FRAMEWORK_AGENT_SKILLS\b[^=\n]*= \{")
RECORD_END = "\n};\n"
FACET = r'\{ id: "([^"]+)", label: "([^"]+)" \}'
NOT_WORD = r"[\w-]"

Known = dict[str, tuple["Facet", tuple["Facet", ...]]]


class PinError(Exception):
    """A reason the pin cannot move, worded for the operator who ran the script."""


@dataclass(frozen=True)
class Facet:
    id: str
    label: str

    def literal(self) -> str:
        return f"{{ id: {quote(self.id)}, label: {quote(self.label)} }}"


@dataclass(frozen=True)
class Agent:
    fields: tuple[tuple[str, str], ...]
    kind: Facet
    specialties: tuple[Facet, ...]

    def value(self, key: str) -> str:
        return dict(self.fields)[key]


@dataclass(frozen=True)
class PluginSkills:
    plugin: str
    directory: str
    specialty: Facet
    skills: tuple[str, ...]


@dataclass(frozen=True)
class Sources:
    agents_ts: str
    skills_ts: str
    runtime_test: str


def quote(value: str) -> str:
    return json.dumps(value, ensure_ascii=False)


# ---- the framework checkout -------------------------------------------------------------


def git(checkout: Path, *args: str) -> str:
    result = subprocess.run(
        ["git", *args], cwd=checkout, capture_output=True, text=True, check=False
    )
    if result.returncode != 0:
        raise PinError(f"{checkout} is not a readable git checkout (git {args[0]} failed)")
    return result.stdout


def framework_head(checkout: Path) -> str:
    head = git(checkout, "rev-parse", "HEAD").strip()
    if git(checkout, "status", "--porcelain").strip():
        raise PinError("the framework checkout has uncommitted changes; commit or discard them")
    return head


def framework_files(checkout: Path) -> dict[str, str]:
    files: dict[str, str] = {}
    for path in git(checkout, "ls-files").splitlines():
        if path.startswith((".github/", "tests/")):
            continue
        try:
            files[path] = (checkout / path).read_text()
        except UnicodeDecodeError:
            continue
    return files


def frontmatter(text: str) -> dict[str, str]:
    match = re.match(r"---\r?\n([\s\S]*?)\r?\n---\r?\n", text)
    if not match:
        return {}
    return dict(re.findall(r"^([A-Za-z][\w-]*): (.*)$", match.group(1), re.MULTILINE))


def plugin_manifest(files: dict[str, str], root: str) -> tuple[str, str]:
    manifest = files.get(f"{root}/.claude-plugin/plugin.json")
    if manifest is None:
        raise PinError(f"{root}/.claude-plugin/plugin.json is missing from the framework")
    parsed = json.loads(manifest)
    return str(parsed["name"]), str(parsed["version"])


# ---- what the current catalog records ---------------------------------------------------


def block(text: str, start: str | re.Pattern[str], end: str) -> tuple[int, int]:
    pattern = start if isinstance(start, re.Pattern) else re.compile(re.escape(start))
    found = pattern.search(text)
    stop = text.find(end, found.end()) if found else -1
    if not found or stop < 0:
        raise PinError(f"cannot find the block {pattern.pattern!r} in the catalog")
    return found.start(), stop + len(end)


def current_pin(agents_ts: str) -> str:
    match = re.search(r'FRAMEWORK_REVISION = "([0-9a-f]{40})"', agents_ts)
    if not match:
        raise PinError(f"cannot read FRAMEWORK_REVISION in {AGENTS_TS}")
    return match.group(1)


def known_agents(agents_ts: str) -> Known:
    start, stop = block(agents_ts, AGENTS_START, LIST_END)
    known: Known = {}
    for entry in agents_ts[start:stop].split('\n    id: "')[1:]:
        kind = re.search("type: " + FACET, entry)
        listed = re.search(r"specialties: \[([\s\S]*?)\]", entry)
        if kind and listed:
            facets = tuple(Facet(*facet) for facet in re.findall(FACET, listed.group(1)))
            known[entry.split('"', 1)[0]] = (Facet(*kind.groups()), facets)
    return known


def known_specialties(skills_ts: str) -> dict[str, Facet]:
    start, stop = block(skills_ts, PLUGINS_START, LIST_END)
    pattern = r'plugin: "([^"]+)",\s*directory: "[^"]+",\s*specialty: ' + FACET
    found = re.findall(pattern, skills_ts[start:stop])
    return {plugin: Facet(facet_id, label) for plugin, facet_id, label in found}


def retired_agents(agents_ts: str) -> set[str]:
    found = re.search(r"RETIRED_AGENT_SUCCESSORS = \{([\s\S]*?)\}", agents_ts)
    return set(re.findall(r'^\s*"([^"]+)":', found.group(1), re.MULTILINE)) if found else set()


# ---- the new catalog ----------------------------------------------------------------------


def agent_of(files: dict[str, str], source: str, known: Known) -> Agent:
    meta = frontmatter(files[source])
    missing = [field for field in AGENT_FIELDS if not meta.get(field)]
    if missing:
        raise PinError(f"{source}: {', '.join(missing)} missing from its frontmatter")
    plugin, version = plugin_manifest(files, str(Path(source).parent.parent))
    agent_id = f"{plugin}:{meta['name']}"
    if agent_id not in known:
        raise PinError(
            f"{agent_id}: type, specialties are in no agent definition; add its entry to "
            f"{AGENTS_TS} first"
        )
    fields = (
        ("id", agent_id),
        ("name", meta["name"]),
        ("role", meta["role"]),
        ("description", meta["description"]),
        ("modelHint", meta["model"]),
        ("tools", meta["tools"]),
        ("pluginVersion", version),
        ("source", source),
    )
    return Agent(fields, *known[agent_id])


def framework_agents(files: dict[str, str], agents_ts: str) -> tuple[list[Agent], list[str]]:
    known = known_agents(agents_ts)
    agents: list[Agent] = []
    reasons: list[str] = []
    for source in sorted(path for path in files if re.search(r"(^|/)agents/[^/]+\.md$", path)):
        try:
            agents.append(agent_of(files, source, known))
        except PinError as error:
            reasons.append(str(error))
    listed = {agent.value("id") for agent in agents}
    for gone in sorted(set(known) - listed - retired_agents(agents_ts)):
        reasons.append(f"{gone} left the framework; record its successor in RETIRED_AGENT_SUCCESSORS")
    return sorted(agents, key=lambda agent: agent.value("id")), reasons


def skill_name(files: dict[str, str], source: str) -> str:
    name = frontmatter(files[source]).get("name", "")
    folder = Path(source).parent.name
    if name != folder:
        raise PinError(f"{source}: its name {name!r} differs from its folder {folder!r}")
    return name


def plugin_of(files: dict[str, str], directory: str, sources: list[str], known: dict[str, Facet]) -> PluginSkills:
    plugin, _ = plugin_manifest(files, directory)
    if plugin not in known:
        raise PinError(
            f"{plugin}: specialty is in no plugin manifest; add its entry to {SKILLS_TS} first"
        )
    names = tuple(sorted(skill_name(files, source) for source in sources))
    return PluginSkills(plugin, directory, known[plugin], names)


def plugin_skills(files: dict[str, str], skills_ts: str) -> tuple[list[PluginSkills], list[str]]:
    known = known_specialties(skills_ts)
    grouped: dict[str, list[str]] = {}
    for source in sorted(path for path in files if re.search(r"(^|/)skills/[^/]+/SKILL\.md$", path)):
        grouped.setdefault(source[: source.index("skills/")].rstrip("/"), []).append(source)
    plugins: list[PluginSkills] = []
    reasons: list[str] = []
    for directory, sources in grouped.items():
        try:
            plugins.append(plugin_of(files, directory, sources, known))
        except PinError as error:
            reasons.append(str(error))
    return sorted(plugins, key=lambda plugin: plugin.plugin), reasons


def skills_loaded(definition: str, catalog: list[str]) -> tuple[list[str], list[str]]:
    """The skills a definition loads at its start, then the others it names, in catalog order."""
    setup = re.search(r"^## Before you start\n([\s\S]*?)^## ", definition, re.MULTILINE)
    always = [skill for skill in catalog if setup and f"`{skill}`" in setup.group(1)]
    named = [
        skill
        for skill in catalog
        if re.search(rf"(?<!{NOT_WORD}){re.escape(skill)}(?!{NOT_WORD})", definition, re.ASCII)
    ]
    return always, [skill for skill in named if skill not in always]


# ---- writing it as TypeScript, close to the formatter's shape -----------------------------


def member(indent: str, key: str, literal: str) -> str:
    line = f"{indent}{key}: {literal},"
    return line if len(line) <= LINE_WIDTH else f"{indent}{key}:\n{indent}  {literal},"


def broken_list(indent: str, key: str, literals: list[str]) -> str:
    items = [f"{indent}  {item}," for item in literals]
    return "\n".join([f"{indent}{key}: [", *items, f"{indent}],"])


def fitted_list(indent: str, key: str, literals: list[str]) -> str:
    line = f"{indent}{key}: [{', '.join(literals)}],"
    return line if len(line) <= LINE_WIDTH else broken_list(indent, key, literals)


def agent_literal(agent: Agent) -> str:
    facets = [facet.literal() for facet in agent.specialties]
    # The formatter breaks an array of more than one object onto one line each.
    specialties = (broken_list if len(facets) > 1 else fitted_list)("    ", "specialties", facets)
    lines = ["  {"]
    for key, value in agent.fields:
        lines.append(member("    ", key, quote(value)))
        if key == "name":
            lines.extend([member("    ", "type", agent.kind.literal()), specialties])
    return "\n".join([*lines, "  },"])


def plugin_literal(plugin: PluginSkills) -> str:
    return "\n".join(
        [
            "  {",
            member("    ", "plugin", quote(plugin.plugin)),
            member("    ", "directory", quote(plugin.directory)),
            member("    ", "specialty", plugin.specialty.literal()),
            fitted_list("    ", "skills", [quote(name) for name in plugin.skills]),
            "  },",
        ]
    )


def agent_skills_literal(agent_id: str, always: list[str], by_work: list[str]) -> str:
    return "\n".join(
        [
            f"  {quote(agent_id)}: {{",
            fitted_list("    ", "always", [quote(skill) for skill in always]),
            fitted_list("    ", "byWork", [quote(skill) for skill in by_work]),
            "  },",
        ]
    )


def replace_block(text: str, start: str | re.Pattern[str], end: str, body: str) -> str:
    begin, stop = block(text, start, end)
    opening = text[begin : text.index("\n", begin) + 1]
    return text[:begin] + opening + body + end + text[stop:]


def with_compatible(agents_ts: str, previous: str) -> str:
    """Keep selections saved at the previous pin readable, as each manual bump did."""
    begin, stop = block(agents_ts, COMPATIBLE_START, LIST_END)
    listed = agents_ts[begin:stop]
    anchor = "\n  FRAMEWORK_REVISION,\n"
    if f'"{previous}"' in listed:
        return agents_ts
    if anchor not in listed:
        raise PinError(f"{COMPATIBLE_START} in {AGENTS_TS} no longer opens with FRAMEWORK_REVISION")
    moved = listed.replace(anchor, f'{anchor}  "{previous}",\n', 1)
    return agents_ts[:begin] + moved + agents_ts[stop:]


def new_agents_ts(sources: Sources, head: str, agents: list[Agent]) -> str:
    previous = current_pin(sources.agents_ts)
    text = sources.agents_ts.replace(
        f'FRAMEWORK_REVISION = "{previous}"', f'FRAMEWORK_REVISION = "{head}"', 1
    )
    body = "\n".join(agent_literal(agent) for agent in agents)
    return with_compatible(replace_block(text, AGENTS_START, LIST_END, body), previous)


def new_skills_ts(files: dict[str, str], sources: Sources, agents: list[Agent], plugins: list[PluginSkills]) -> str:
    catalog = [f"{plugin.plugin}:{name}" for plugin in plugins for name in plugin.skills]
    loads = [
        agent_skills_literal(agent.value("id"), *skills_loaded(files[agent.value("source")], catalog))
        for agent in agents
    ]
    body = "\n".join(plugin_literal(plugin) for plugin in plugins)
    text = replace_block(sources.skills_ts, PLUGINS_START, LIST_END, body)
    return replace_block(text, AGENT_SKILLS_START, RECORD_END, "\n".join(loads))


def regenerated_sources(files: dict[str, str], sources: Sources, head: str) -> Sources:
    """Every catalog text at head, computed whole before any file is written."""
    agents, agent_reasons = framework_agents(files, sources.agents_ts)
    plugins, plugin_reasons = plugin_skills(files, sources.skills_ts)
    reasons = agent_reasons + plugin_reasons
    if reasons:
        raise PinError("the catalog cannot be built at this commit:\n  " + "\n  ".join(reasons))
    previous = current_pin(sources.agents_ts)
    return Sources(
        new_agents_ts(sources, head, agents),
        new_skills_ts(files, sources, agents, plugins),
        sources.runtime_test.replace(
            f'expect(FRAMEWORK_REVISION).toBe("{previous}")',
            f'expect(FRAMEWORK_REVISION).toBe("{head}")',
        ),
    )


# ---- applying it, all or nothing ------------------------------------------------------------


def saved(paths: list[Path]) -> dict[Path, bytes | None]:
    return {path: path.read_bytes() if path.exists() else None for path in paths}


def restore(contents: dict[Path, bytes | None], new_prompts: Path | None) -> None:
    for path, content in contents.items():
        if content is None:
            path.unlink(missing_ok=True)
        else:
            path.write_bytes(content)
    if new_prompts is not None:
        shutil.rmtree(new_prompts, ignore_errors=True)


def vp_command() -> str:
    local = REPO / "node_modules/.bin/vp"
    found = str(local) if local.exists() else shutil.which("vp")
    if found is None:
        raise PinError("vp is not installed; install the workspace dependencies first")
    return found


def step(label: str, command: list[str], cwd: Path) -> None:
    code = subprocess.run(command, cwd=cwd, check=False).returncode
    if code != 0:
        raise PinError(f"{label} failed (exit {code})")


def regenerate(framework: Path) -> None:
    vp = vp_command()
    bundle = [sys.executable, str(REPO / "scripts/bundle-ahrena-framework.py"), str(framework)]
    step("the framework bundle and prompt export", bundle, REPO)
    formatted = [vp, "fmt", AGENTS_TS, SKILLS_TS, RUNTIME_TEST, BUNDLE_TS]
    step("formatting the catalogs and the bundle", formatted, REPO)
    # Vitest reads a bare -u as `--update [type]`, which takes the first test file as its value.
    refresh = [vp, "test", "run", "--update=all", *SNAPSHOT_TESTS]
    step("snapshot and context-budget refresh", refresh, REPO / "apps/server")


def apply(framework: Path, head: str, updated: Sources) -> None:
    paths = [REPO / path for path in (AGENTS_TS, SKILLS_TS, RUNTIME_TEST, *REGENERATED)]
    prompts = REPO / PROMPTS_DIR / head
    before = saved(paths)
    new_prompts = None if prompts.exists() else prompts
    try:
        (REPO / AGENTS_TS).write_text(updated.agents_ts)
        (REPO / SKILLS_TS).write_text(updated.skills_ts)
        (REPO / RUNTIME_TEST).write_text(updated.runtime_test)
        regenerate(framework)
    except BaseException:
        restore(before, new_prompts)
        raise


def update(framework: Path) -> str:
    head = framework_head(framework)
    sources = Sources(*((REPO / path).read_text() for path in (AGENTS_TS, SKILLS_TS, RUNTIME_TEST)))
    previous = current_pin(sources.agents_ts)
    if head == previous:
        return f"The framework is already pinned at {head}; nothing to change."
    apply(framework, head, regenerated_sources(framework_files(framework), sources, head))
    return f"Pinned the framework at {head} (was {previous})."


def main(argv: list[str]) -> int:
    if len(argv) != 1:
        print("usage: update-framework-pin.py <framework-checkout>", file=sys.stderr)
        return 2
    try:
        print(update(Path(argv[0]).resolve()))
    except PinError as error:
        print(f"update-framework-pin: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
