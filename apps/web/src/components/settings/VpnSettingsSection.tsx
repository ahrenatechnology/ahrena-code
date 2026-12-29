import { CircleAlertIcon, TriangleAlertIcon } from "lucide-react";
import { T, useGT } from "gt-react";
import { useId, useState, type ReactElement, type ReactNode } from "react";

import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { MenuItem } from "../ui/menu";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import {
  ClosableAlert,
  ConfirmConnectionDialog,
  DisabledReason,
  RowMenu,
} from "./ConnectionsParts";
import type {
  VpnAnswer,
  VpnInvalidReason,
  VpnProfilePhase,
  VpnProfileView,
  VpnPromptView,
  VpnSectionActions,
  VpnSectionView,
} from "./connectionsView";
import { SettingsRow, SettingsSection } from "./settingsLayout";

const BUSY_PHASES: readonly VpnProfilePhase[] = [
  "connecting",
  "waiting-for-browser",
  "connected",
  "reconnecting",
  "disconnecting",
];

type BadgeVariant = "outline" | "info" | "success" | "warning" | "secondary" | "error";

const PHASE_BADGE: Record<VpnProfilePhase, BadgeVariant> = {
  idle: "outline",
  connecting: "info",
  "waiting-for-browser": "info",
  connected: "success",
  reconnecting: "warning",
  disconnecting: "secondary",
  error: "error",
};

const SPINNING_PHASES: readonly VpnProfilePhase[] = [
  "connecting",
  "waiting-for-browser",
  "reconnecting",
  "disconnecting",
];

function PhaseBadge({ phase }: { readonly phase: VpnProfilePhase }): ReactElement {
  const gt = useGT();
  const labels: Record<VpnProfilePhase, string> = {
    idle: gt`Disconnected`,
    connecting: gt`Connecting`,
    "waiting-for-browser": gt`Waiting for browser sign-in`,
    connected: gt`Connected`,
    reconnecting: gt`Reconnecting`,
    disconnecting: gt`Disconnecting`,
    error: gt`Error`,
  };
  return (
    <Badge variant={PHASE_BADGE[phase]} size="sm">
      {SPINNING_PHASES.includes(phase) ? <Spinner /> : null}
      {labels[phase]}
    </Badge>
  );
}

function invalidReasonText(reason: VpnInvalidReason, gt: ReturnType<typeof useGT>): string {
  switch (reason.kind) {
    case "no-server":
      return gt`The file does not define a server (remote directive). Ask whoever runs the VPN for a complete .ovpn file.`;
    case "not-a-profile":
      return gt`This file is not an OpenVPN profile.`;
    case "too-large":
      return gt`The file is too large to be a profile.`;
    case "external-files":
      return reason.directive === null
        ? gt`The profile points to files outside it. Use a profile with the certificates inside the file.`
        : gt`The profile points to files outside it (${{ directive: reason.directive }}). Use a profile with the certificates inside the file.`;
    case "runs-commands":
      return reason.directive === null
        ? gt`The profile runs commands on this computer. For safety, Ahrena Code does not import profiles like this.`
        : gt`The profile runs commands on this computer (${{ directive: reason.directive }}). For safety, Ahrena Code does not import profiles like this.`;
    case "unsupported-directive":
      return reason.directive === null
        ? gt`The profile uses a directive Ahrena Code does not support.`
        : gt`The profile uses a directive Ahrena Code does not support (${{ directive: reason.directive }}).`;
    case "duplicate":
      return reason.name === null
        ? gt`A profile with this name already exists.`
        : gt`A profile named ${{ name: reason.name }} already exists.`;
    case "too-many-profiles":
      return gt`Ahrena Code keeps up to ${{ max: reason.max }} profiles. Remove one before importing another.`;
    case "storage-unavailable":
      return gt`Could not save the profile on this computer. Try again.`;
  }
}

