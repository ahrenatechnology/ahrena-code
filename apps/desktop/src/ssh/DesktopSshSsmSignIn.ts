import type { DesktopAwsState, DesktopSshEnvironmentTarget } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import type * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import { msg } from "gt-i18n";

import type { DesktopAwsCloud } from "../cloud/DesktopAwsCloud.ts";
import { endOf, signInAndWait } from "../connections/ssm/SsmCloudLink.ts";
import { knownNames, sessionFor } from "../connections/ssm/SsmMachines.ts";
import { detectSsmHosts } from "../connections/ssm/SsmSshDetect.ts";
import { readSshConfigTree } from "../connections/ssm/SsmSshConfigTree.ts";
import type * as ElectronDialog from "../electron/ElectronDialog.ts";
import { m } from "../i18n/messages.ts";

/** The AWS session behind a host's ProxyCommand is over and the person did not sign in again. */
export class DesktopSshAwsSessionExpiredError extends Schema.TaggedError<DesktopSshAwsSessionExpiredError>()(
  "DesktopSshAwsSessionExpiredError",
  {
    profile: Schema.String,
    message: Schema.String,
  },
) {}

export interface SsmSignInDeps {
  readonly home: string;
  readonly cloud: DesktopAwsCloud["Service"];
  /** The cloud's published states, which the sign-in waits on. */
  readonly states: PubSub.PubSub<DesktopAwsState>;
  readonly dialog: ElectronDialog.ElectronDialog["Service"];
}

/**
 * Before ssh runs for a host whose ProxyCommand opens an SSM session, makes sure the AWS session of
 * that command's profile is signed in. ssh gives up after its connect timeout while the command
 * waits on a browser sign-in, so the app signs in first, with the sign-in its SSM machines use.
 * A host that is not SSM-proxied, or whose profile the app does not know, is left to ssh.
 */
export const makeEnsureSsmSignIn = (deps: SsmSignInDeps) => {
  const wantsSignIn = (profile: string) =>
    deps.dialog
      .showMessageBox({
        type: "warning",
        title: m(msg("AWS sign-in needed")),
        message: m(msg`Your AWS session for profile ${{ profile }} has expired.`),
        detail: m(msg("Sign in to connect this environment.")),
        buttons: [m(msg("Sign in")), m(msg("Cancel"))],
        defaultId: 0,
        cancelId: 1,
        noLink: true,
      })
      .pipe(
        Effect.map((answer) => answer.response === 0),
        Effect.catchCause(() =>
          Effect.logWarning("The AWS sign-in dialog failed.", {
            operation: "desktop.ssh.ensureSsmSignIn",
          }).pipe(Effect.as(false)),
        ),
      );

  return Effect.fn("desktop.ssh.ensureSsmSignIn")(function* (target: DesktopSshEnvironmentTarget) {
    const known = yield* deps.cloud.getState;
    if (known.sessions.length === 0) return;
    const tree = yield* readSshConfigTree(deps.home);
    if (tree.status !== "ok") return;
    const host = detectSsmHosts(tree.text, knownNames(known)).find((candidate) =>
      candidate.aliases.includes(target.alias),
    );
    if (host === undefined || host.profile === null) return;
    const profile = host.profile;
    // The cloud probes a session at most every five minutes; a session that ended since needs a fresh look.
    const fresh = yield* deps.cloud.control({ action: "import" });
    const sessionId = sessionFor(fresh, profile);
    if (sessionId === null || endOf(fresh, sessionId) === null) return;
    while ((yield* signInAndWait(deps.cloud, deps.states, sessionId)) !== "valid") {
      if (!(yield* wantsSignIn(profile))) {
        return yield* new DesktopSshAwsSessionExpiredError({
          profile,
          message: m(
            msg`Your AWS session for profile ${{ profile }} has expired. Sign in again to connect.`,
          ),
        });
      }
    }
  });
};
