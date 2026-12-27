import type {
  DesktopAwsState,
  DesktopSsmConnectionView,
  DesktopSsmMachineView,
  DesktopSsmState,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { msg } from "gt-i18n";
import { m } from "../../i18n/messages.ts";

export interface SsmTrayLine {
  readonly label: string;
  readonly enabled: false;
}

const MINUTE = 60_000;

/** "less than 1 min", "14 min", "9 h 50 min", "2 d 3 h". */
export const span = (milliseconds: number): string => {
  const minutes = Math.floor(Math.max(0, milliseconds) / MINUTE);
  if (minutes < 1) return m(msg("less than 1 min"));
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const rest = minutes % 60;
  if (days > 0) return `${days} d ${hours} h`;
  if (hours > 0) return `${hours} h ${rest} min`;
  return `${rest} min`;
};

/** A holder name as the menu shows it: never longer than 40 characters. */
export const short = (name: string): string => (name.length > 40 ? `${name.slice(0, 40)}…` : name);

const epoch = (iso: string): number => DateTime.toEpochMillis(DateTime.makeUnsafe(iso));

const clock = (iso: string): string =>
  DateTime.formatLocal(DateTime.makeUnsafe(iso), {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });

/** What a line needs of a saved connection or of a machine. */
type TrayView = Pick<
  DesktopSsmConnectionView,
  "state" | "since" | "ports" | "lastError" | "job"
> & {
  /** `null` for a machine no AWS session is linked to. */
  readonly cloud: DesktopSsmMachineView["cloud"];
  readonly label: string;
  readonly tunnel: DesktopSsmConnectionView["tunnel"];
  /** A machine's own port, the only one that speaks for it; absent for a saved connection. */
  readonly ownPort?: number | null;
};

const progress = (view: TrayView): string | null => {
  const job = view.job;
  if (job === null || job.state !== "running") return null;
  if (job.step === "login") return m(msg("Signing in to AWS · waiting for the browser"));
  if (job.step === "stop") return m(msg("Stopping the tunnel"));
  if (job.step === "read") return m(msg("Reading the connection"));
  return m(msg("Starting the tunnel"));
};

const status = (view: TrayView, now: number): string => {
  const working = progress(view);
  if (working !== null) return working;
  // A tunnel whose process lives is up for the person even when its far side is silent, unless
  // its session ended: then the desktop is already stopping it.
  const upSince =
    view.state === "up"
      ? view.since
      : view.tunnel !== null && !view.tunnel.ended
        ? view.tunnel.since
        : null;
  if (upSince !== null) {
    const uptime = span(now - epoch(upSince));
    return view.ports.length === 1
      ? m(msg`Tunnel up for ${{ span: uptime }} · 1 port`)
      : m(msg`Tunnel up for ${{ span: uptime }} · ${{ count: String(view.ports.length) }} ports`);
  }
  if (view.state === "stopped") return m(msg("Stopped by you"));
  if (view.state === "starting") return m(msg("Starting the tunnel"));
  if (view.state === "stopping") return m(msg("Stopping the tunnel"));
  if (view.since !== null) return m(msg`No connection since ${{ time: clock(view.since) }}`);
  return m(msg("No connection"));
};

/** The card's rule: the session's cached end once passed, else the passed time the drop names. */
const expiredLogin = (
  view: TrayView,
  sessions: DesktopAwsState["sessions"],
  now: number,
): string => {
  // The link drops a passed end while the AWS state still reads the session as valid.
  const session = sessions.find((candidate) => candidate.id === view.cloud?.sessionId);
  const cachedEnd = session === undefined ? view.cloud?.expiresAt : session.expiresAt;
  const at = [cachedEnd, view.lastError?.session?.expiredAt].find(
    (iso): iso is string => iso != null && epoch(iso) <= now,
  );
  return at === undefined
    ? m(msg("AWS login expired"))
    : m(msg`AWS login expired at ${{ time: clock(at) }}`);
};

const reason = (
  view: TrayView,
  sessions: DesktopAwsState["sessions"],
  now: number,
): string | null => {
  const error = view.lastError;
  if (view.tunnel?.stopFailed === true) return m(msg("The tunnel did not stop in time"));
  if (view.state === "up") {
    const silent = view.ports.some(
      (port) =>
        port.probe === "unanswered" &&
        (view.ownPort === undefined || port.localPort === view.ownPort),
    );
    return silent ? m(msg("Tunnel up, the far side is not answering")) : null;
  }
  if (error === null || view.state === "stopped") return null;
  switch (error.reason) {
    case "sso-expired":
      return expiredLogin(view, sessions, now);
    case "port-busy":
      return error.holder === null
        ? m(msg("Port busy on this Mac"))
        : m(msg`Port busy on this Mac by ${{ holder: short(error.holder) }}`);
    case "core-not-answering":
      return m(msg("Tunnel up, the far side is not answering"));
    case "ssm-agent-offline":
      return m(msg`Tunnel down: SSM agent of ${{ name: short(view.label) }} is offline`);
    case "host-unknown":
      return m(msg("Tunnel down: host unknown in ~/.ssh/config"));
    case "key-refused":
      return m(msg("Tunnel down: SSH key refused"));
    case "proxy-command-failed":
      return m(msg("Tunnel down: the SSH ProxyCommand failed"));
    case "exit-code":
      return error.exitCode === null
        ? m(msg("Tunnel down: the start command did not finish"))
        : m(msg`Tunnel down: the command exited with code ${{ code: String(error.exitCode) }}`);
  }
};

/**
 * One disabled line per connection and machine and, when it has a reason, one more beneath it. The
 * tray only reads: starting or stopping a tunnel needs the window.
 */
export const ssmTrayLines = (
  state: DesktopSsmState,
  now: number,
  sessions: DesktopAwsState["sessions"] = [],
): SsmTrayLine[] => {
  if (state.status === "disabled") return [];
  const views: ReadonlyArray<TrayView> = [
    ...state.connections.map((view) => ({ ...view, label: view.config.label })),
    ...(state.machines ?? []).map((view) => ({ ...view, tunnel: null, ownPort: view.port })),
  ];
  return views.slice(0, 20).flatMap((view) => {
    const why = reason(view, sessions, now);
    const head: SsmTrayLine = {
      label: `${short(view.label)}: ${status(view, now)}`,
      enabled: false,
    };
    return why === null ? [head] : [head, { label: `  ${why}`, enabled: false }];
  });
};