function CredentialsDialog({
  profile,
  prompt,
  initialUsername,
  onSubmit,
  onCancel,
}: {
  readonly profile: VpnProfileView;
  readonly prompt: VpnPromptView;
  readonly initialUsername: string;
  readonly onSubmit: (answer: VpnAnswer) => void;
  readonly onCancel: () => void;
}): ReactElement {
  const gt = useGT();
  const formId = useId();
  const [username, setUsername] = useState(initialUsername);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const asksAccount = prompt.kind === "auth";
  const asksPassphrase = prompt.kind === "private_key";
  const asksCode =
    prompt.kind === "dynamic_challenge" || (asksAccount && prompt.challenge !== null);
  const ready =
    !profile.answering &&
    (!asksAccount || (username.trim() !== "" && password !== "")) &&
    (!asksPassphrase || password !== "") &&
    (!asksCode || code !== "");
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
    >
      <DialogPopup className="max-w-md" showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>{gt`Sign in to VPN ${{ name: profile.name }}`}</DialogTitle>
          <DialogDescription>
            <T>
              This profile asks for credentials. Ahrena Code hands them to the VPN engine and keeps
              them in memory only, until you disconnect. Nothing is written to disk.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel scrollFade={false}>
          <form
            id={formId}
            className="space-y-3"
            onSubmit={(event) => {
              event.preventDefault();
              if (!ready) return;
              onSubmit({
                ...(asksAccount ? { username: username.trim() } : {}),
                ...(asksAccount || asksPassphrase ? { password } : {}),
                ...(asksCode ? { challengeResponse: code } : {}),
              });
              setPassword("");
              setCode("");
            }}
          >
            {asksAccount ? (
              <div className="grid gap-1.5">
                <Label htmlFor={`${formId}-username`}>
                  <T>Username</T>
                </Label>
                <Input
                  id={`${formId}-username`}
                  autoComplete="off"
                  value={username}
                  onChange={(event) => setUsername(event.target.value)}
                />
              </div>
            ) : null}
            {asksAccount || asksPassphrase ? (
              <div className="grid gap-1.5">
                <Label htmlFor={`${formId}-password`}>
                  {asksPassphrase ? gt`Key passphrase` : gt`Password`}
                </Label>
                <Input
                  id={`${formId}-password`}
                  type="password"
                  autoComplete="off"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                />
              </div>
            ) : null}
            {prompt.challenge !== null ? (
              <p className="text-sm text-foreground">{prompt.challenge}</p>
            ) : null}
            {asksCode ? (
              <div className="grid gap-1.5">
                <Label htmlFor={`${formId}-code`}>
                  <T>Verification code</T>
                </Label>
                <Input
                  id={`${formId}-code`}
                  type={prompt.echo ? "text" : "password"}
                  inputMode="numeric"
                  autoComplete="off"
                  placeholder={gt`6 digits`}
                  value={code}
                  onChange={(event) => setCode(event.target.value)}
                />
                <p className="text-xs text-muted-foreground">
                  <T>
                    The code comes from your authenticator app. This profile only asks for it if
                    your VPN uses two-step verification.
                  </T>
                </p>
              </div>
            ) : null}
          </form>
        </DialogPanel>
        <DialogFooter>
          <Button type="button" variant="ghost-muted" onClick={onCancel}>
            <T>Cancel</T>
          </Button>
          <Button type="submit" form={formId} disabled={!ready}>
            <T>Connect</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function ProfileAlert({
  profile,
  retryReason,
  onRetry,
}: {
  readonly profile: VpnProfileView;
  readonly retryReason: string | null;
  readonly onRetry: () => void;
}): ReactElement | null {
  const gt = useGT();
  if (profile.browserSignInNotFinished && profile.phase === "idle") {
    return (
      <Alert variant="warning">
        <TriangleAlertIcon />
        <AlertTitle>
          <T>The browser sign-in was not completed</T>
        </AlertTitle>
        <AlertDescription>
          <T>Nothing was connected. Press Connect to try again.</T>
        </AlertDescription>
      </Alert>
    );
  }
  if (profile.phase !== "error" || profile.error === null) return null;
  const copy = {
    "connection-lost": {
      title: gt`The connection dropped and did not come back`,
      description: gt`The VPN server did not answer. Check your internet and try again. If it keeps happening, ask whoever runs the VPN.`,
      action: gt`Try again`,
    },
    "credentials-refused": {
      title: gt`Username, password or code refused`,
      description: gt`The VPN server did not accept the credentials. Check them and try again. The verification code is valid for only a few seconds.`,
      action: gt`Enter credentials`,
    },
    "invalid-profile": {
      title: gt`The network helper refused this profile`,
      description: gt`Remove the profile and import a corrected .ovpn file.`,
      action: null,
    },
    "engine-failed": {
      title: gt`The VPN engine did not start`,
      description: gt`Restart Ahrena Code and try again. If it keeps happening, open Diagnostics.`,
      action: gt`Try again`,
    },
    "helper-replaced": {
      title: gt`The VPN network helper was updated`,
      description: gt`The updated helper did not answer yet. Wait a few seconds and try again. If it keeps happening, restart this computer.`,
      action: gt`Try again`,
    },
  }[profile.error];
  const pending = profile.connectPending === true;
  const lastAttempt = profile.lastAttemptTime ?? null;
  return (
    <ClosableAlert key={`${profile.error}:${lastAttempt ?? ""}`} variant="error">
      <CircleAlertIcon />
      <AlertTitle>{copy.title}</AlertTitle>
      <AlertDescription>
        <span>{copy.description}</span>
        {lastAttempt === null ? null : (
          <span className="text-xs">{gt`Last attempt at ${{ time: lastAttempt }}.`}</span>
        )}
      </AlertDescription>
      {copy.action === null ? null : (
        <AlertAction>
          <DisabledReason reason={retryReason}>
            <Button
              size="sm"
              variant="outline"
              disabled={retryReason !== null || pending}
              onClick={onRetry}
            >
              {pending ? <Spinner /> : null}
              {copy.action}
            </Button>
          </DisabledReason>
        </AlertAction>
      )}
    </ClosableAlert>
  );
}

function HelperAlert({ actions }: { readonly actions: VpnSectionActions }): ReactElement {
  return (
    <Alert variant="warning">
      <TriangleAlertIcon />
      <AlertTitle>
        <T>The network helper needs approval in macOS</T>
      </AlertTitle>
      <AlertDescription>
        <T>
          To connect, allow the Ahrena Code helper in System Settings &gt; General &gt; Login Items
          &amp; Extensions. Importing profiles still works.
        </T>
      </AlertDescription>
      <AlertAction>
        <Button size="sm" variant="outline" onClick={actions.onOpenSystemSettings}>
          <T>Open System Settings</T>
        </Button>
        <Button size="sm" variant="ghost-muted" onClick={actions.onCheckHelperAgain}>
          <T context="VPN helper approval check">Check again</T>
        </Button>
      </AlertAction>
    </Alert>
  );
}

function OutsideApplicationsAlert(): ReactElement {
  return (
    <Alert variant="warning">
      <TriangleAlertIcon />
      <AlertTitle>
        <T>Open Ahrena Code from Applications to use the VPN</T>
      </AlertTitle>
      <AlertDescription>
        <T>
          This copy of Ahrena Code does not run from the Applications folder, so it does not connect
          and leaves the network helper as it is. Importing profiles still works.
        </T>
      </AlertDescription>
    </Alert>
  );
}

function ProfileRow({
  profile,
  others,
  helper,
  showHelperAlert,
  actions,
  onStartConnect,
  onAskRemove,
}: {
  readonly profile: VpnProfileView;
  readonly others: readonly VpnProfileView[];
  readonly helper: VpnSectionView["helper"];
  readonly showHelperAlert: boolean;
  readonly actions: VpnSectionActions;
  readonly onStartConnect: (profile: VpnProfileView) => void;
  readonly onAskRemove: (profile: VpnProfileView) => void;
}): ReactElement {
  const gt = useGT();
  const busyOther = others.find((other) => BUSY_PHASES.includes(other.phase));
  const connectReason =
    helper === "pending"
      ? gt`Approve the network helper in System Settings first.`
      : helper === "outside-applications"
        ? gt`Open Ahrena Code from Applications to use the VPN.`
        : busyOther
          ? gt`Disconnect ${{ name: busyOther.name }} first.`
          : null;
  const removable = profile.phase === "idle" || profile.phase === "error";
  const detail = ((): string => {
    switch (profile.phase) {
      case "connecting":
        return gt`Authenticating and setting up routes. This takes a few seconds.`;
      case "waiting-for-browser":
        return gt`Finish signing in on the page that opened in your browser. The connection continues when you are done.`;
      case "connected":
        if (profile.connected === null) return "";
        return profile.connected.ip === null
          ? gt`Connected since ${{ time: profile.connected.sinceTime }} (${{ duration: profile.connected.sinceSpan }} ago)`
          : gt`IP ${{ ip: profile.connected.ip }} · connected since ${{ time: profile.connected.sinceTime }} (${{ duration: profile.connected.sinceSpan }} ago)`;
      case "reconnecting":
        return profile.reconnecting
          ? gt`The connection dropped at ${{ time: profile.reconnecting.droppedAtTime }}. Reconnecting on its own.`
          : "";
      case "disconnecting":
        return "";
      case "idle":
      case "error":
        return gt`${{ file: profile.file }} · imported on ${{ date: profile.importedOn }}`;
    }
  })();
  let control: ReactNode = null;
  if (profile.phase === "idle") {
    control = (
      <DisabledReason reason={connectReason}>
        <Button
          size="sm"
          variant="outline"
          disabled={connectReason !== null}
          onClick={() => onStartConnect(profile)}
        >
          <T>Connect</T>
        </Button>
      </DisabledReason>
    );
  } else if (profile.phase === "error") {
    control =
      profile.engineRunning === true ? (
        <Button size="sm" variant="outline" onClick={() => actions.onDisconnect(profile.id)}>
          <T>Disconnect</T>
        </Button>
      ) : null;
  } else if (profile.phase === "connecting" || profile.phase === "waiting-for-browser") {
    control = (
      <Button size="sm" variant="outline" onClick={() => actions.onCancel(profile.id)}>
        <T>Cancel</T>
      </Button>
    );
  } else if (profile.phase === "connected" || profile.phase === "reconnecting") {
    control = (
      <Button size="sm" variant="outline" onClick={() => actions.onDisconnect(profile.id)}>
        <T>Disconnect</T>
      </Button>
    );
  }
  return (
    <SettingsRow
      title={
        <span className="flex flex-wrap items-center gap-2">
          <span>{profile.name}</span>
          <PhaseBadge phase={profile.phase} />
        </span>
      }
      description={detail === "" ? undefined : detail}
      control={
        <div className="flex items-center gap-2">
          {control}
          <RowMenu>
            <DisabledReason reason={removable ? null : gt`Disconnect before removing.`}>
              <MenuItem
                variant="destructive"
                disabled={!removable}
                onClick={() => onAskRemove(profile)}
              >
                <T>Remove profile</T>
              </MenuItem>
            </DisabledReason>
          </RowMenu>
        </div>
      }
    >
      {showHelperAlert ? (
        helper === "outside-applications" ? (
          <OutsideApplicationsAlert />
        ) : (
          <HelperAlert actions={actions} />
        )
      ) : null}
      <ProfileAlert
        profile={profile}
        retryReason={connectReason}
        onRetry={() => onStartConnect(profile)}
      />
    </SettingsRow>
  );
}

export function VpnSettingsSection({
  view,
  actions,
}: {
  readonly view: VpnSectionView;
  readonly actions: VpnSectionActions;
}): ReactElement {
  const gt = useGT();
  const [removing, setRemoving] = useState<VpnProfileView | null>(null);
  const promptProfile = view.profiles.find((profile) => profile.prompt !== null) ?? null;
  const importing = view.importing;
  const listed = view.profiles.length > 0;
  const showHeaderImport =
    view.platform === "supported" &&
    !view.unreadable &&
    (listed || importing || view.invalidImport !== null);
  const startConnect = (profile: VpnProfileView) => actions.onConnect(profile.id);
  return (
    <SettingsSection
      id="connections-vpn"
      title={gt`VPN`}
      description={gt`Connect this computer to an environment's network. Ahrena Code includes the OpenVPN engine; there is nothing else to install.`}
      headerAction={
        showHeaderImport ? (
          <Button
            size="sm"
            variant="outline"
            disabled={importing}
            onClick={actions.onImportProfile}
          >
            <T>Import profile</T>
          </Button>
        ) : null
      }
    >
      {view.platform === "unsupported" ? (
        <SettingsRow
          title={gt`The built-in VPN is available on macOS. Windows and Linux come later.`}
        />
      ) : null}
      {view.unreadable ? (
        <SettingsRow
          title={gt`Could not access the local VPN. Try again.`}
          control={
            <Button size="sm" variant="outline" onClick={actions.onReadAgain}>
              {gt`Try again`}
            </Button>
          }
        />
      ) : null}
      {view.platform === "supported" &&
      !view.unreadable &&
      !listed &&
      !importing &&
      view.invalidImport === null ? (
        <SettingsRow
          title={gt`No profile imported`}
          description={gt`Import the .ovpn file your VPN provider gave you. The file is read on this computer and credentials are never written to disk.`}
          control={
            <Button size="sm" variant="outline" onClick={actions.onImportProfile}>
              <T>Import .ovpn profile</T>
            </Button>
          }
        />
      ) : null}
      {view.importing ? (
        <SettingsRow
          title={gt`Importing profile`}
          description={gt`Choose the .ovpn file in the window that opened.`}
          control={<Spinner />}
        />
      ) : null}
      {view.invalidImport ? (
        <SettingsRow title={gt`Could not import the profile`} description={view.invalidImport.file}>
          <ClosableAlert
            key={`${view.invalidImport.file}:${view.invalidImport.reason.kind}`}
            variant="error"
          >
            <CircleAlertIcon />
            <AlertTitle>
              <T>Invalid profile</T>
            </AlertTitle>
            <AlertDescription>{invalidReasonText(view.invalidImport.reason, gt)}</AlertDescription>
            <AlertAction>
              <Button size="sm" variant="outline" onClick={actions.onImportProfile}>
                <T>Choose another file</T>
              </Button>
            </AlertAction>
          </ClosableAlert>
        </SettingsRow>
      ) : null}
      {view.platform === "supported"
        ? view.profiles.map((profile, index) => (
            <ProfileRow
              key={profile.id}
              profile={profile}
              others={view.profiles.filter((other) => other !== profile)}
              helper={view.helper}
              showHelperAlert={view.helper !== "approved" && index === 0}
              actions={actions}
              onStartConnect={startConnect}
              onAskRemove={setRemoving}
            />
          ))
        : null}
      {listed
        ? view.environments.map((environment) => (
            <SettingsRow
              key={environment.environmentId}
              title={environment.label}
              description={gt`VPN on this computer`}
              control={
                <Select
                  value={environment.profileName ?? ""}
                  onValueChange={(profileName) => {
                    if (profileName === null) return;
                    actions.onLinkEnvironment(
                      environment.environmentId,
                      profileName === "" ? null : profileName,
                    );
                  }}
                >
                  <SelectTrigger
                    size="sm"
                    aria-label={gt({
                      context: "link of an environment to a VPN profile",
                    })`VPN for ${{ environment: environment.label }}`}
                  >
                    <SelectValue>{environment.profileName || gt`No VPN`}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    <SelectItem value="">
                      <T>No VPN</T>
                    </SelectItem>
                    {view.profiles.map((profile) => (
                      <SelectItem key={profile.id} value={profile.name}>
                        {profile.name}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              }
            />
          ))
        : null}
      {listed ? (
        <p className="px-3 py-2 text-xs text-muted-foreground sm:px-4">
          <T>
            Disconnecting a VPN affects every environment using it. Links do not isolate traffic;
            only one VPN can be connected at a time.
          </T>
        </p>
      ) : null}
      {promptProfile?.prompt ? (
        <CredentialsDialog
          key={`${promptProfile.id}:${promptProfile.prompt.kind}`}
          profile={promptProfile}
          prompt={promptProfile.prompt}
          initialUsername={promptProfile.previousUsername ?? ""}
          onCancel={() => actions.onCancel(promptProfile.id)}
          onSubmit={(answer) => actions.onAnswer(promptProfile.id, answer)}
        />
      ) : null}
      <ConfirmConnectionDialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
        title={gt`Remove profile ${{ name: removing?.name ?? "" }}?`}
        description={gt`The profile and its environment links leave this computer. The original .ovpn file is not deleted.`}
        cancelLabel={gt`Cancel`}
        confirmLabel={gt`Remove profile`}
        onConfirm={() => {
          if (removing !== null) actions.onRemoveProfile(removing.id);
        }}
      />
    </SettingsSection>
  );
}
