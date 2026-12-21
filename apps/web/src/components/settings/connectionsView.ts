/**
 * View models of the Connections sections: the props the presentational components take.
 * Nothing here imports a contract; the state layer maps the desktop contracts into these types
 * and owns the clock, so times and spans arrive already formatted.
 */

export type VpnProfilePhase =
  | "idle"
  | "connecting"
  | "waiting-for-browser"
  | "connected"
  | "reconnecting"
  | "disconnecting"
  | "error";

export type VpnErrorCause =
  | "credentials-refused"
  | "invalid-profile"
  | "engine-failed"
  | "connection-lost";

/** What the engine is waiting for; the credentials dialog draws its fields from it. */
export interface VpnPromptView {
  readonly kind: "auth" | "private_key" | "dynamic_challenge";
  /** The server's own text, shown as plain text. */
  readonly challenge: string | null;
  /** Whether the code is typed visibly. */
  readonly echo: boolean;
}

export interface VpnProfileView {
  readonly id: string;
  readonly name: string;
  readonly file: string;
  readonly importedOn: string;
  readonly phase: VpnProfilePhase;
  /** Set while the engine waits for an answer; the row then reads as connecting. */
  readonly prompt: VpnPromptView | null;
  /** An answer is on its way to the desktop. */
  readonly answering: boolean;
  readonly connected: {
    /** `null` when the address could not be read. */
    readonly ip: string | null;
    readonly sinceTime: string;
    readonly sinceSpan: string;
  } | null;
  readonly reconnecting: {
    readonly droppedAtTime: string;
  } | null;
  readonly error: VpnErrorCause | null;
  /** A federated sign-in ended without a connection; the row is idle again. */
  readonly browserSignInNotFinished: boolean;
  /** The user name of the attempt that credentials were refused for, kept for the retry only. */
  readonly previousUsername: string | null;
}

export type VpnInvalidReason =
  | { readonly kind: "no-server" }
  | { readonly kind: "not-a-profile" }
  | { readonly kind: "too-large" }
  | { readonly kind: "external-files"; readonly directive: string | null }
  | { readonly kind: "runs-commands"; readonly directive: string | null }
  | { readonly kind: "unsupported-directive"; readonly directive: string | null }
  | { readonly kind: "duplicate"; readonly name: string | null }
  | { readonly kind: "too-many-profiles"; readonly max: number }
  | { readonly kind: "storage-unavailable" };

export interface VpnEnvironmentLinkView {
  readonly environmentId: string;
  readonly label: string;
  readonly profileName: string | null;
}

export interface VpnSectionView {
  readonly platform: "supported" | "unsupported";
  /** `pending` only while macOS has not approved the helper; any other status leaves Connect enabled. */
  readonly helper: "approved" | "pending";
  readonly profiles: readonly VpnProfileView[];
  readonly environments: readonly VpnEnvironmentLinkView[];
  /** The file picker the desktop opened is waiting for the person. */
  readonly importing: boolean;
  readonly invalidImport: {
    readonly file: string;
    readonly reason: VpnInvalidReason;
  } | null;
  /** The first read of the desktop failed: the section shows one row and a way to read again. */
  readonly unreadable: boolean;
}

export interface VpnAnswer {
  readonly username?: string;
  readonly password?: string;
  readonly challengeResponse?: string;
}

export interface VpnSectionActions {
  readonly onImportProfile: () => void;
  readonly onConnect: (profileId: string) => void;
  readonly onAnswer: (profileId: string, answer: VpnAnswer) => void;
  /** Cancels a connection that has not finished, and closes the credentials dialog. */
  readonly onCancel: (profileId: string) => void;
  readonly onDisconnect: (profileId: string) => void;
  readonly onRemoveProfile: (profileId: string) => void;
  readonly onOpenSystemSettings: () => void;
  readonly onCheckHelperAgain: () => void;
  readonly onLinkEnvironment: (environmentId: string, profileName: string | null) => void;
  /** Reads the desktop's state again after the first read failed. */
  readonly onReadAgain: () => void;
}

export interface AwsAccountOption {
  readonly id: string;
  readonly name: string;
}

export type AwsSignInErrorCause =
  | "code-expired"
  | "denied"
  | "network"
  | "url-or-region-refused"
  /** The desktop reports that the sign-in failed without saying why. */
  | "failed";

export type AwsSessionState =
  | { readonly kind: "no-session" }
  | {
      readonly kind: "signing-in";
      readonly userCode: string;
      /** Remaining time of the code as `m:ss`. */
      readonly codeRemaining: string;
    }
  | {
      readonly kind: "choosing";
      /** `null` while AWS is still listing. */
      readonly accounts: readonly AwsAccountOption[] | null;
      readonly roles: readonly string[] | null;
      readonly selectedAccountId: string | null;
    }
  | {
      readonly kind: "valid";
      readonly expiresAtTime: string;
      readonly expiresIn: string;
    }
  | { readonly kind: "expired"; readonly expiredAtTime: string }
  /** State 14c: signed in, but the OS could not store the sign-in; it lasts until the app quits. */
  | {
      readonly kind: "not-saved";
      readonly expiresAtTime: string;
      readonly expiresIn: string;
    }
  | { readonly kind: "error"; readonly cause: AwsSignInErrorCause };

