/*
 * The shell the gate installs. `core.hooksPath` points every git hook here, so each name must
 * hand on to the repository's own hook. git 2.34 has no config-based hooks to add one beside it.
 */

// `push-to-checkout` and `proc-receive` change what git does merely by existing, so they stay out.
export const HOOK_NAMES =
  "applypatch-msg pre-applypatch post-applypatch pre-commit pre-merge-commit prepare-commit-msg commit-msg post-commit pre-rebase post-checkout post-merge pre-push pre-receive update post-receive post-update reference-transaction pre-auto-gc post-rewrite sendemail-validate post-index-change".split(
    " ",
  );

export const HOOK_SCRIPT = `#!/bin/sh
# Installed by Ahrena Code: an agent's push needs the repository's fast check green on HEAD.
name=\${0##*/}
own=$(cd "$(dirname "$0")" && pwd -P)

# The repository's own hooks directory, read without the variables the server added.
theirs=$(GIT_CONFIG_COUNT="\${AHRENA_PUSH_GATE_CONFIG_COUNT:-0}" git config --path core.hooksPath)
[ -n "$theirs" ] || theirs="$(git rev-parse --git-common-dir)/hooks"
hook="$theirs/$name"
if [ ! -x "$hook" ] || [ "$(cd "$theirs" && pwd -P)" = "$own" ]; then hook=; fi

refuse() {
  printf 'Ahrena Code refused this push: %s\\n' "$1" >&2
  printf 'Check: \`%s\`. Run \`%s\`, fix what it reports, commit, and push again.\\n' \\
    "$AHRENA_PUSH_GATE_CHECK" "$AHRENA_PUSH_GATE_CHECK" >&2
  exit 1
}

clean() {
  [ -z "$(git status --porcelain --untracked-files=no)" ]
}

common=$(cd "$(git rev-parse --git-common-dir)" && pwd -P)
if [ "$name" != pre-push ] || [ "$common" != "$AHRENA_PUSH_GATE_REPO" ]; then
  [ -z "$hook" ] || exec "$hook" "$@"
  exit 0
fi

refs=$(cat)
head=$(git rev-parse HEAD)
needs_check=
while read -r local_ref local_sha remote_ref remote_sha; do
  # An all-zero sha deletes the remote ref.
  case $local_sha in *[!0]*) ;; *) continue ;; esac
  [ "$(git rev-parse --verify -q "$local_sha^{commit}")" = "$head" ] ||
    refuse "$local_ref is not the checked-out HEAD, so the check did not run on it."
  needs_check=1
done <<AHRENA_REFS
$refs
AHRENA_REFS

if [ -n "$needs_check" ]; then
  clean || refuse "the tree has uncommitted changes, so the check would not see HEAD."
  stamps="$common/ahrena-push-gate"
  stamp="$stamps/$head-$(printf '%s' "$AHRENA_PUSH_GATE_CHECK" | git hash-object --stdin)"
  if [ ! -e "$stamp" ]; then
    top=$(git rev-parse --show-toplevel)
    (
      check=$AHRENA_PUSH_GATE_CHECK
      count=\${AHRENA_PUSH_GATE_CONFIG_COUNT:-0}
      # git hands hooks variables that would point the check's own git at this repository.
      unset $(git rev-parse --local-env-vars)
      GIT_CONFIG_COUNT=$count
      export GIT_CONFIG_COUNT
      cd "$top" && exec sh -c "$check"
    ) </dev/null >&2 || refuse "the check failed on HEAD."
    [ "$(git rev-parse HEAD)" = "$head" ] && clean ||
      refuse "the check changed the tree, so what passed is not HEAD."
    # A sandbox may keep .git read-only; the next push then runs the check again.
    mkdir -p "$stamps" 2>/dev/null && : 2>/dev/null >"$stamp"
  fi
fi

[ -n "$hook" ] || exit 0
if [ -n "$refs" ]; then printf '%s\\n' "$refs" | "$hook" "$@"; else "$hook" "$@" </dev/null; fi
`;

export const shellQuote = (value: string): string => `'${value.replaceAll("'", `'\\''`)}'`;

/**
 * Codex runs this before each shell call. Only a line that may push starts the server's
 * own runtime, and a guard that cannot answer blocks the call (exit 2). Its own stderr is
 * dropped: a decode error there would repeat the whole command.
 */
export function guardScript(command: ReadonlyArray<string>): string {
  return `#!/bin/sh
input=$(cat)
case $input in *push*|*send-pack*|*--no-v*|*alias*) ;; *) exit 0 ;; esac
printf '%s' "$input" | ELECTRON_RUN_AS_NODE=1 NODE_OPTIONS= ${command.map(shellQuote).join(" ")} __agent-push-guard "$1" 2>/dev/null || {
  echo "Ahrena Code could not check this push command, so it did not run." >&2
  exit 2
}
`;
}

/**
 * Codex runs this before each shell call in every mode; full access asks nothing, so this is
 * what keeps a command off the files no agent writes. A guard that cannot answer blocks the call.
 */
export function protectedGuardScript(command: ReadonlyArray<string>): string {
  return `#!/bin/sh
ELECTRON_RUN_AS_NODE=1 NODE_OPTIONS= ${command.map(shellQuote).join(" ")} __agent-protected-guard 2>/dev/null || {
  echo "Ahrena Code could not check this command for protected files, so it did not run." >&2
  exit 2
}
`;
}
