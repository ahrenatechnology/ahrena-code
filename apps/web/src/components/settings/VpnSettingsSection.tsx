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
import { ConfirmConnectionDialog, DisabledReason, RowMenu } from "./ConnectionsParts";
import type {
  VpnCredentials,
  VpnInvalidReason,
  VpnProfilePhase,
  VpnProfileView,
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
      return gt`The profile points to files outside it (${{ directive: reason.directive }}). Use a profile with the certificates inside the file.`;
    case "runs-commands":
      return gt`The profile runs commands on this computer (${{ directive: reason.directive }}). For safety, Ahrena Code does not import profiles like this.`;
    case "duplicate":
      return gt`A profile named ${{ name: reason.name }} already exists.`;
  }
}

function CredentialsDialog({
  profile,
  initialUsername,
  onSubmit,
  onCancel,
}: {
  readonly profile: VpnProfileView;
  readonly initialUsername: string;
  readonly onSubmit: (credentials: VpnCredentials) => void;
  readonly onCancel: () => void;
}): ReactElement {
  const gt = useGT();
  const formId = useId();
  const [username, setUsername] = useState(initialUsername);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const ready =
    username.trim() !== "" && password !== "" && (!profile.needsVerificationCode || code !== "");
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
                username: username.trim(),
                password,
                verificationCode: profile.needsVerificationCode ? code : null,
              });
            }}
          >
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
            <div className="grid gap-1.5">
              <Label htmlFor={`${formId}-password`}>
                <T>Password</T>
              </Label>
              <Input
                id={`${formId}-password`}
                type="password"
                autoComplete="off"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
            </div>
            {profile.needsVerificationCode ? (
              <div className="grid gap-1.5">
                <Label htmlFor={`${formId}-code`}>
                  <T>Verification code</T>
                </Label>
                <Input
                  id={`${formId}-code`}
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
  onRetry,
}: {
  readonly profile: VpnProfileView;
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
      description: gt`After ${{ max: profile.maxAttempts }} attempts the VPN server did not answer. Check your internet and try again. If it keeps happening, ask whoever runs the VPN.`,
      action: gt`Try again`,
    },
    "credentials-refused": {
      title: gt`Username, password or code refused`,
      description: gt`The VPN server did not accept the credentials. Check them and try again. The verification code is valid for only a few seconds.`,
      action: gt`Enter credentials`,
    },
    "server-unreachable": {
      title: gt`Could not reach the VPN server`,
      description: gt`Check your internet connection and the server address in the profile, then try again.`,
      action: gt`Try again`,
    },
    "engine-failed": {
      title: gt`The VPN engine did not start`,
      description: gt`Restart Ahrena Code and try again. If it keeps happening, open Diagnostics.`,
      action: gt`Try again`,
    },
  }[profile.error];
  return (
    <Alert variant="error">
      <CircleAlertIcon />
      <AlertTitle>{copy.title}</AlertTitle>
      <AlertDescription>{copy.description}</AlertDescription>
      <AlertAction>
        <Button size="sm" variant="outline" onClick={onRetry}>
          {copy.action}
        </Button>
      </AlertAction>
    </Alert>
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

function ProfileRow({
  profile,
  others,
  helperPending,
  showHelperAlert,
  actions,
  onStartConnect,
  onAskRemove,
}: {
  readonly profile: VpnProfileView;
  readonly others: readonly VpnProfileView[];
  readonly helperPending: boolean;
  readonly showHelperAlert: boolean;
  readonly actions: VpnSectionActions;
  readonly onStartConnect: (profile: VpnProfileView) => void;
  readonly onAskRemove: (profile: VpnProfileView) => void;
}): ReactElement {
  const gt = useGT();
  const busyOther = others.find((other) => BUSY_PHASES.includes(other.phase));
  const connectReason = helperPending
    ? gt`Approve the network helper in System Settings first.`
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
        return profile.connected
          ? gt`IP ${{ ip: profile.connected.ip }} · connected since ${{ time: profile.connected.sinceTime }} (${{ duration: profile.connected.sinceSpan }} ago)`
          : "";
      case "reconnecting":
        return profile.reconnecting
          ? gt`The connection dropped at ${{ time: profile.reconnecting.droppedAtTime }}. Reconnecting on its own (attempt ${{ attempt: profile.reconnecting.attempt }} of ${{ max: profile.maxAttempts }}).`
          : "";
      case "disconnecting":
        return "";
      case "idle":
      case "error":
        return gt`${{ file: profile.file }} · imported on ${{ date: profile.importedOn }}`;
    }
  })();
  let control: ReactNode = null;
  if (profile.phase === "idle" || profile.phase === "error") {
    const label =
      profile.phase === "error" && profile.error === "credentials-refused" ? null : gt`Connect`;
    control =
      profile.phase === "idle" && label !== null ? (
        <DisabledReason reason={connectReason}>
          <Button
            size="sm"
            variant="outline"
            disabled={connectReason !== null}
            onClick={() => onStartConnect(profile)}
          >
            {label}
          </Button>
        </DisabledReason>
      ) : null;
  } else if (profile.phase === "connecting" || profile.phase === "waiting-for-browser") {
    control = (
      <Button size="sm" variant="outline" onClick={() => actions.onCancel(profile.name)}>
        <T>Cancel</T>
      </Button>
    );
  } else if (profile.phase === "connected" || profile.phase === "reconnecting") {
    control = (
      <Button size="sm" variant="outline" onClick={() => actions.onDisconnect(profile.name)}>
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
      {showHelperAlert ? <HelperAlert actions={actions} /> : null}
      <ProfileAlert profile={profile} onRetry={() => onStartConnect(profile)} />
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
  const [promptFor, setPromptFor] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [usernames, setUsernames] = useState<Readonly<Record<string, string>>>({});
  const promptProfile = view.profiles.find((profile) => profile.name === promptFor) ?? null;
  const importing = view.importing !== null;
  const listed = view.profiles.length > 0;
  const showHeaderImport =
    view.platform === "supported" && (listed || importing || view.invalidImport !== null);
  const startConnect = (profile: VpnProfileView) => {
    if (profile.needsCredentials) {
      setPromptFor(profile.name);
      return;
    }
    actions.onConnect({ profileName: profile.name, credentials: null });
  };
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
      {view.platform === "supported" && !listed && !importing && view.invalidImport === null ? (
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
          description={gt`Reading ${{ file: view.importing.file }} and checking its directives…`}
          control={<Spinner />}
        />
      ) : null}
      {view.invalidImport ? (
        <SettingsRow title={gt`Could not import the profile`}>
          <Alert variant="error">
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
          </Alert>
        </SettingsRow>
      ) : null}
      {view.platform === "supported"
        ? view.profiles.map((profile, index) => (
            <ProfileRow
              key={profile.name}
              profile={profile}
              others={view.profiles.filter((other) => other !== profile)}
              helperPending={view.helper === "pending"}
              showHelperAlert={view.helper === "pending" && index === 0}
              actions={actions}
              onStartConnect={startConnect}
              onAskRemove={(target) => setRemoving(target.name)}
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
                      <SelectItem key={profile.name} value={profile.name}>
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
      {promptProfile ? (
        <CredentialsDialog
          key={promptProfile.name}
          profile={promptProfile}
          initialUsername={usernames[promptProfile.name] ?? ""}
          onCancel={() => setPromptFor(null)}
          onSubmit={(credentials) => {
            setUsernames({ ...usernames, [promptProfile.name]: credentials.username });
            setPromptFor(null);
            actions.onConnect({ profileName: promptProfile.name, credentials });
          }}
        />
      ) : null}
      <ConfirmConnectionDialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
        title={gt`Remove profile ${{ name: removing ?? "" }}?`}
        description={gt`The profile and its environment links leave this computer. The original .ovpn file is not deleted.`}
        cancelLabel={gt`Cancel`}
        confirmLabel={gt`Remove profile`}
        onConfirm={() => {
          if (removing !== null) actions.onRemoveProfile(removing);
        }}
      />
    </SettingsSection>
  );
}
