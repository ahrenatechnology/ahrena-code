# Wireframe: Connections screen for VPN, AWS and SSM (Settings > Connections, and the macOS tray menu)

Issue: #445 (layer: wireframe), sub-issue of #439. Criterion served: #445/AC-1, "a wireframe covering every state is approved by the product owner before code". It also fixes the strings #445/AC-3 puts in the i18n catalogs (see [Copy](#copy)).
Status: **awaiting approval** by the design owner (Fernando). No approval is recorded in this file yet.

This wireframe fixes structure, states and flow. Colour, type and motion stay the app's own. The review images were rendered from the real `SettingsSection`, `SettingsRow`, `Button`, `Badge`, `Select`, `Input`, `Alert`, `Dialog`, `AlertDialog`, `Spinner` and `WorkspacePageContainer` components and the `index.css` tokens, not drawn by hand (see [Design system mapping](#design-system-mapping)). The images are PR evidence and are not committed (AGENTS.md). UI text is pt-BR (what the person reads); identifiers and this prose are English.

The desktop contracts (#442 AWS, #443 VPN, #444 SSM) are being built in parallel and are not final. This wireframe invents no wire type. Where a state depends on data a contract has not fixed, it is drawn with an example and listed in [Assumptions about the contracts](#assumptions-about-the-contracts) or in [Design questions](#design-questions-for-the-owner). Every name, IP, account id, code and port in the images is an example.

## Where it lives

`/settings/connections` (`apps/web/src/routes/_chat.settings.connections.tsx`, `ConnectionsSettings view="environments"`), the page the sidebar footer `Conexões` shortcut already opens (`SidebarChrome.tsx`, shown when `useLocalVpnAvailable() || useAwsCloudAvailable()`, commit 4b0645b5c). The shortcut itself does not change.

The page today holds `This app`, `Environments`, the linked environments, then `LocalVpnSettings` (Tunnelblick) and `AwsCloudSettings` (AWS CLI), then load balancing and pull request routing. This wireframe **replaces `LocalVpnSettings` and `AwsCloudSettings` in place** and adds the `SSM` section right after `AWS`. Nothing else on the page moves.

```text
/settings/connections
├─ This app                       (unchanged)
├─ Environments                   (unchanged)
├─ Linked environments            (unchanged)
├─ VPN        id="connections-vpn"   NEW content, replaces LocalVpnSettings     gated by useLocalVpnAvailable
├─ AWS        id="connections-aws"   NEW content, replaces AwsCloudSettings     gated by useAwsCloudAvailable
├─ SSM        id="connections-ssm"   NEW                                        gated by useAwsCloudAvailable
├─ Load balancing                 (unchanged)
└─ Pull request routing           (unchanged)
```

Flags: the VPN section shows when the VPN Labs flag is on, AWS and SSM when the cloud connections flag is on. With only one flag on, only its sections render, and the shortcut still shows (as today). The three sections have stable ids so the sidebar shortcut can land on one (Question 1).

Review image of the three sections together, VPN connected, AWS signed in, two SSM tunnels open: [`00-page-overview.png`].

## What today's design keeps, replaces and removes

### VPN (`LocalVpnSettings`, Tunnelblick)

| Today                                                                                                   | New design                                                                                                            |
| ------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Per-environment link rows (`Select` of profile per environment, `localVpnEnvironmentBindings`)          | **Kept**, same rows and strings (State 4). Profiles now come from the imported list, not from Tunnelblick             |
| `Connect` / `Disconnect` buttons, `Cancel` while connecting, one operation at a time                    | **Kept**, same buttons; a state badge is added beside the profile name                                                |
| Footnote "Disconnecting a VPN affects every environment using it. Links do not isolate traffic..."      | **Kept**, reworded without Tunnelblick (Copy)                                                                         |
| `problem` rows (busy, command failed, not confirmed...)                                                 | **Replaced** by an `Alert` inside the profile row with the cause and what the person can do (States 9, 10)            |
| Tunnelblick row: not installed, not running, `Check`, `Open Tunnelblick`, Automation permission wording | **Removed**. There is no external client; the macOS state that can block the person is the helper approval (State 12) |
| Profile discovery from Tunnelblick                                                                      | **Replaced** by `.ovpn` import and remove (States 1 to 4, 11)                                                         |
| Section title `VPNs`                                                                                    | **Renamed** `VPN`, as the issue and the scenario name it                                                              |
| `unsupported` row "VPN integration is available on macOS with Tunnelblick."                             | **Kept in kind**, reworded: "A VPN embutida está disponível no macOS. Windows e Linux chegam depois." (State 13)      |
| Tray `Check VPN status` (polled) and `Manage VPNs…`                                                     | **Removed**. State is pushed; `Abrir Conexões…` replaces `Manage VPNs…` (Tray)                                        |

### AWS (`AwsCloudSettings`, AWS CLI)

| Today                                                                                      | New design                                                                                                        |
| ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| `Cancel` of a pending sign-in, and "cancelling is not logout" wording                      | **Kept** (State 15, `Cancelar`)                                                                                   |
| Account id shown beside the session                                                        | **Kept**, now with the account name and the role                                                                  |
| One action at a time, `AWS connection` problem row                                         | **Kept in kind**; errors are an `Alert` in the row (State 21)                                                     |
| Browser sign-in with MFA done in the browser, no password collected by the app             | **Kept** (device code flow, State 15)                                                                             |
| Profile list read from the AWS CLI, per-profile `Check session` and `Sign in`              | **Replaced** by one start URL and region typed in the app, one sign-in, account and role picked (States 14 to 17) |
| `Check profiles` button, "Session not checked" states                                      | **Replaced**: the session is read when the section opens; the row shows `Sessão ativa` or `Sessão expirada`       |
| "AWS CLI v2 is required", "Configure this profile with IAM Identity Center", profile names | **Removed**. No CLI, no profiles                                                                                  |
| Cancelling never signs out                                                                 | **Extended**: an explicit `Sair` that revokes the session (States 19 and 20)                                      |

### SSM

There is no SSM UI on main at 9d0908e: #196's discovery rows and pairing hand-off are not merged. This section is where #444 lands them: it keeps #196's bounded read-only node discovery, explicit remote port, verification of the Code descriptor and the existing pairing dialog, and drops its "one tunnel at a time" rule (Question 3).

## Structure

One `SettingsSection` per concern, each a group of `SettingsRow`s, the same grammar as the rest of Settings. A state badge sits beside the row title; the detail line is the row description; actions are the row control; a failure is an `Alert` inside the row.

```text
VPN                                                                  [ Importar perfil ]
Conecte este computador à rede de um ambiente. O Ahrena Code traz o motor do OpenVPN ...
┌──────────────────────────────────────────────────────────────────────────────────────┐
│ empresa-prod  [Conectado]                                          [ Desconectar ]   │
│ IP 10.8.0.14 · conectado desde as 14:02 (há 12 min)                                  │
├──────────────────────────────────────────────────────────────────────────────────────┤
│ Workstation (SSH)                                                  [ empresa-prod v ]│
│ VPN neste computador                                                                 │
└──────────────────────────────────────────────────────────────────────────────────────┘

AWS
Entre pelo IAM Identity Center da sua organização. Não é preciso ter o AWS CLI instalado.
┌──────────────────────────────────────────────────────────────────────────────────────┐
│ acme-producao  [Sessão ativa]                [ Trocar conta ou papel ]  [ Sair ]     │
│ 111122223333 · AdministratorAccess                                                   │
├──────────────────────────────────────────────────────────────────────────────────────┤
│ A sessão expira                                         às 22:02 (em 7 h 58 min)     │
│ https://acme.awsapps.com/start · sa-east-1                                           │
└──────────────────────────────────────────────────────────────────────────────────────┘

SSM                                                       [ sa-east-1 · São Paulo v ] [↻]
Túneis para ambientes Ahrena Code em nós da AWS, abertos pelo AWS Systems Manager.
┌──────────────────────────────────────────────────────────────────────────────────────┐
│ api-staging  [Aberto]                                              [ Fechar túnel ]  │
│ Porta local 54321 · porta 3773 do nó · pareado como api-staging                     │
├──────────────────────────────────────────────────────────────────────────────────────┤
│ bastion                                              Porta [ 3773 ]  [ Abrir túnel ] │
│ i-0c3d4e5f6a7b8c9d0 · Linux · Online                                                 │
└──────────────────────────────────────────────────────────────────────────────────────┘
```

Rules for every state:

- Every state has its row, badge and detail line in the section; nothing opens a new page. A dialog is used only where the app must ask for secret input (VPN credentials) or confirm something destructive (remove a profile, sign out with tunnels open).
- State changes are pushed from the desktop (as `onVpnState` and `onAwsState` are today), so a connect started from the tray shows up here without a refresh. The tray and the screen show the same state.
- A badge never carries the only copy of a fact: the detail line says it too.
- Secrets are never shown or stored by the screen: the password and the code live in the dialog's memory until sent. The device code and the node ids are not secrets.
- Buttons use `variant="outline" size="sm"`, as today; `Sair` and the confirm buttons use the destructive variants; secondary dismissals (`Cancelar` beside a primary) use `ghost-muted`.

## States

Review images are named in brackets. Numbering is stable; the copy for each is in the [Copy](#copy) table.

### VPN

1. **No profile yet** [`01-vpn-no-profile.png`]. One row, `Nenhum perfil importado`, explains what to import and that credentials are never written to disk; control `Importar perfil .ovpn`. No header button (the row is the action). No helper warning here: import needs no privilege, and a warning with nothing to connect is noise (decision 3).
2. **Importing** [`02-vpn-importing.png`]. Row `Importando perfil` with a spinner and the file name; the import button is disabled. There is no cancel: the file is read locally and the state exists so a slow disk or a large file does not look frozen (decision 4).
3. **Invalid profile** [`03-vpn-invalid-profile.png`]. The failed file is not added to the list. The row names the file and shows an error `Alert` with the reason and what to do; control `Escolher outro arquivo` opens the file picker again. Profiles already imported stay listed under it, untouched. The reason is one of a closed list the UI maps to copy (Copy, "Invalid-profile reasons"); the engine's raw message is never shown, because it can carry paths (Assumption A1).
4. **Profile listed, idle** [`04-vpn-profile-idle.png`]. Row with the profile name, badge `Desconectado`, file name and import date; control `Conectar` and a `⋯` menu with `Remover perfil`. Under the profile rows, one environment-link row per known environment, kept from today (`Select` of profile, `Sem VPN`). The header button `Importar perfil` is back. If another profile is connected, `Conectar` is disabled with the tooltip `Desconecte <nome> primeiro.` (decision 6).
5. **Credentials prompt** [`05-vpn-credentials-prompt.png`]. `Conectar` on a profile that needs credentials opens a `Dialog` (the pattern of `SshPasswordPromptDialog`): `Nome de usuário`, `Senha` and, when the profile asks for it, `Código de verificação`. The text says they go to the VPN engine, stay in memory until disconnect and are never written to disk. `Cancelar` closes with nothing sent; `Conectar` submits. A profile that needs no credentials skips this state and goes straight to connecting. The OTP field is a separate field (Question 4).
6. **Connecting** [`06-vpn-connecting.png`]. Badge `Conectando`, spinner, one-line detail, control `Cancelar` (today's cancel-while-connecting, kept). Other profiles' `Conectar` stay disabled.
7. **Connected** [`07-vpn-connected.png`]. Badge `Conectado`; detail `IP 10.8.0.14 · conectado desde as 14:02 (há 12 min)`; control `Desconectar`. The duration updates once a minute.
8. **Reconnecting** [`08-vpn-reconnecting.png`]. Badge `Reconectando`, spinner, detail with the time the link dropped and the attempt `2 de 5` (the numbers are examples, Assumption A3); control `Desconectar` stops the attempts and returns to idle. It ends in State 7 (quietly, only the badge changes) or State 9.
9. **Error, connection lost** [`09-vpn-error-connection-lost.png`]. Reached from State 8 when the attempts run out. Badge `Erro`, error `Alert` `A conexão caiu e não voltou` with what to check; control `Tentar novamente` (goes to State 6, or State 5 if the profile needs credentials) and the `⋯` menu.
10. **Error, credentials refused** [`10-vpn-error-auth-refused.png`]. Reached from State 6. Same shape; control `Informar credenciais` reopens State 5 with the username kept in the dialog and the password and code empty. Other first-connect causes use the same shape with their own copy: server unreachable, engine did not start (Copy, "Connection errors"). Which causes exist is Assumption A3.
11. **Remove profile, confirm** [`11-vpn-remove-confirm.png`]. `Remover perfil` opens an `AlertDialog`: the profile and its environment links leave this computer, the original `.ovpn` is not deleted. A connected profile cannot be removed (the menu item is disabled with `Desconecte antes de remover.`). This is the way out of State 4 (AGENTS.md, "Reverse states").
12. **Helper not yet approved in System Settings** [`12-vpn-helper-not-approved.png`]. Shown on the profile row once a profile exists and macOS has not approved the privileged helper. A warning `Alert` in the row says what is missing and where it is (`Ajustes do Sistema > Geral > Itens de login e extensões`); actions `Abrir Ajustes do Sistema` (opens System Settings at that pane) and `Verificar de novo`. `Conectar` is disabled, with the tooltip `Aprove antes o ajudante de rede nos Ajustes do Sistema.`; import and remove stay available. The state re-checks when the window regains focus, so the warning disappears by itself after the person approves; `Verificar de novo` is the manual path.
13. **Unsupported platform** (no image; State 1's row without a button). On Windows and Linux until their own issues land: the row says `A VPN embutida está disponível no macOS. Windows e Linux chegam depois.` and offers nothing.

VPN states with no image of their own: `Desconectando` (State 7's row with the badge `Desconectando` and a spinner, for the second it takes the engine to stop) and the toast-free return to State 4 after it.

### AWS

14. **Not configured** [`20-aws-not-configured.png`]. Three rows: `URL de início` (`Input`), `Região` (`Select`, nothing preselected) and a row with `Entrar na AWS`, disabled until both are valid. No default region: the Identity Center region is the organisation's, and a wrong guess fails later with a confusing error (decision 10).
    - **Invalid input** [`21-aws-not-configured-invalid.png`]. The URL row's description turns into the error `Informe um endereço https, como https://minha-org.awsapps.com/start`, the input is `aria-invalid`. Validation runs on blur and on submit, not per keystroke.
15. **Signing in, device code** [`22-aws-signing-in.png`]. Badge `Aguardando você`, spinner, the text `Abra o navegador, entre e confirme que o código da página é este. O código vale por mais 9:42.` (a live countdown, as `SshPasswordPromptDialog` does), the code in the `font-mono tabular-nums` treatment `ConnectDeviceApprovalSettings` uses, `Copiar código`, and the actions `Abrir navegador` and `Cancelar`. The browser is not opened automatically: the person reads the code first, then opens it (decision 8). `Cancelar` stops the pending sign-in and returns to State 14 (or State 20 when a URL and region are saved); it does not sign out an existing session.
16. **Choose account and role** [`23-aws-choose-account-role.png`]. After the browser step, two `Select` rows, `Conta` and `Papel`, listed from AWS, and `Continuar`. While the lists load, each row shows a spinner in its description (`Buscando contas…`). If AWS returns one account with one role, this step is skipped and the session goes straight to State 17 (decision 9). The same two rows come back through `Trocar conta ou papel`, without signing in again.
17. **Signed in** [`24-aws-signed-in.png`]. Row with the account name, badge `Sessão ativa`, account id and role; controls `Trocar conta ou papel` and `Sair`. A second row shows when the session expires (`às 22:02 (em 7 h 58 min)`) and the start URL and region it came from. There is no warning before expiry in phase 1: the row shows the time left, and the section turns to State 18 when it passes (decision 11).
18. **Expired** [`25-aws-expired.png`]. Badge `Sessão expirada`, a warning `Alert` saying what stops working (new SSM tunnels; already open tunnels keep going until they drop, Assumption A5), controls `Entrar de novo` (uses the saved URL and region and goes straight to State 15, no form) and `Sair`.
19. **Sign out, confirm** [`26-aws-sign-out-confirm.png`]. `Sair` opens an `AlertDialog` only when SSM tunnels are open: it says they will be closed and that the servers on the nodes keep running. With no tunnel open, `Sair` signs out at once (decision 12).
20. **Signed out** [`27-aws-signed-out.png`]. After `Sair`, and after a sign-out from the tray: row `Você saiu da AWS`, badge `Sem sessão`, the saved start URL and region as the detail, controls `Entrar na AWS` (one click, goes to State 15) and `Alterar URL e região` (goes to State 14, prefilled; `Cancelar` there returns here). A toast `Você saiu da AWS` confirms. The start URL and region are kept because they are the organisation's, not secrets, and retyping them after every sign-out is friction; signing out is not un-configuring (decision 7). Account and role are not kept: the next sign-in picks them again.
21. **Error** [`28-aws-error-code-expired.png`]. Sign-in failed: code expired, access denied in the browser, no network, or AWS refused the URL. Badge `Erro`, error `Alert` with the cause and what to do; controls `Gerar novo código` (back to State 15) and `Alterar URL e região`. The image shows the expired code; the other causes are in the Copy table.

### SSM

22. **Needs AWS** [`30-ssm-needs-aws.png`]. Without a session, one row: `O SSM precisa de uma sessão da AWS`, with `Ir para AWS` (scrolls to the AWS section, `scrollToSettingsTarget`). When the session expired: [`30b-ssm-needs-aws-expired.png`], `A sessão da AWS expirou`, same action.
23. **Loading nodes** [`31-ssm-loading-nodes.png`]. One row with a spinner while the discovery runs. The section header keeps the region and the refresh button.
24. **Node list** [`32-ssm-node-list.png`]. One row per managed node: name, instance id, platform and ping status in the detail line; a remote-port `Input` (example `3773`, remembered per node) and `Abrir túnel`. The header holds a region `Select` (decision 13) and an icon button `Atualizar nós`. Discovery is read-only, as in #196.
25. **Tunnel opening** [`33-ssm-tunnel-opening.png`]. Badge `Abrindo`, spinner, `Abrindo o túnel e verificando o Ahrena Code no nó…`, control `Cancelar`. This covers #196's two steps: the port-forward, then the check of the Code descriptor.
26. **Tunnel open** [`34-ssm-tunnel-open.png`]. Badge `Aberto`; detail `Porta local 54321 · porta 3773 do nó · pareado como api-staging`; control `Fechar túnel`. The existing pairing dialog opens by itself when the tunnel is ready (#196); if the person dismissed it, the detail says `ainda não pareado` and the control adds `Parear`. `Fechar túnel` returns the node to State 24's idle row (the node is idle again; the server on it keeps running).
27. **Tunnel lost** [`35-ssm-tunnel-lost.png`]. Badge `Perdido`; detail `O túnel caiu às 14:31. O servidor no nó continua rodando.`; controls `Reabrir` (back to State 25 with the same port) and `Fechar` (back to idle). No automatic reconnect: #196 refuses it, and a silent retry against a possibly expired session helps nobody (decision 14).
28. **No nodes** [`36-ssm-no-nodes.png`]. `Nenhum nó encontrado`, saying the region, account and role searched and to change one of them.
29. **List error** [`37-ssm-list-error.png`]. `Não foi possível listar os nós`, with the cause (for example the role lacks permission) and `Tentar novamente`.

### Tray menu

The tray is a native macOS menu built from an Electron `Menu` template (`DesktopConnectionsTray.ts`), not a web component. The images are therefore a **schematic of the item list**: the same label, separator, disabled-status and submenu structure the template carries, rendered with the app's tokens so the structure is reviewable. macOS draws the real menu, with its own font, spacing, hover and submenu flyouts, so the images do not show those pixels. Submenu contents are drawn indented under their parent so they fit one picture.

Structure (an item in `[brackets]` is clickable; plain text is a disabled status line):

```text
[Ambientes]                                  (kept: open-environments)
[Compartilhamento]                           (kept: open-sharing-access)
────────────────
VPN: <status>                                header, disabled
[<perfil> — <estado>]  ›                     one per profile, submenu:
      IP <ip> · desde as <hora>              disabled, connected only
      [Conectar… | Desconectar]
AWS: <status>                                header, disabled
  <conta> · <papel>                          disabled, signed in only
  Expira às <hora>                           disabled, signed in only
  [Entrar na AWS… | Entrar de novo…]         signed out or expired only
Túneis SSM: <n aberto(s) | nenhum aberto>    header, disabled
[<nó> — porta local <porta>]  ›              one per tunnel, submenu: [Fechar túnel] (lost: [Reabrir], [Fechar])
────────────────
[Abrir Conexões…]                            NEW: opens /settings/connections
────────────────
[Sair do Ahrena Code]                        (kept)
```

30. **VPN disconnected, no AWS session** [`40-tray-vpn-disconnected.png`]. Profile `empresa-prod — Desconectado` with `Conectar…`; `AWS: sem sessão` with `Entrar na AWS…`; `Túneis SSM: nenhum aberto`.
31. **VPN connected, AWS signed in, one tunnel open** [`41-tray-vpn-connected-tunnel-open.png`]. Profile checked and connected with its IP and since-time and `Desconectar`; the AWS account, role and expiry; the open tunnel with `Fechar túnel`.
32. **Needs attention** [`42-tray-needs-attention.png`]. VPN reconnecting (`Desconectar` only), AWS expired (`Entrar de novo…`), a lost tunnel (`Reabrir`, `Fechar`).
33. **Helper not approved** [`43-tray-helper-not-approved.png`]. The VPN header says `aprovação pendente no macOS`, with `Abrir Ajustes do Sistema…`; the profile's submenu is disabled.

Tray rules: an item that needs more input than the menu can take (credentials, the AWS device code, sign-in) ends with `…` (the macOS convention) and opens the app on `/settings/connections` at that dialog or section instead of acting blind. Plain actions that need nothing (`Desconectar`, `Fechar túnel`, `Reabrir`) run from the menu. Status lines are disabled, as the current tray's `VPNs: N connected` line is. The tray exists when either flag is on, the same rule as the sidebar shortcut (decision 15).

## Flow

```text
Sidebar footer "Conexões" (shown when the VPN or the cloud flag is on)
  -> /settings/connections                                  VPN | AWS | SSM sections

VPN
  no profile (1) -> Importar perfil .ovpn -> importing (2)
       -> invalid (3) -> Escolher outro arquivo -> importing (2)
       -> valid -> profile idle (4)
  idle (4) -> Conectar
       helper not approved (12) -> Abrir Ajustes do Sistema -> approve in macOS -> idle (4)   [re-checks on focus]
       needs credentials -> credentials prompt (5) -> Conectar | Cancelar -> idle (4)
       no credentials / sent -> connecting (6)
            -> connected (7)
            -> error: credentials refused (10) -> Informar credenciais -> (5)
            -> error: unreachable / engine (10) -> Tentar novamente -> (6)
            -> Cancelar -> idle (4)
  connected (7) -> link drops -> reconnecting (8) -> connected (7)
                                                  -> attempts run out -> error (9) -> Tentar novamente -> (6)
                                                  -> Desconectar -> idle (4)
  connected (7) -> Desconectar -> idle (4)
  idle (4) -> ⋯ Remover perfil -> confirm (11) -> no profile (1) or idle (4) with the others

AWS
  not configured (14) -> URL + região -> Entrar na AWS
       invalid input -> inline error (14) | valid -> signing in (15)
  signing in (15) -> Abrir navegador -> approve in the browser
       -> choose account and role (16) -> Continuar -> signed in (17)     [skipped with one account and one role]
       -> Cancelar -> (14) or (20)
       -> code expired / denied / network -> error (21) -> Gerar novo código -> (15)
  signed in (17) -> Trocar conta ou papel -> (16)
  signed in (17) -> time passes -> expired (18) -> Entrar de novo -> (15)
  signed in (17) | expired (18) -> Sair
       tunnels open -> confirm (19) -> closes the tunnels -> signed out (20)
       none open -> signed out (20)
  signed out (20) -> Entrar na AWS -> (15) | Alterar URL e região -> (14) prefilled

SSM
  AWS not signed in or expired -> needs AWS (22) -> Ir para AWS -> AWS section
  AWS signed in -> loading (23) -> node list (24) | no nodes (28) | error (29) -> Tentar novamente -> (23)
  node (24) -> Abrir túnel -> opening (25) -> open (26) + pairing dialog
       -> Cancelar | failure -> node idle (24) with a toast naming the cause
  open (26) -> Fechar túnel -> node idle (24)
  open (26) -> process lost -> lost (27) -> Reabrir -> (25) | Fechar -> (24)

Tray
  any item that needs input ("…") -> opens /settings/connections at the state above
  Desconectar | Fechar túnel | Reabrir -> acts, the tray and the screen update together
```

## Copy

English source is the string passed to `gt` / `msg` (`en.json`); pt-BR is what the images show. Terms follow the existing pt-BR catalog (`Conectar`, `Desconectar`, `Conectado`, `Cancelar`, `Nome de usuário`, `Senha`, `Tentar novamente`, `Compartilhamento`, `Conexões`). The catalog renders the existing `Sign in` as `Login`; the new strings use `Entrar` in full phrases (`Entrar na AWS`, `Entrar na VPN`) because a bare `Login` button reads as a noun, and the old strings are removed with their components (decision 16). `{x}` is an interpolated value.

### Page and VPN

| Where                                       | English source (`gt`)                                                                                                                                                                      | pt-BR                                                                                                                                                                                             |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Section title                               | `VPN`                                                                                                                                                                                      | `VPN`                                                                                                                                                                                             |
| Section description                         | `Connect this computer to an environment's network. Ahrena Code includes the OpenVPN engine; there is nothing else to install.`                                                            | `Conecte este computador à rede de um ambiente. O Ahrena Code traz o motor do OpenVPN; não é preciso instalar mais nada.`                                                                         |
| Header button                               | `Import profile`                                                                                                                                                                           | `Importar perfil`                                                                                                                                                                                 |
| State 1 title                               | `No profile imported`                                                                                                                                                                      | `Nenhum perfil importado`                                                                                                                                                                         |
| State 1 description                         | `Import the .ovpn file your VPN provider gave you. The file is read on this computer and credentials are never written to disk.`                                                           | `Importe o arquivo .ovpn que o seu provedor de VPN forneceu. O arquivo é lido neste computador e as credenciais nunca são gravadas em disco.`                                                     |
| State 1 button                              | `Import .ovpn profile`                                                                                                                                                                     | `Importar perfil .ovpn`                                                                                                                                                                           |
| State 2 title                               | `Importing profile`                                                                                                                                                                        | `Importando perfil`                                                                                                                                                                               |
| State 2 description                         | `Reading {file} and checking its directives…`                                                                                                                                              | `Lendo {file} e conferindo as diretivas…`                                                                                                                                                         |
| State 3 title                               | `Could not import the profile`                                                                                                                                                             | `Não foi possível importar o perfil`                                                                                                                                                              |
| State 3 alert title                         | `Invalid profile`                                                                                                                                                                          | `Perfil inválido`                                                                                                                                                                                 |
| State 3 button                              | `Choose another file`                                                                                                                                                                      | `Escolher outro arquivo`                                                                                                                                                                          |
| Reason: no server                           | `The file does not define a server (remote directive). Ask whoever runs the VPN for a complete .ovpn file.`                                                                                | `O arquivo não define um servidor (diretiva remote). Peça um arquivo .ovpn completo a quem administra a VPN.`                                                                                     |
| Reason: not a profile                       | `This file is not an OpenVPN profile.`                                                                                                                                                     | `Este arquivo não é um perfil do OpenVPN.`                                                                                                                                                        |
| Reason: too large                           | `The file is too large to be a profile.`                                                                                                                                                   | `O arquivo é grande demais para ser um perfil.`                                                                                                                                                   |
| Reason: external files                      | `The profile points to files outside it ({directive}). Use a profile with the certificates inside the file.`                                                                               | `O perfil aponta para arquivos fora dele ({directive}). Use um perfil com os certificados dentro do arquivo.`                                                                                     |
| Reason: runs commands                       | `The profile runs commands on this computer ({directive}). For safety, Ahrena Code does not import profiles like this.`                                                                    | `O perfil executa comandos neste computador ({directive}). Por segurança, o Ahrena Code não importa perfis assim.`                                                                                |
| Reason: duplicate                           | `A profile named {name} already exists.`                                                                                                                                                   | `Já existe um perfil chamado {name}.`                                                                                                                                                             |
| State 4 badge                               | `Disconnected`                                                                                                                                                                             | `Desconectado`                                                                                                                                                                                    |
| State 4 detail                              | `{file} · imported on {date}`                                                                                                                                                              | `{file} · importado em {date}`                                                                                                                                                                    |
| `Connect` button                            | `Connect`                                                                                                                                                                                  | `Conectar`                                                                                                                                                                                        |
| `⋯` menu, `aria-label`                      | `More actions`                                                                                                                                                                             | `Mais ações`                                                                                                                                                                                      |
| Menu item                                   | `Remove profile`                                                                                                                                                                           | `Remover perfil`                                                                                                                                                                                  |
| Menu item disabled, tooltip                 | `Disconnect before removing.`                                                                                                                                                              | `Desconecte antes de remover.`                                                                                                                                                                    |
| `Connect` disabled, another VPN up, tooltip | `Disconnect {name} first.`                                                                                                                                                                 | `Desconecte {name} primeiro.`                                                                                                                                                                     |
| `Connect` disabled, helper, tooltip         | `Approve the network helper in System Settings first.`                                                                                                                                     | `Aprove antes o ajudante de rede nos Ajustes do Sistema.`                                                                                                                                         |
| Environment link row, description           | `VPN on this computer` (existing)                                                                                                                                                          | `VPN neste computador` (existing)                                                                                                                                                                 |
| Environment link row, no profile            | `No VPN` (existing)                                                                                                                                                                        | `Sem VPN` (existing)                                                                                                                                                                              |
| Footnote                                    | `Disconnecting a VPN affects every environment using it. Links do not isolate traffic; only one VPN can be connected at a time.`                                                           | `Desconectar uma VPN afeta todos os ambientes que a usam. Vínculos não isolam tráfego; só uma VPN pode ficar conectada por vez.`                                                                  |
| State 5 title                               | `Sign in to VPN {name}`                                                                                                                                                                    | `Entrar na VPN {name}`                                                                                                                                                                            |
| State 5 description                         | `This profile asks for credentials. Ahrena Code hands them to the VPN engine and keeps them in memory only, until you disconnect. Nothing is written to disk.`                             | `Este perfil pede credenciais. O Ahrena Code as entrega ao motor da VPN e as guarda só na memória, até você desconectar. Nada é gravado em disco.`                                                |
| State 5 fields                              | `Username` / `Password` / `Verification code`                                                                                                                                              | `Nome de usuário` / `Senha` / `Código de verificação`                                                                                                                                             |
| State 5 code placeholder                    | `6 digits`                                                                                                                                                                                 | `6 dígitos`                                                                                                                                                                                       |
| State 5 helper                              | `The code comes from your authenticator app. This profile only asks for it if your VPN uses two-step verification.`                                                                        | `O código vem do seu aplicativo autenticador. Este perfil só o pede se a sua VPN usa verificação em duas etapas.`                                                                                 |
| State 5 buttons                             | `Cancel` / `Connect`                                                                                                                                                                       | `Cancelar` / `Conectar`                                                                                                                                                                           |
| State 6 badge, detail                       | `Connecting` / `Authenticating and setting up routes. This takes a few seconds.`                                                                                                           | `Conectando` / `Autenticando e configurando as rotas. Isso leva alguns segundos.`                                                                                                                 |
| State 6 button                              | `Cancel`                                                                                                                                                                                   | `Cancelar`                                                                                                                                                                                        |
| State 7 badge, detail                       | `Connected` / `IP {ip} · connected since {time} ({duration} ago)`                                                                                                                          | `Conectado` / `IP {ip} · conectado desde as {time} (há {duration})`                                                                                                                               |
| State 7 button                              | `Disconnect`                                                                                                                                                                               | `Desconectar`                                                                                                                                                                                     |
| Disconnecting badge                         | `Disconnecting`                                                                                                                                                                            | `Desconectando`                                                                                                                                                                                   |
| State 8 badge, detail                       | `Reconnecting` / `The connection dropped at {time}. Reconnecting on its own (attempt {n} of {max}).`                                                                                       | `Reconectando` / `A conexão caiu às {time}. Tentando reconectar sozinho (tentativa {n} de {max}).`                                                                                                |
| Error badge                                 | `Error`                                                                                                                                                                                    | `Erro`                                                                                                                                                                                            |
| State 9 alert                               | `The connection dropped and did not come back` / `After {max} attempts the VPN server did not answer. Check your internet and try again. If it keeps happening, ask whoever runs the VPN.` | `A conexão caiu e não voltou` / `Depois de {max} tentativas, o servidor da VPN não respondeu. Confira sua internet e tente novamente. Se continuar, peça ajuda a quem administra a VPN.`          |
| State 9 button                              | `Try again` (existing)                                                                                                                                                                     | `Tentar novamente` (existing)                                                                                                                                                                     |
| State 10 alert                              | `Username, password or code refused` / `The VPN server did not accept the credentials. Check them and try again. The verification code is valid for only a few seconds.`                   | `Usuário, senha ou código recusados` / `O servidor da VPN não aceitou as credenciais. Confira os dados e tente de novo. O código de verificação vale por poucos segundos.`                        |
| State 10 button                             | `Enter credentials`                                                                                                                                                                        | `Informar credenciais`                                                                                                                                                                            |
| Error: server unreachable                   | `Could not reach the VPN server` / `Check your internet connection and the server address in the profile, then try again.`                                                                 | `Não foi possível alcançar o servidor da VPN` / `Confira sua conexão com a internet e o endereço do servidor no perfil, e tente de novo.`                                                         |
| Error: engine did not start                 | `The VPN engine did not start` / `Restart Ahrena Code and try again. If it keeps happening, open Diagnostics.`                                                                             | `O motor da VPN não iniciou` / `Reinicie o Ahrena Code e tente de novo. Se continuar, abra o Diagnóstico.`                                                                                        |
| State 11 title, description                 | `Remove profile {name}?` / `The profile and its environment links leave this computer. The original .ovpn file is not deleted.`                                                            | `Remover o perfil {name}?` / `O perfil e o vínculo com os ambientes saem deste computador. O arquivo .ovpn original não é apagado.`                                                               |
| State 11 buttons                            | `Cancel` / `Remove profile`                                                                                                                                                                | `Cancelar` / `Remover perfil`                                                                                                                                                                     |
| State 12 alert                              | `The network helper needs approval in macOS` / `To connect, allow the Ahrena Code helper in System Settings > General > Login Items & Extensions. Importing profiles still works.`         | `Falta aprovar o ajudante de rede no macOS` / `Para conectar, permita o ajudante do Ahrena Code em Ajustes do Sistema > Geral > Itens de login e extensões. Importar perfis continua disponível.` |
| State 12 buttons                            | `Open System Settings` / `Check again`                                                                                                                                                     | `Abrir Ajustes do Sistema` / `Verificar de novo`                                                                                                                                                  |
| State 13                                    | `The built-in VPN is available on macOS. Windows and Linux come later.`                                                                                                                    | `A VPN embutida está disponível no macOS. Windows e Linux chegam depois.`                                                                                                                         |

### AWS

| Where                           | English source (`gt`)                                                                                                                            | pt-BR                                                                                                                                 |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| Section title                   | `AWS` (existing)                                                                                                                                 | `AWS`                                                                                                                                 |
| Section description             | `Sign in through your organization's IAM Identity Center. You do not need the AWS CLI installed.`                                                | `Entre pelo IAM Identity Center da sua organização. Não é preciso ter o AWS CLI instalado.`                                           |
| State 14 rows                   | `Start URL` / `The address of your organization's access portal.`                                                                                | `URL de início` / `O endereço do portal de acesso da sua organização.`                                                                |
|                                 | `Region` / `The region where IAM Identity Center is set up.`                                                                                     | `Região` / `A região onde o IAM Identity Center está configurado.`                                                                    |
| Start URL placeholder           | `https://my-org.awsapps.com/start`                                                                                                               | `https://minha-org.awsapps.com/start`                                                                                                 |
| Region placeholder              | `Choose the region`                                                                                                                              | `Escolha a região`                                                                                                                    |
| Action row                      | `After signing in, you pick the account and the role.`                                                                                           | `Depois de entrar, você escolhe a conta e o papel.`                                                                                   |
| Button                          | `Sign in to AWS`                                                                                                                                 | `Entrar na AWS`                                                                                                                       |
| Invalid URL                     | `Enter an https address, like https://my-org.awsapps.com/start`                                                                                  | `Informe um endereço https, como https://minha-org.awsapps.com/start`                                                                 |
| State 15 title, badge           | `Signing in to AWS` / `Waiting for you`                                                                                                          | `Entrando na AWS` / `Aguardando você`                                                                                                 |
| State 15 description            | `Open the browser, sign in and check that the code on the page is this one. The code is valid for {time} more.`                                  | `Abra o navegador, entre e confirme que o código da página é este. O código vale por mais {time}.`                                    |
| State 15 buttons                | `Open browser` / `Copy code` / `Cancel`                                                                                                          | `Abrir navegador` / `Copiar código` / `Cancelar`                                                                                      |
| State 16 rows                   | `Account` / `Accounts you can use in this portal.`                                                                                               | `Conta` / `Contas a que você tem acesso neste portal.`                                                                                |
|                                 | `Role` / `What Ahrena Code can do in that account.`                                                                                              | `Papel` / `O que o Ahrena Code pode fazer nessa conta.`                                                                               |
| State 16 loading                | `Fetching accounts…` / `Fetching roles…`                                                                                                         | `Buscando contas…` / `Buscando papéis…`                                                                                               |
| State 16 action row             | `You can change the account or role later without signing in again.` / `Continue`                                                                | `Você pode trocar a conta ou o papel depois, sem entrar de novo.` / `Continuar`                                                       |
| State 17 badge                  | `Session active`                                                                                                                                 | `Sessão ativa`                                                                                                                        |
| State 17 buttons                | `Change account or role` / `Sign out` (existing)                                                                                                 | `Trocar conta ou papel` / `Sair`                                                                                                      |
| State 17 expiry row             | `Session expires` / `at {time} (in {duration})`                                                                                                  | `A sessão expira` / `às {time} (em {duration})`                                                                                       |
| State 18 badge, detail          | `Session expired` / `{account id} · {role} · expired at {time}`                                                                                  | `Sessão expirada` / `{account id} · {role} · expirou às {time}`                                                                       |
| State 18 alert                  | `Your AWS session expired` / `Open SSM tunnels keep going until they drop. To open new ones, sign in again.`                                     | `Sua sessão da AWS expirou` / `Os túneis SSM já abertos continuam até caírem. Para abrir novos, entre de novo.`                       |
| State 18 button                 | `Sign in again`                                                                                                                                  | `Entrar de novo`                                                                                                                      |
| State 19 title, description     | `Sign out of AWS?` / `Signing out ends the session on this computer and closes the {n} open SSM tunnels. The servers on the nodes keep running.` | `Sair da AWS?` / `Sair encerra a sessão neste computador e fecha os {n} túneis SSM abertos. Os servidores nos nós continuam rodando.` |
| State 19 buttons                | `Cancel` / `Sign out and close tunnels`                                                                                                          | `Cancelar` / `Sair e fechar túneis`                                                                                                   |
| State 20 title, badge           | `You signed out of AWS` / `No session`                                                                                                           | `Você saiu da AWS` / `Sem sessão`                                                                                                     |
| State 20 buttons                | `Sign in to AWS` / `Change URL and region`                                                                                                       | `Entrar na AWS` / `Alterar URL e região`                                                                                              |
| Sign-out toast                  | `You signed out of AWS`                                                                                                                          | `Você saiu da AWS`                                                                                                                    |
| State 21 title                  | `Could not sign in`                                                                                                                              | `Não foi possível entrar`                                                                                                             |
| State 21: code expired          | `The code expired` / `The AWS page was not confirmed in time. Generate a new code and try again.`                                                | `O código expirou` / `A página da AWS não foi confirmada a tempo. Gere um novo código e tente de novo.`                               |
| State 21: denied in the browser | `Access was denied in the browser` / `Sign-in was cancelled or refused on the AWS page. Try again.`                                              | `O acesso foi negado no navegador` / `O login foi cancelado ou recusado na página da AWS. Tente de novo.`                             |
| State 21: no network            | `Could not reach AWS` / `Check your internet connection and try again.`                                                                          | `Não foi possível alcançar a AWS` / `Confira sua conexão com a internet e tente de novo.`                                             |
| State 21: AWS refused the URL   | `AWS did not recognize this start URL or region` / `Check both with whoever manages your AWS access.`                                            | `A AWS não reconheceu esta URL de início ou região` / `Confira os dois com quem cuida do seu acesso à AWS.`                           |
| State 21 button                 | `Generate new code`                                                                                                                              | `Gerar novo código`                                                                                                                   |

### SSM

| Where                                 | English source (`gt`)                                                                                                                               | pt-BR                                                                                                                                           |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Section title                         | `SSM`                                                                                                                                               | `SSM`                                                                                                                                           |
| Section description                   | `Tunnels to Ahrena Code environments on AWS nodes, opened through AWS Systems Manager.`                                                             | `Túneis para ambientes Ahrena Code em nós da AWS, abertos pelo AWS Systems Manager.`                                                            |
| State 22                              | `SSM needs an AWS session` / `Sign in to AWS in the section above to list nodes and open tunnels.`                                                  | `O SSM precisa de uma sessão da AWS` / `Entre na AWS na seção acima para listar os nós e abrir túneis.`                                         |
| State 22, expired                     | `The AWS session expired` / `Sign in again in the AWS section to list nodes and open new tunnels. Tunnels already open keep going until they drop.` | `A sessão da AWS expirou` / `Entre de novo na seção AWS para listar os nós e abrir novos túneis. Túneis já abertos continuam até caírem.`       |
| State 22 button                       | `Go to AWS`                                                                                                                                         | `Ir para AWS`                                                                                                                                   |
| State 23                              | `Looking for nodes` / `Checking managed nodes in {region}…`                                                                                         | `Procurando nós` / `Consultando os nós gerenciados em {region}…`                                                                                |
| State 24 detail                       | `{instance id} · {platform} · Online`                                                                                                               | `{instance id} · {platform} · Online`                                                                                                           |
| State 24 port label, `aria-label`     | `Port` / `Remote port of {node}`                                                                                                                    | `Porta` / `Porta remota de {node}`                                                                                                              |
| State 24 button                       | `Open tunnel`                                                                                                                                       | `Abrir túnel`                                                                                                                                   |
| State 24 region, refresh `aria-label` | `Node region` / `Refresh nodes`                                                                                                                     | `Região dos nós` / `Atualizar nós`                                                                                                              |
| State 25 badge, detail                | `Opening` / `Opening the tunnel and checking Ahrena Code on the node…`                                                                              | `Abrindo` / `Abrindo o túnel e verificando o Ahrena Code no nó…`                                                                                |
| State 25 button                       | `Cancel`                                                                                                                                            | `Cancelar`                                                                                                                                      |
| State 26 badge, detail                | `Open` / `Local port {port} · node port {remote} · paired as {environment}`                                                                         | `Aberto` / `Porta local {port} · porta {remote} do nó · pareado como {environment}`                                                             |
| State 26, not paired                  | `not paired yet`                                                                                                                                    | `ainda não pareado`                                                                                                                             |
| State 26 buttons                      | `Close tunnel` / `Pair`                                                                                                                             | `Fechar túnel` / `Parear`                                                                                                                       |
| State 27 badge, detail                | `Lost` / `The tunnel dropped at {time}. The server on the node is still running.`                                                                   | `Perdido` / `O túnel caiu às {time}. O servidor no nó continua rodando.`                                                                        |
| State 27 buttons                      | `Reopen` (existing) / `Close` (existing)                                                                                                            | `Reabrir` / `Fechar`                                                                                                                            |
| State 28                              | `No nodes found` / `There are no online SSM-managed nodes in {region} for this account and role. Change the region or the role and refresh.`        | `Nenhum nó encontrado` / `Não há nós gerenciados pelo SSM e online em {region} para esta conta e papel. Troque a região ou o papel e atualize.` |
| State 29                              | `Could not list the nodes` / `{reason}`                                                                                                             | `Não foi possível listar os nós` / `{reason}` (example: `O papel AdministratorAccess não pode listar os nós do SSM em sa-east-1.`)              |
| Open failure toast                    | `Could not open the tunnel to {node}` / `{reason}`                                                                                                  | `Não foi possível abrir o túnel para {node}` / `{reason}`                                                                                       |

### Tray (`msg` in `apps/desktop/src/i18n/messages.ts`)

| Where           | English source (`msg`)                                                                                                            | pt-BR                                                                                             |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Kept            | `Environments` / `Sharing & access` / `Quit Ahrena Code`                                                                          | `Ambientes` / `Compartilhamento` / `Sair do Ahrena Code`                                          |
| VPN headers     | `VPN: disconnected` / `VPN: connected` / `VPN: reconnecting` / `VPN: approval pending in macOS`                                   | `VPN: desconectada` / `VPN: conectada` / `VPN: reconectando` / `VPN: aprovação pendente no macOS` |
| Profile item    | `{profile} — {state}`                                                                                                             | `{profile} — {state}` (`Desconectado`, `Conectado`, `Reconectando`)                               |
| Submenu lines   | `IP {ip} · since {time}`                                                                                                          | `IP {ip} · desde as {time}`                                                                       |
| Submenu actions | `Connect…` / `Disconnect`                                                                                                         | `Conectar…` / `Desconectar`                                                                       |
| Helper item     | `Open System Settings…`                                                                                                           | `Abrir Ajustes do Sistema…`                                                                       |
| AWS headers     | `AWS: no session` / `AWS: session active` / `AWS: session expired`                                                                | `AWS: sem sessão` / `AWS: sessão ativa` / `AWS: sessão expirada`                                  |
| AWS lines       | `{account} · {role}` / `Expires at {time}`                                                                                        | `{account} · {papel}` / `Expira às {time}`                                                        |
| AWS actions     | `Sign in to AWS…` / `Sign in again…`                                                                                              | `Entrar na AWS…` / `Entrar de novo…`                                                              |
| SSM headers     | `SSM tunnels: none open` / `SSM tunnels: {n} open` / `SSM tunnels: {n} lost`                                                      | `Túneis SSM: nenhum aberto` / `Túneis SSM: {n} aberto(s)` / `Túneis SSM: {n} perdido(s)`          |
| Tunnel item     | `{node} — local port {port}` / `{node} — lost`                                                                                    | `{node} — porta local {port}` / `{node} — perdido`                                                |
| Tunnel actions  | `Close tunnel` / `Reopen` / `Close`                                                                                               | `Fechar túnel` / `Reabrir` / `Fechar`                                                             |
| New item        | `Open Connections…`                                                                                                               | `Abrir Conexões…`                                                                                 |
| Removed         | `Check VPN status`, `Manage VPNs…`, `VPNs: {count} connected at last check`, `Pending`, `Connecting or unknown`, `No environment` | removed with the Tunnelblick tray code                                                            |

## Assumptions about the contracts

Drawn as examples; each is for the contract owner to confirm or change, and the wireframe follows the answer. None is a decision of this layer.

- **A1, #443, invalid profile.** The import result names a reason from a closed list (no server, not a profile, too large, external files, runs commands, duplicate), with the offending directive name where it applies, and never the engine's raw message (it can carry paths). The list in Copy is the one drawn.
- **A2, #443, credentials.** The profile is known, after import, to need a username and password, and whether it asks for a verification code; the credentials prompt opens on `Conectar`, not at import. A code the server asks for only after the first answer (a dynamic challenge) re-opens the same dialog with only the code field, during State 6.
- **A3, #443, connection state.** The state carries a phase (connecting, connected, reconnecting, disconnecting, error), the assigned IP, when it connected, the reconnect attempt and its limit (`2 de 5` is an example), and an error cause from a closed list (credentials refused, server unreachable, connection lost, engine did not start). Connect does not require an environment link, unlike today's `missing-environment`; the link stays as information and for the environment rows.
- **A4, #441, helper.** The helper approval is a readable state (approved or not) pushed on change, and the app can open System Settings at the Login Items & Extensions pane.
- **A5, #442/#444, expiry.** An SSM tunnel already open keeps running after the AWS session expires and is not closed by the expiry itself; only sign-out closes it. If #444 finds the plugin session dies with the credentials, State 18's alert and the SSM copy drop that sentence.
- **A6, #442, AWS state.** Not configured, signing in (user code, verification address, expiry time), choosing (lists of accounts and roles), signed in (account name and id, role, expiry), expired, error with a cause from a closed list (code expired, denied, network, URL or region refused). The start URL and region survive sign-out. Sign-out revokes the session on AWS's side and removes the stored token.
- **A7, #444, SSM.** Discovery takes a region and returns, per node, name, instance id, platform and ping status; each node has a tunnel state (idle, opening, open with a local port, lost, closing) and a pairing state; the remote port is an input.
- **A8, tray.** AWS and SSM changes are pushed to the tray the way `vpn.changes` is today, so the menu is rebuilt on each change. A new menu action opens `/settings/connections`, like the existing `open-environments`.

## Design decisions

Small calls made here, with the reason. Change any of them by saying so at approval.

1. **Replace in place on the existing page.** One screen to find, no new route, and the environment rows the VPN links to are on the same page.
2. **Gates unchanged.** VPN by the VPN flag, AWS and SSM by the cloud flag; each section renders only when its flag is on. This is the rule the shortcut already follows (4b0645b5c).
3. **The helper warning shows only once a profile exists.** Import needs no privilege; a warning before there is anything to connect is noise.
4. **Import has no cancel; an invalid file changes nothing.** The read is local and short. The list is never altered by a failed import.
5. **Remove is a confirm, and blocked while connected.** Every way in needs a way out; a confirm is cheap and the link settings are lost with the profile.
6. **One VPN connected at a time**, as today. Simultaneous routes and DNS are unverified (today's own copy says so); the other profiles' `Conectar` is disabled with the reason.
7. **Sign-out returns to "signed out" with the saved URL and region**, not to "not configured". Both are organisation constants and not secrets; retyping them on every sign-out is friction, signing out is not un-configuring, and `Alterar URL e região` is the way to the empty form.
8. **The browser is not opened automatically at sign-in.** The scenario asks for an action that opens it; the person reads the code before leaving the app, and no window appears unannounced.
9. **The account and role step is skipped with one choice.** An extra click with nothing to decide.
10. **No default region at sign-in.** It is the organisation's Identity Center region; a wrong default fails later with an unclear error.
11. **No pre-expiry warning in phase 1.** The row shows the time left; State 18 appears when it passes. A banner before expiry can be added later without changing the states.
12. **Sign-out confirms only when tunnels are open, and then closes them.** Signing out means no more AWS access from the app; leaving a tunnel that was opened with that session running contradicts it. The servers on the nodes are untouched.
13. **SSM has its own region `Select`, preselected to the sign-in region.** The Identity Center region is where identity lives, not necessarily where the nodes run.
14. **No automatic reconnect of an SSM tunnel**; `Reabrir` is manual. #196 refuses it, and a silent retry against a possibly expired session helps nobody.
15. **The tray exists when either flag is on**, the same rule as the shortcut. Items that need input end with `…` and open the app there; plain actions run from the menu.
16. **New strings say `Entrar`, not `Login`.** The catalog's `Sign in` → `Login` stays for old strings, which are removed with their components.
17. **The shortcut gets no status badge.** The tray carries the at-a-glance status; a badge can be added later.
18. **Light theme drawn; dark inherits the tokens.** No colour is specific to a state beyond the existing `Badge` and `Alert` variants.

## Design questions for the owner

Real product choices. Each has a recommendation; none is settled until the owner answers.

1. **How does the shortcut land on the page?** The three sections sit below Environments and the linked environments, so from the shortcut they are a scroll away. Options: (a) shortcut unchanged, the person scrolls; (b) the shortcut opens `/settings/connections` scrolled to the first available section (`#connections-vpn`, else AWS, else SSM), with no highlight pulse; (c) a separate route with only the three sections. **Recommend (b)**: it uses the hash targets Settings already has, keeps one page and makes the shortcut mean "the connections", not "the environments".
2. **Should the app remember the VPN username between connections?** **Recommend no, in phase 1**: AC-5 of #439 forbids plain-text credentials on disk, and a remembered username is the first step toward a remembered password. Revisit when encrypted storage for VPN data exists. The cost is typing the username on each connect.
3. **Several SSM tunnels at once, or one?** #196's PR says one at a time; the scenario and the tray speak of "the open tunnels". **Recommend several, one per node**: each tunnel has its own local port, and one-at-a-time forces closing a staging tunnel to look at production. If #444 keeps one, the other nodes' `Abrir túnel` is disabled with `Feche o túnel de {node} para abrir outro.`
4. **Is the verification code a separate field or typed after the password?** **Recommend a separate field**, shown only when the profile asks for it (State 5): the person is not asked to know a concatenation format, and the password never carries the code. #443 confirms what OpenVPN profiles can express.
5. **May the app import profiles that run commands on this computer?** The helper runs privileged, and an `up` or `plugin` directive in a profile would run code as root. **Recommend reject, with the reason drawn in State 3.** The cost is that a few corporate profiles will not import until their administrator removes the directive.

## Design system mapping

The review images were rendered from these real components; the implementation uses only what exists in `apps/web/src/components/ui` and the Settings patterns.

| Wireframe element                                     | Existing component or pattern                                                                                                                                                                             |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Page, width, scroll                                   | `SettingsPageContainer` (`settingsLayout.tsx`), `WorkspacePageContainer` (`readable`)                                                                                                                     |
| Section with title, description, header action        | `SettingsSection` (`title`, `description`, `headerAction`), with stable `id`s for hash targets                                                                                                            |
| Row: title with badge, detail, control, alert beneath | `SettingsRow` (`title` as a node, `description`, `control`, `children`)                                                                                                                                   |
| State badge                                           | `ui/badge.tsx` `size="sm"`: `success` (connected, signed in, open), `info` (connecting, opening, waiting), `warning` (reconnecting, expired), `error` (error, lost), `outline` (disconnected, no session) |
| Buttons                                               | `ui/button.tsx`: `outline` `size="sm"` actions, `ghost-muted` dismissals, `destructive-outline` for `Sair`, `size="icon-sm"` for `⋯` and refresh                                                          |
| Spinner in a detail line                              | `ui/spinner.tsx`                                                                                                                                                                                          |
| Error, warning and expiry notices inside a row        | `ui/alert.tsx` `size="compact"`, variants `error` and `warning`                                                                                                                                           |
| Credentials prompt                                    | `ui/dialog.tsx` and `ui/input.tsx`, the structure of `desktop/SshPasswordPromptDialog.tsx`                                                                                                                |
| Remove and sign-out confirms                          | `ui/alert-dialog.tsx`                                                                                                                                                                                     |
| Start URL, remote port, verification code inputs      | `ui/input.tsx` (`size="sm"` in rows)                                                                                                                                                                      |
| Region, account, role, node-region, environment link  | `ui/select.tsx`, as `LocalVpnSettings` renders its profile link                                                                                                                                           |
| Device code                                           | `font-mono tabular-nums`, as `ConnectDeviceApprovalSettings` shows its verification code                                                                                                                  |
| `⋯` menu (`Remover perfil`)                           | `ui/menu.tsx`                                                                                                                                                                                             |
| Disabled-with-a-reason tooltips                       | `ui/tooltip.tsx`                                                                                                                                                                                          |
| Sign-out toast, open-failure toast                    | `ui/toast.tsx` (`toastManager`), as other settings use it                                                                                                                                                 |
| Scroll to the AWS section from SSM                    | `scrollToSettingsTarget` (`settingsLayout.tsx`)                                                                                                                                                           |
| Tray                                                  | Electron `Menu.buildFromTemplate` in `DesktopConnectionsTray.ts`; native, not a web component                                                                                                             |

Docs to update when the implementation lands: `docs/user/cloud-connections.md` describes the AWS CLI flow and becomes inaccurate; the VPN integration guide needs the same pass.

## Approval

Awaiting approval by the design owner (Fernando). Not approved. When the owner answers, this section records who approved, when, and the decisions and answers that bind the later layers; only then is the end-to-end skeleton written red against it.