export interface AwsSessionView {
  readonly name: string;
  readonly startUrl: string;
  readonly region: string;
  readonly state: AwsSessionState;
  /** The account and role in use; `null` before a first sign-in and after a sign-out. */
  readonly account: { readonly name: string; readonly role: string } | null;
  /** SSM tunnels opened with this session that are open now. */
  readonly openTunnels: number;
}

/** An `sso-session` found in `~/.aws/config` (State 14b). */
export interface AwsImportableSessionView {
  readonly name: string;
  readonly region: string;
}

export interface AwsSectionView {
  readonly sessions: readonly AwsSessionView[];
  readonly regions: readonly string[];
  readonly importable: readonly AwsImportableSessionView[];
}

export interface AwsSectionActions {
  readonly onAddSession: (input: { readonly startUrl: string; readonly region: string }) => void;
  readonly onImportFromConfig: () => void;
  readonly onSignIn: (sessionName: string) => void;
  readonly onCancelSignIn: (sessionName: string) => void;
  readonly onOpenBrowser: (sessionName: string) => void;
  readonly onCopyCode: (code: string) => void;
  readonly onSelectAccount: (sessionName: string, accountId: string) => void;
  readonly onChooseAccountAndRole: (input: {
    readonly sessionName: string;
    readonly accountId: string;
    readonly role: string;
  }) => void;
  readonly onChangeAccountOrRole: (sessionName: string) => void;
  readonly onSignOut: (sessionName: string) => void;
  readonly onRemoveSession: (sessionName: string) => void;
}

export type SsmState = "up" | "down" | "failing" | "starting" | "stopping" | "stopped";
export type SsmKind = "ssh-over-ssm" | "port-forward";
export type SsmPortState = "responding" | "nothing-listening" | "busy" | "outside-tunnel";

export type SsmSessionCell =
  | { readonly state: "valid"; readonly name: string; readonly expiresAtTime: string }
  | { readonly state: "expiring"; readonly name: string; readonly span: string }
  | {
      readonly state: "expired";
      readonly name: string;
      /** `null` when the session does not say when it expired. */
      readonly expired: { readonly atTime: string; readonly span: string } | null;
    }
  | { readonly state: "none" | "error"; readonly name: string }
  | { readonly state: "removed"; readonly name: string };

export interface SsmPortView {
  /** `null` until a forwarded port's tunnel is up: the Mac side takes a free port each time. */
  readonly localPort: number | null;
  readonly remotePort: number;
  readonly label: string | null;
  readonly state: SsmPortState;
}

/** The closed reason list, picked by the state layer (first that applies wins). */
export type SsmReason =
  | {
      readonly kind: "sso-expired";
      /** The times are absent when the reason comes from a run's record. */
      readonly times: {
        readonly session: string;
        readonly expiredAtTime: string;
        readonly expiredSpan: string;
        readonly droppedAtTime: string;
      } | null;
      readonly fromRecord: boolean;
    }
  | { readonly kind: "port-busy"; readonly port: number; readonly process: string }
  | { readonly kind: "port-busy-record" }
  | { readonly kind: "agent-offline" }
  | { readonly kind: "host-unknown" }
  | { readonly kind: "key-refused" }
  | { readonly kind: "core-not-answering" }
  | { readonly kind: "exit-code"; readonly code: number | null };

export type SsmJobStep = "login" | "start" | "stop" | "read";

export interface SsmJobView {
  readonly step: SsmJobStep;
  /** `m:ss` of the running step, and the step's limit when the desktop sets one. */
  readonly elapsed: string;
  readonly limit: string | null;
  /** The main action of sign-in and start: the start follows the sign-in. */
  readonly thenStart: boolean;
}

export interface SsmSavedForward {
  readonly localPort: number;
  readonly remotePort: number;
  readonly label: string | null;
}

