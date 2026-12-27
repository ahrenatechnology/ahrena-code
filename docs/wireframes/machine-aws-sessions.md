# Wireframe: every machine's AWS sessions (Settings > Connections > AWS)

Issue: #559 (layer: wireframe), sub-issue of #550. Criteria served: #550/AC-1, "each row shows its machine, its state and its expiry", and #550/AC-2, "Entrar de novo runs the sign-in on that environment and the device code and link are shown until it completes". It also fixes the strings #550/AC-3 puts in `apps/web/src/i18n/translations` (see [Copy](#copy)).
Status: **approved** by the design owner on 2026-12-21; see [Approval](#approval).

This wireframe fixes structure, states and flow. Colour, type and motion stay the app's own. The review images were rendered from the real `SettingsSection`, `Table`, `Badge`, `Button`, `Alert`, `Spinner`, `Skeleton` and `AwsSignInPanel` components and the `index.css` tokens, not drawn by hand (see [Design system mapping](#design-system-mapping)). The images are PR evidence and are not committed (AGENTS.md). UI text is pt-BR (what the person reads); identifiers and this prose are English.

Product reference: Ahrena Console, "Conexões > Todas as sessões de nuvem": one table across machines, a machine column, the session's state and expiry, a per-row sign-in that runs on that row's machine, and the device code and link while it waits.

The contract is final and on `main` (#558): `packages/contracts/src/machineAws.ts`, `packages/shared/src/machineAws.ts`, `packages/client-runtime/src/state/machineAws.ts`, `apps/server/src/cloud/MachineAwsRpc.ts`. This wireframe invents no wire type: a row is exactly `MachineAwsRow`, and nothing beyond its fields is drawn. The account and role column reads the optional `accountId` and `roleName` that #565 (PR #566) adds to `MachineAwsProfile`; until they exist on a profile, the cell shows `—` (see [Assumptions](#assumptions-about-the-contract), A7). The device code and the link travel only on the sign-in commands, so a row shows them only while its own sign-in runs. Every name, code and host in the images is an example (`Render scenarios`, `ABCD-EFGH`, `example-portal.awsapps.com`).

## Where it lives

`/settings/connections` (`ConnectionsSettings view="environments"`), the AWS `SettingsSection` (`id="connections-aws"`), which stays in `AwsSettingsSection` and is gated as today by `useAwsCloudAvailable`. The components layer creates the screen's table as a new unit, `MachineAwsSessions` (`apps/web/src/components/settings/MachineAwsSessions.tsx`), that `AwsSettingsSection` renders in place of its one-machine table; the end-to-end skeleton is named for that unit (`MachineAwsSessions.browser.test.tsx`). Nothing else on the page moves, and the sidebar `Conexões` shortcut does not change.

```text
/settings/connections
├─ ...                            (unchanged)
├─ VPN        id="connections-vpn"   (unchanged)
├─ AWS        id="connections-aws"   CHANGED: one table of every machine's sessions
├─ SSM        id="connections-ssm"   (unchanged)
└─ ...                            (unchanged)
```

Review image of the page's AWS section with the Mac valid and the environment expired: [`01-populated.png`].

## What today's design keeps, replaces and removes

Today's `AwsSettingsSection` lists the sessions of one machine (the Mac's) read from the desktop. The new table lists the sessions of the Mac and of every connected environment.

| Today                                                                                  | New design                                                                                                                                                                                                                                                                                                                                  |
| -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CLOUD` column (`AWS` with a cloud icon)                                               | **Replaced** by `MÁQUINA`: `Este Mac` with a laptop icon, an environment's name with a server icon. The section is already AWS, so the column carried nothing.                                                                                                                                                                              |
| Session name with the region under it                                                  | **Kept** as `SESSÃO` (name in monospace). The region is dropped: `MachineAwsRow` has no region.                                                                                                                                                                                                                                             |
| `ACCOUNT AND ROLE` column                                                              | **Kept** as `CONTA E PAPEL`, as Ahrena Console has it, and written `{accountId} · {roleName}` as today. **Changed** in two ways, below the table: the empty cell is `—` (today `-`, the owner's change), and an environment's cell lists its profiles, because only the Mac has an active profile. The data is #565's optional fields (A7). |
| `STATE` pill with `expired at {time}` under it                                         | **Replaced** by `ESTADO` (pill) and a separate `EXPIRA` column that holds the expiry for every state, as the scenario asks for the expiry on each row.                                                                                                                                                                                      |
| Valid row action `Entrar de novo` (outline, refresh icon), expired row action `Entrar` | **Reversed to follow the story**: `Entrar de novo` (primary) on an expired or expiring row, `Entrar` on a valid row (outline) and on a row never signed in (primary).                                                                                                                                                                       |
| `Import from AWS config` header button                                                 | **Replaced** by `Atualizar`: there is no import on an environment (the contract has none); it reads every machine again (the Mac from the desktop, each environment's `sessions` query).                                                                                                                                                    |
| Sign-in panel with the device code, `Copiar código`, `Abrir navegador`, `Cancelar`     | **Kept** (`AwsSignInPanel`), with one line added above it naming the machine, and the verification link shown as text below it (today the link is only behind `Abrir navegador`).                                                                                                                                                           |
| Error `Alert` with `Generate new code`                                                 | **Kept in kind**, without the button: the row's `Entrar de novo` is the retry, so two buttons did the same. The causes are the contract's (`failed`, `timed-out`), not today's three.                                                                                                                                                       |
| Warning `Alert` "SSM tunnels that use this session drop with it" under an expired row  | **Removed from this table**: it spoke of one machine's tunnels, and the SSM section already says it. An expired row is told by its pill and its primary action.                                                                                                                                                                             |
| "Profiles without IAM Identity Center" block                                           | **Kept in kind**, one line per machine that has some, prefixed by the machine name. Not redrawn.                                                                                                                                                                                                                                            |
| Footer note about the CLI cache                                                        | **Kept**, reworded to say the login runs on the session's machine.                                                                                                                                                                                                                                                                          |

## Structure

The section is a `Table` whose rows are `MachineAwsRow`s, the Mac's first, then each connected environment's in the order the Environments section lists them, and inside a machine in the order the machine reports. The environment the desktop itself hosts is not a row of its own: its sessions are the Mac's (#558).

```text
AWS                                                              [ Atualizar ]
Sessões do IAM Identity Center encontradas na configuração da AWS deste Mac e de
cada ambiente conectado. Elas usam a AWS CLI, então o login é feito na máquina de
cada sessão.
┌───────────────────┬────────┬──────────────────────┬────────────┬─────────────────┬──────────────────┐
│ MÁQUINA           │ SESSÃO │ CONTA E PAPEL        │ ESTADO     │ EXPIRA          │                  │
├───────────────────┼────────┼──────────────────────┼────────────┼─────────────────┼──────────────────┤
│ [laptop] Este Mac │ acme   │ —                    │ (Válida)   │ expira às 22:02 │ [Entrar]         │
│ [server] Render   │ acme   │ 123456789012 · Admin │ (Expirada) │ expirou às 09:15│ [Entrar de novo] │
│   scenarios       │        │                      │            │                 │                  │
│   inline under the row, only while a sign-in runs or has failed:                                    │
│   O login está sendo feito em Render scenarios, não neste Mac.                                      │
│   Abra o navegador, entre e confirme ... O código vale por mais 9:41.                               │
│   ABCD-EFGH                                                                                         │
│   [Copiar código] [Abrir navegador] [Cancelar]                                                      │
│   https://example-portal.awsapps.com/start/#/device?user_code=ABCD-EFGH                             │
├─────────────────────────────────────────────────────────────────────────────────────────────────────┤
│ (i) O login roda a AWS CLI na máquina da sessão, e a sessão fica no cache...                        │
└─────────────────────────────────────────────────────────────────────────────────────────────────────┘
```

Row cells, from `MachineAwsRow` and, for `CONTA E PAPEL`, from the profiles of the row's session:

- `MÁQUINA`: `machine.kind === "local"` is `Este Mac` (the screen words it; `label` is null); `"environment"` is `machine.label`.
- `SESSÃO`: `name`.
- `CONTA E PAPEL`: `{accountId} · {roleName}`, as `AwsSettingsSection` writes it today. Today it shows only the session's active profile (`DesktopAwsSessionEntry.activeProfile`), and `-` when there is none. For the Mac's row the cell is exactly that, with `—` instead of `-`. An environment's row has no active profile: `MachineAwsSession` carries a `profiles` list and no marker of the active one, so its cell shows one line per profile that carries both fields, in the order the machine reports them. That is the one difference from today, and it is shown only because the contract has nothing narrower to pick. `—` when there is no profile, or none carries both fields. The fields are #565's optional `accountId` and `roleName` on `MachineAwsProfile` (the Mac's come from `DesktopAwsProfile`); an environment that does not send them (the caller lacks `settings:write`, or #565 is not deployed) shows `—`. Never a placeholder id.
- `ESTADO`: the pill from `state`, except that `signingIn` shows `Aguardando você`. This Mac's rows take the word from the one rule of the [SSM section](connections-vpn-aws-ssm.md) (#810), which adds what the row's `state` cannot say: `Expirando` (15 minutes or less left), `Falha na verificação` (the CLI could not be asked), `AWS CLI indisponível`, and `Expirada` when the time has passed or a tunnel's failed run says the login expired.
- `EXPIRA`: the same rule's time phrase: `expira às 22:02`, `expirou às 09:15`, or `última expiração conhecida 08:09`; `-` when no time is known. A passed time never follows `expira às`, on any machine's row.
- Action: `Entrar` or `Entrar de novo`, enabled by `signInAvailable`; hidden while `signingIn`.
- Inline panel: shown under the row while `signingIn`, from `deviceCode` (see states 2 and 3).

## States

Every state is a rendering of the real components with the data the scenario reaches. Numbers are stable for the owner's comments.

1. **Populated** [`01-populated.png`]. Scenario #550/AC-1: the Mac reports `acme` valid until a future time, the environment `Render scenarios` reports `acme` expired. Two rows: `Este Mac`, `acme`, `—` (the example Mac has no active profile), `Válida` (outline), `expira às 22:02`, `Entrar` (outline); `Render scenarios`, `acme`, `123456789012 · AdministratorAccess` (an example account), `Expirada` (red), `expirou às 09:15`, `Entrar de novo` (primary).
2. **Signing in, code shown** [`02-signing-in-code.png`]. After `Entrar de novo` on the environment's row (scenario #550/AC-2). The row's pill is `Aguardando você`, its action is gone, and an inline row opens below it: the line `O login está sendo feito em Render scenarios, não neste Mac.`, the spinner and instruction with the code's countdown (from `deviceCode.expiresAt`), the code in `font-mono tabular-nums`, `Copiar código`, `Abrir navegador`, `Cancelar`, and the verification link as text under the buttons. `Abrir navegador` opens the link on the Mac, where the person is, while the sign-in itself runs on the environment. The panel stays until the sign-in ends. For the Mac's own row the machine line is not drawn.
3. **Signing in, waiting for the code** [`03-signing-in-waiting-for-code.png`]. The row is signing in but no code is on screen yet: the start answer has not arrived, or the client withheld the code because its portal was not the one the session's earlier answer named (`judgeLogin`). The panel reads `Aguardando o código de Render scenarios.` with the spinner and `Cancelar`. No link and no code are shown, ever, for a code the client did not accept.
4. **Signed in** [`04-signed-in.png`]. When the sign-in ends `succeeded` the `sessions` answer is read again and the row shows `Válida` with the new expiry (`expira às 21:44`) and `Entrar` (outline). The panel, the code and the link are gone.
5. **Loading** [`05-loading.png`]. Each machine loads on its own. The Mac's row is shown as soon as the desktop answers; an environment still being read has one placeholder row: its name, a spinner with `Lendo as sessões de Render scenarios`, and a `Skeleton` where the action goes. One slow machine never blocks the others.
6. **Error, a machine cannot be read** [`06-error-machine-unreadable.png`]. An environment's `sessions` query failed (the environment is unreachable). One band row for it: its name, a muted icon and `Não foi possível ler as sessões de Render scenarios. As sessões de lá ficam de fora até ela responder.`, with `Tentar de novo` (outline) that asks only that environment again. The other machines' rows stay.
7. **Sign-in failed** [`07-sign-in-failed.png`]. The command ended `failed`, or `signInStart` was refused (`MachineAwsSignInError`, any reason). The row stays `Expirada` with `Entrar de novo`, and an error `Alert` opens below it: `O login não foi concluído` / `A AWS não conseguiu concluir o pedido. Tente entrar de novo.` A refusal reads the same title with `Não foi possível começar o login em Render scenarios` and `A AWS CLI dessa máquina recusou o pedido. Confira a instalação dela e tente de novo.` (no reason code is shown: a refusal carries only a code, never the CLI's text).
8. **Sign-in timed out** [`08-sign-in-timed-out.png`]. The command ended `timed-out`: the code expired before the page was confirmed. Same row and alert as state 7 with `O código expirou` / `A página da AWS não foi confirmada a tempo. Entre de novo para gerar outro código.` A `canceled` sign-in (the person pressed `Cancelar`) shows no alert and returns the row to its earlier state.
9. **A machine with no sessions to list** [`09-machine-without-sessions.png`]. The environment answered, but has nothing to sign in: the AWS CLI is missing or older than v2 (`cli.found` false, or the connector state `missing-cli` or `unsupported-cli`), or its config has no IAM Identity Center session (`not-configured`). One band row, no action: `A AWS CLI v2 não está instalada em Render scenarios.`, or `Render scenarios não tem sessões do IAM Identity Center na configuração da AWS.` The Mac's equivalent comes from the desktop state's problem.
10. **Expiring, and a session that cannot sign in** [`10-expiring-and-unavailable.png`]. `expiring` (on this Mac too, since #810) shows `Expirando` (warning) with the expiry and `Entrar de novo` (primary). A session the machine cannot sign in (`signInAvailable` false: a legacy profile, or a CLI without device code) shows its state as is, a disabled button, and a tooltip `Esta sessão não pode entrar por aqui. Entre pelo terminal de Render scenarios.`
11. **Empty** [`00-empty.png`]. No machine reports any session: the table is replaced by `Nenhuma sessão do IAM Identity Center neste Mac nem em um ambiente conectado.` and `Atualizar` stays. (Numbered 0 because it is the section with no table at all.)

Without the desktop (a plain browser) there is no `Este Mac` row; the table lists the environments' rows only.

## Flow

```text
open /settings/connections
 ├─ Mac: desktop bridge answers  ──────────────► Mac rows (state 1)
 └─ each environment: sessions query ──┬─ loading ► state 5
                                       ├─ answered ► rows (1, 10) or band (9)
                                       └─ failed ──► state 6 ──[Tentar de novo]──► loading

row Expirada / Expirando / Sem sessão / Válida
 └─[Entrar de novo | Entrar]─► signInStart on THAT row's machine (never on the Mac for an environment row)
      ├─ refused ─────────────────────────────► state 7 (row unchanged)
      └─ started | already-running ─► state 3 (no code yet)
            └─ answer carries a trusted code ─► state 2 (code + link + countdown)
                 ├─[Abrir navegador]─► link opens on the Mac, row stays in state 2
                 ├─[Cancelar]────────► signInCancel ──► row returns to its earlier state
                 └─ signInWait ends:
                      succeeded ─► sessions read again ─► state 4 (new expiry)
                      failed ────► state 7
                      timed-out ─► state 8
```

A second `Entrar` on a row that is already signing in is not possible (the action is hidden); a row that was signing in when the page opened (`already-running`, or `signingIn` from the machine) is drawn in state 3 or 2 at once.

## Copy

pt-BR is what the person reads; the English source is the `gt` key in `apps/web/src/i18n/translations`. Every string below is new unless marked existing, and each needs its pt-BR entry for `vp run i18n:check` (#550/AC-3).

| Where                             | English source (`gt`)                                                                                                                                                              | pt-BR                                                                                                                                                                             |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Section title                     | `AWS` (existing)                                                                                                                                                                   | `AWS`                                                                                                                                                                             |
| Section description               | `IAM Identity Center sessions found in the AWS config of this Mac and of every connected environment. They use the AWS CLI, so the sign-in runs on each session's machine.`        | `Sessões do IAM Identity Center encontradas na configuração da AWS deste Mac e de cada ambiente conectado. Elas usam a AWS CLI, então o login é feito na máquina de cada sessão.` |
| Header button                     | `Refresh`                                                                                                                                                                          | `Atualizar`                                                                                                                                                                       |
| Columns                           | `MACHINE` / `SESSION` (existing) / `ACCOUNT AND ROLE` (existing) / `STATE` (existing) / `EXPIRES`                                                                                  | `MÁQUINA` / `SESSÃO` / `CONTA E PAPEL` / `ESTADO` / `EXPIRA`                                                                                                                      |
| Account and role, one profile     | `{accountId} · {roleName}` (not a catalog string: two identifiers joined by the screen)                                                                                            | `{accountId} · {roleName}`                                                                                                                                                        |
| Account and role, none            | `—`                                                                                                                                                                                | `—`                                                                                                                                                                               |
| The local machine                 | `This Mac`                                                                                                                                                                         | `Este Mac`                                                                                                                                                                        |
| Pills                             | `Valid` (existing) / `Expiring` / `Expired` (existing, feminine) / `No session` (existing) / `Not checked` / `Check failed` / `AWS CLI unavailable` / `Waiting for you` (existing) | `Válida` / `Expirando` / `Expirada` / `Sem sessão` / `Não verificada` / `Falha na verificação` / `AWS CLI indisponível` / `Aguardando você`                                       |
| Expiry                            | `expires at {time}` / `expired at {time}` (existing) / `last known expiry {time}` / `-`                                                                                            | `expira às {time}` / `expirou às {time}` / `última expiração conhecida {time}` / `-`                                                                                              |
| Row actions                       | `Sign in` (existing) / `Sign in again` (existing) / `Cancel` (existing)                                                                                                            | `Entrar` / `Entrar de novo` / `Cancelar`                                                                                                                                          |
| Disabled sign-in tooltip          | `This session cannot sign in from here. Sign in from the terminal of {machine}.`                                                                                                   | `Esta sessão não pode entrar por aqui. Entre pelo terminal de {machine}.`                                                                                                         |
| Machine line, states 2 and 3      | `The sign-in is running on {machine}, not on this Mac.`                                                                                                                            | `O login está sendo feito em {machine}, não neste Mac.`                                                                                                                           |
| Waiting for the code              | `Waiting for the code from {machine}.`                                                                                                                                             | `Aguardando o código de {machine}.`                                                                                                                                               |
| Code panel                        | `Open the browser, sign in and check that the code on the page is this one. The code is valid for {time} more.` (existing); `Copy code`, `Open browser` (existing)                 | `Abra o navegador, entre e confirme que o código da página é este. O código vale por mais {time}.`; `Copiar código`; `Abrir navegador`                                            |
| Loading a machine                 | `Reading the sessions of {machine}`                                                                                                                                                | `Lendo as sessões de {machine}`                                                                                                                                                   |
| Machine cannot be read            | `Could not read the sessions of {machine}. Its sessions stay out until it answers.` / `Try again`                                                                                  | `Não foi possível ler as sessões de {machine}. As sessões de lá ficam de fora até ela responder.` / `Tentar de novo`                                                              |
| CLI missing on a machine          | `The AWS CLI v2 is not installed on {machine}.`                                                                                                                                    | `A AWS CLI v2 não está instalada em {machine}.`                                                                                                                                   |
| No sessions in a machine's config | `{machine} has no IAM Identity Center session in its AWS config.`                                                                                                                  | `{machine} não tem sessões do IAM Identity Center na configuração da AWS.`                                                                                                        |
| Sign-in failed                    | `The sign-in did not finish` (existing) / `AWS could not complete the request. Try signing in again.`                                                                              | `O login não foi concluído` / `A AWS não conseguiu concluir o pedido. Tente entrar de novo.`                                                                                      |
| Sign-in refused                   | `Could not start the sign-in on {machine}` / `The AWS CLI on that machine refused the request. Check its installation and try again.`                                              | `Não foi possível começar o login em {machine}` / `A AWS CLI dessa máquina recusou o pedido. Confira a instalação dela e tente de novo.`                                          |
| Sign-in timed out                 | `The code expired` (existing) / `The AWS page was not confirmed in time. Sign in again to generate another code.`                                                                  | `O código expirou` / `A página da AWS não foi confirmada a tempo. Entre de novo para gerar outro código.`                                                                         |
| Empty                             | `No IAM Identity Center session on this Mac or on a connected environment.`                                                                                                        | `Nenhuma sessão do IAM Identity Center neste Mac nem em um ambiente conectado.`                                                                                                   |
| Footer note                       | `The sign-in runs the AWS CLI on the session's machine, and the session stays in the CLI's own cache.`                                                                             | `O login roda a AWS CLI na máquina da sessão, e a sessão fica no cache da própria CLI.`                                                                                           |

The images spell the strings out in pt-BR directly; the catalog keys above are what the components layer adds.

## Design decisions

Small calls made by the wireframe layer, open to the owner's veto, none a blocker.

1. **One table, Mac first, no grouping.** The scenario asks for "one row per machine and session". A group header per machine would repeat the name on every session; the machine column does it in one cell.
2. **`Entrar` / `Entrar de novo` follow the story, not today's component.** The story names `Entrar de novo` for an expired session; today's code uses it for a valid one. A valid row offers `Entrar` as an outline button (renew), an expired or expiring row offers `Entrar de novo` as the primary one.
3. **The account and role column stays.** The screen must match Ahrena Console, which has it (owner's change, 2026-12-21). It reads #565's optional `accountId` and `roleName` and shows `—` when absent, so it invents no field.
4. **The link is shown as text, in full.** The person may need it on another device, and the story says "device code and link". It is only the link of an accepted code (`judgeLogin`).
5. **`Abrir navegador` opens the link on the Mac.** The sign-in runs on the environment, but the person's browser is here; that is why the row says where the login runs.
6. **No alert for an expired row, no retry button in the failure alert.** The pill and the primary action already say it; the row's action is the retry.
7. **A machine's failure is a band row, not a page error.** One unreachable environment must not hide the Mac's sessions (the Console does the same).
8. **`Atualizar` replaces the import button.** An environment has nothing to import; the button re-reads all machines.
9. **A canceled sign-in is silent.** The person asked for it.
10. **No sign-out.** The session is the CLI's and the terminal shares it; unchanged from today.

11. **One word and time with the SSM card (#810).** `até {time}` became `expira às {time}`, the card's words. `Não verificada` stays for an environment that reports `unknown`; this Mac says `Falha na verificação`, which it can know.

## Assumptions about the contract

Each is for the contract owner to confirm; the wireframe follows the answer. None invents a wire field.

- **A1, the row.** `MachineAwsRow` is the whole row, except the account and role cell (A7). Rows for the Mac come from `DesktopAwsState` (`macRows`), rows for an environment from its `sessions` answer (`environmentRows`), both in `aggregateMachineAwsSessions`.
- **A2, the bands (states 6 and 9).** They are not rows of `aggregateMachineAwsSessions`, which returns none for an environment whose connector is missing or empty. The screen reads each environment's connector state (`MachineAwsEnvironmentInput.connector`, `cli.found`, connector `state`) and the query's own failure to draw them. This needs no new type; the state layer may expose that status beside the rows.
- **A3, the code.** `deviceCode` comes only from the start command's answer, is dropped by `judgeLogin` unless its portal matches the session's, and the `wait` answer carries none. State 3 is how a withheld code looks.
- **A4, how a sign-in ends.** `signInWait` ends with a `login.state` of `succeeded`, `failed`, `timed-out` or `canceled`; there is no network cause (today's third cause goes). A refusal is `MachineAwsSignInError` with a reason code.
- **A5, expiry.** `expiresAt` is the machine's own time; the screen shows it in the person's time format, as `formatShortTimestamp` does.
- **A7, account and role.** #565 (PR #566, approved, not yet on `main`) adds optional `accountId` and `roleName` to `MachineAwsProfile` in `packages/contracts/src/machineAws.ts`, filled from `sso_account_id` and `sso_role_name` and sent only to callers holding `settings:write` (the app's own clients). `MachineAwsRow` does not carry profiles, so the state layer exposes the account and role beside each row (for an environment, its session's `profiles`; for the Mac, `DesktopAwsSessionEntry.activeProfile`, as today). The column shows `—` when they are absent. This wireframe changes no contract or server code.
- **A6, the Mac's sign-in.** It runs through the desktop's existing `controlAws`, not the new commands; the same panel shows its code.

## Design system mapping

The review images were rendered from these real components; the implementation uses only what exists in `apps/web/src/components/ui` and the Settings patterns.

| Wireframe element                          | Existing component or pattern                                                                                                                                                            |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Section, title, description, header action | `SettingsSection` (`settingsLayout.tsx`), `id="connections-aws"`                                                                                                                         |
| Table                                      | `ui/table.tsx` (`Table`, `TableHeader`, `TableRow`, `TableHead`, `TableCell`), as `AwsSettingsSection`                                                                                   |
| Machine cell                               | `lucide-react` `LaptopIcon` / `ServerIcon` with the name                                                                                                                                 |
| State pill                                 | `ui/badge.tsx` `size="sm"`: `outline` (`Válida`, `Sem sessão`, `Não verificada`), `warning` (`Expirando`), `error` (`Expirada`), `info` (`Aguardando você`)                              |
| Actions                                    | `ui/button.tsx` `size="sm"`: `default` (`Entrar de novo`, `Entrar` when never signed in), `outline` (`Entrar` on a valid row, `Atualizar`, `Tentar de novo`), `ghost-muted` (`Cancelar`) |
| Sign-in panel                              | `AwsSignInPanel` (spinner, instruction, code in `font-mono tabular-nums`, `Copiar código`, `Abrir navegador`, `Cancelar`); the machine line and the link line are text beside it         |
| Loading                                    | `ui/spinner.tsx` and `ui/skeleton.tsx` inside a band row                                                                                                                                 |
| Failure alerts                             | `ui/alert.tsx` variant `error` (`AlertTitle`, `AlertDescription`)                                                                                                                        |
| Disabled-with-a-reason tooltip             | `ui/tooltip.tsx`                                                                                                                                                                         |
| Copy toast                                 | `ui/toast.tsx`, as the code copy does today                                                                                                                                              |

## Approval

**Approved** by the design owner on 2026-12-21, recorded from the `approval` input of this run.

- Approver: the design owner
- Date: 2026-12-21
- Approved as drawn: per-row `Entrar` / `Entrar de novo` (also the retry on an expired session); `Atualizar` instead of the import button; the full verification link under the device code; a full-width band row for a machine with an error or no sessions, with the Mac's rows kept.
- Changes asked: keep the account and role column (`CONTA E PAPEL`), because the screen must match Ahrena Console; `—` where a row has none; data from #565's optional `accountId` and `roleName`. Applied above, with no new approval round.

The #810 changes to the state and expiry cells were approved by the person through the caller's brief on 2026-12-26, with the design calls delegated; see the [SSM wireframe's approval](connections-vpn-aws-ssm.md#approval).

### What the end-to-end skeleton asserts

Written red after approval, in a browser test (`apps/web/src/components/settings/MachineAwsSessions.browser.test.tsx`): `docs/internals/15_testing.md` keeps scenarios (`scripts/scenarios`) to the web app and cannot supply `window.desktopBridge`, which the Mac's sessions arrive through, so the project's `e2e` lane for this screen is a browser test that renders the whole app at `/settings/connections` with the socket as the only fake layer.

- #550/AC-1: all five column headers (`MÁQUINA`, `SESSÃO`, `CONTA E PAPEL`, `ESTADO`, `EXPIRA`) show, which alone does not prove the feature (`CONTA E PAPEL` is on today's page), so the row-level assertions carry it: the Mac's `acme` is `Válida` with its expiry and `Entrar`, and `Render scenarios`' `acme` is `Expirada` with its expiry and `Entrar de novo`; the environment's profile carries an account and role (#565's optional fields), so its `CONTA E PAPEL` cell shows them, and the Mac's cell, which has no active profile, shows `—`.
- #550/AC-2: `Entrar de novo` on the environment's row calls `machineAwsSignInStart` once with `{ session: "acme" }` and not the Mac's sign-in; the machine line, the code `ABCD-EFGH` and the link are shown, `Abrir navegador` opens the link on the Mac, and when the sign-in completes the row shows `Válida` with the new expiry and the code is gone.
- State 6: one unreadable environment leaves the Mac's row in place and shows `Tentar de novo`.
