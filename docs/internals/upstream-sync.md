# Upstream synchronization and attribution

Ahrena Code is an independent, unofficial fork of T3 Code. The original project
was developed by T3 Tools, Inc. and its contributors. This fork is not affiliated
with, endorsed by, or maintained by T3 Tools, Inc.

## Ownership boundaries

Keep `LICENSE`, `TRADEMARK.md`, original copyright notices, author metadata and
upstream Git ancestry intact. Preserve `LICENSE-APACHE-2.0` and `NOTICE` in
Ahrena releases and retain source-specific licensing; never relicense inherited
or third-party material through an upstream merge. Attribute inherited capabilities to T3 Code. Describe
Ahrena changes as adaptations of this fork rather than claiming authorship of the
underlying platform. Public product names, artwork, distribution identifiers and
new package publishing targets use Ahrena. Do not publish to upstream-owned npm
scopes, domains, stores or service infrastructure.

Internal `@t3tools` workspace packages, T3 native modules, lint rule names and
inherited helpers deliberately retain upstream names. They are implementation
identifiers, not evidence that this is an official T3 distribution. Keeping them
reduces mechanical conflicts when synchronizing upstream improvements.

## Integration procedure

1. Record the current fork HEAD, upstream target SHA and clean working-tree state.
   Use an isolated clone for the integration. Fetch only when remote access is
   authorized; do not rewrite existing history or force-push.
2. Read upstream changes to `LICENSE` and `TRADEMARK.md` before integrating.
   Preserve notices and identify any new third-party licensing requirements.
3. Merge the selected upstream commit into a local integration branch. Resolve
   behavioral changes before the small public-branding boundary. Do not run a
   global replacement of T3 strings.
4. Keep inherited namespaces and storage formats unless behavior requires a
   migration. Current default storage and project configuration remain `.t3` and
   `t3.json`; `ahrena.json` is an explicit override when present. Accept both
   supported wire dialects. Never move a user's live data as part of a rename.
5. Keep canonical Ahrena MCP tool names at public boundaries. Legacy input aliases
   apply only to known internal tools; never rewrite external MCP names by regex.
   Verify actual `tools/list` and canonical/legacy `tools/call` handler dispatch
   with fixtures, without a paid provider.
6. Preserve Ahrena-over-legacy environment-variable precedence, inherited launcher
   compatibility and the stable desktop bundle ID `technology.ahrena.code`.
   New npm installs expose the `ahrena` command; existing `t3` installations may
   still be discovered as compatibility inputs. Do not overwrite unrelated CLIs.
7. Regenerate catalogs in web, mobile and desktop, translate new strings, then
   format. Check all four client surfaces and upstream-service disclosures.
8. Run `pnpm install --frozen-lockfile` and
   `vp run check:changed <pre-integration-sha> --concurrency 1`. Include MCP,
   configuration, environment, remote-launcher and persisted-message fixtures.
   Report failures and untested platforms explicitly; a rename-only diff does
   not establish a working build.
9. Review attribution, source provenance, public artifact ownership and the exact
   test evidence before requesting publication. PRs, signing, release, installation
   and updates to live remote hosts are separate actions requiring authorization.

## Deliberate T3 references

| Category                         | Examples                                                    | Review rule                                                  |
| -------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------ |
| Attribution and provenance       | README, About, LICENSE, TRADEMARK, upstream history         | Preserve factual credit and authorship.                      |
| Upstream internal identifiers    | `@t3tools/*`, native T3 modules, lint rules                 | Retain to reduce synchronization conflicts.                  |
| Compatibility inputs and formats | `.t3`, `t3.json`, old RPC/clipboard markers                 | Preserve behavior and readers; test both supported dialects. |
| External ownership               | T3 services, upstream URLs, vendor patch names and tarballs | Keep the real destination/name and explain ownership.        |
| Public fork identity             | Ahrena app name, artwork, CLI, published MCP tools          | Use Ahrena without suggesting endorsement.                   |

Vendor content in `.repos` is read-only. Third-party tarballs, patched dependencies
and upstream-hosted services are outside the fork's naming control. Do not rewrite
substring matches in external data or opaque binary payloads.

## Separate integration dependencies

The Auto hotfix is a separate coordinator-owned change: `5cb9d622fa`, derived
from `c144f00dc5` on base `0b021d64d8`. It is not included by this branding review.
Before the first release, integrate and test it separately, adapting any newly
introduced tool instructions to the canonical Ahrena MCP names. Do not infer
that passing branding checks proves Auto works in an installed application.