export interface SsmConnectionView {
  readonly id: string;
  /**
   * `saved` is a connection the person configured here. `machine` is read-only, from
   * `~/.ahrena-console/machines.json` or `~/.ssh/config`: it is never edited or removed here.
   */
  readonly origin: "saved" | "machine";
  readonly name: string;
  readonly kind: SsmKind;
  readonly state: SsmState;
  /** `since` of the down state (`03:11`), the stop (`19:02`) or null. */
  readonly sinceTime: string | null;
  /** How long the tunnel process has been up (`9 h 50 min`); null when none lives. */
  readonly upSpan: string | null;
  /** A tunnel process lives, whatever its ports answer: a `down` card can still hold one. */
  readonly tunnelRunning: boolean;
  /** The desktop is closing the process because its AWS session ended: the tunnel is down already. */
  readonly tunnelEnded: boolean;
  /** A stop ran out of its time and the process still lives. */
  readonly stopNotFinished: boolean;
  readonly session: SsmSessionCell;
  /** What the tunnel forwards now: while it is up, the ports it started with. */
  readonly ports: readonly SsmPortView[];
  /** What is saved, which the edit form and its conflict check read; `ports` may be older. */
  readonly saved: {
    readonly forwards: readonly SsmSavedForward[];
    /** The one port a `port-forward` reaches on the machine; null for `ssh-over-ssm`. */
    readonly remotePort: number | null;
  };
  /** `null` when no probe has read the ports yet. */
  readonly portsRead: { readonly responding: number; readonly total: number } | null;
  readonly reason: SsmReason | null;
  readonly job: SsmJobView | null;
  /** State 26b: the sign-in the main action started, shown inside the card. */
  readonly signIn: { readonly sessionName: string; readonly state: AwsSessionState } | null;
  /** The login of a main action ended without finishing (State 26b). */
  readonly signInNotFinished: boolean;
  /** What the desktop lets the person do now, narrowed by the wireframe's table of actions. */
  readonly actions: {
    readonly start: boolean;
    readonly stop: boolean;
    readonly reconnect: boolean;
    readonly loginAndStart: boolean;
  };
  /** State 38: the line to paste, shown until dismissed. */
  readonly proxyCommandLine: string | null;
  readonly machine: string;
  readonly region: string;
  readonly user: string | null;
  /** Kept as it is on save: the form has no field for it. */
  readonly identityFile: string | null;
}

export interface SsmImportHost {
  readonly alias: string;
  readonly hostname: string;
  readonly user: string | null;
  readonly forwards: readonly { readonly localPort: number; readonly remotePort: number }[];
  /** LocalForward lines the desktop could not read, counted for the host. */
  readonly skippedForwards: number;
  readonly identityFile: string | null;
}

export type SsmImportPanel =
  | { readonly status: "hosts"; readonly hosts: readonly SsmImportHost[] }
  | { readonly status: "reading" | "no-file" | "unreadable" | "no-usable-host" };

export interface SsmAwsSessionOption {
  readonly name: string;
  readonly region: string;
  readonly expired: boolean;
  /** Signed in with credentials that have not run out by the clock: the machines can be searched. */
  readonly live: boolean;
}

export interface SsmMachineChoice {
  readonly id: string;
  readonly name: string | null;
  readonly platform: string | null;
}

/** What a search for machines came back with; a failure carries the reason, never AWS's text. */
export type SsmMachineSearchView =
  | {
      readonly status: "found";
      readonly machines: readonly SsmMachineChoice[];
      readonly truncated: boolean;
    }
  | { readonly status: "none" }
  | {
      readonly status: "failed";
      readonly reason: "expired" | "denied" | "timed-out" | "failed";
    };

export interface SsmConnectionDraft {
  readonly name: string;
  readonly kind: SsmKind;
  readonly session: string;
  readonly region: string;
  readonly machine: string;
  readonly user: string;
  readonly forwards: readonly {
    readonly localPort: string;
    readonly remotePort: string;
    readonly label: string;
  }[];
  readonly remotePort: string;
  /** Carried from an imported or edited connection; never typed. */
  readonly identityFile: string | null;
}

export interface SsmSectionView {
  readonly connections: readonly SsmConnectionView[];
  /** The machines the desktop read, drawn with the same card as the saved connections. */
  readonly machines: readonly SsmConnectionView[];
  readonly awsSessions: readonly SsmAwsSessionOption[];
  readonly regions: readonly string[];
  /** The desktop build answers machine searches; an older one does not, and typing the id stays. */
  readonly canSearchMachines: boolean;
  readonly importPanel: SsmImportPanel;
  /** The saved connections could not be read: one row with "Try again" replaces the list. */
  readonly unreadable: boolean;
}

export interface SsmSectionActions {
  readonly onStart: (id: string) => void;
  readonly onStop: (id: string) => void;
  readonly onReconnect: (id: string) => void;
  readonly onLoginAndStart: (id: string) => void;
  readonly onSignInOnly: (sessionName: string) => void;
  readonly onCancelJob: (id: string) => void;
  /** Resolves to whether the desktop kept the connection; the form stays open when it did not. */
  readonly onSave: (input: {
    readonly id: string | null;
    readonly draft: SsmConnectionDraft;
    readonly imported: boolean;
  }) => Promise<boolean>;
  readonly onRemove: (id: string) => void;
  readonly onSearchMachines: (input: {
    readonly session: string;
    readonly region: string;
  }) => Promise<SsmMachineSearchView>;
  readonly onReload: () => void;
  readonly onOpenImport: () => void;
  readonly onCopyProxyCommand: (id: string) => void;
  readonly onDismissProxyCommand: (id: string) => void;
  readonly onGoToAws: () => void;
  readonly onSignInActions: AwsSignInPanelActions;
}

/** What the inline sign-in panel (States 15 and 16) calls; the AWS section and the SSM card share it. */
export interface AwsSignInPanelActions {
  readonly onOpenBrowser: (sessionName: string) => void;
  readonly onCopyCode: (code: string) => void;
  readonly onSelectAccount: (sessionName: string, accountId: string) => void;
  readonly onChooseAccountAndRole: (input: {
    readonly sessionName: string;
    readonly accountId: string;
    readonly role: string;
  }) => void;
}
