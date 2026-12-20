import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import { msg } from "gt-i18n";
import * as ElectronShell from "../electron/ElectronShell.ts";
import { m } from "../i18n/messages.ts";
import { VpnFederatedSignIn, VpnFederatedSignInError } from "./VpnPorts.ts";
import type { VpnFederatedSignInFailure } from "./VpnPorts.ts";
import { listen, LOOPBACK_HOST } from "./VpnSamlListener.ts";
import { readIdpUrl } from "./VpnSamlRequest.ts";

/** Where AWS Client VPN sends the answer: its clients listen here, so the address cannot move. */
export const SIGN_IN_ENDPOINT = { host: LOOPBACK_HOST, port: 35001 } as const;
/** How long the person has to sign in before the connection is given up. */
export const SIGN_IN_TIMEOUT = "3 minutes";
/** The helper takes no longer a second answer; one past it is refused here. */
export const MAX_ENCODED_ANSWER_LENGTH = 16 * 1024;

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

// What the browser shows once the answer is in. It is built from the catalog alone, never from the
// request, and it does not say the VPN is up: the connection finishes in the app.
const replyPage = () => {
  const title = escapeHtml(m(msg("Sign-in received")));
  const body = escapeHtml(m(msg("You can return to the app now. The VPN connects from there.")));
  return `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body><h1>${title}</h1><p>${body}</p></body></html>`;
};

export interface BrowserSignInOptions {
  readonly port: number;
  /** How long a silent connection to the listener lives; tests shorten it. */
  readonly idleMillis?: number;
}

const fail = (reason: VpnFederatedSignInFailure) => new VpnFederatedSignInError({ reason });

export const makeLayer = (
  options: BrowserSignInOptions,
): Layer.Layer<VpnFederatedSignIn, never, ElectronShell.ElectronShell> =>
  Layer.effect(
    VpnFederatedSignIn,
    Effect.gen(function* () {
      const shell = yield* ElectronShell.ElectronShell;

      const signIn = Effect.fn("VpnBrowserSignIn.signIn")(function* (
        challenge: Redacted.Redacted<string> | null,
      ) {
        const pending = challenge === null ? Option.none() : readIdpUrl(Redacted.value(challenge));
        if (Option.isNone(pending)) return yield* fail("unavailable");
        const { url, requestId, relayState } = pending.value;
        // The listener is up before the browser opens, so the answer can never arrive too early.
        const listener = yield* listen({
          ...options,
          expected: { requestId, relayState },
          page: replyPage(),
        }).pipe(
          Effect.mapError((error) =>
            fail(error.reason === "port-busy" ? "port_busy" : "unavailable"),
          ),
        );
        // Opening the browser and waiting for the answer share one deadline. The opener's promise
        // cannot be cancelled, so it runs apart: a call that never settles holds nothing but itself,
        // and an answer that comes before it settles still completes the sign-in.
        const opened = Deferred.makeUnsafe<boolean>();
        yield* shell.openExternal(url).pipe(
          Effect.catchCause(() => Effect.succeed(false)),
          Effect.flatMap((ok) => Deferred.succeed(opened, ok)),
          Effect.forkDetach,
        );
        const refusedToOpen = Deferred.await(opened).pipe(
          Effect.flatMap((ok) => (ok ? Effect.never : Effect.succeedNone)),
        );
        const outcome = yield* Effect.race(listener.answer.pipe(Effect.asSome), refusedToOpen).pipe(
          Effect.timeoutOption(SIGN_IN_TIMEOUT),
        );
        if (Option.isNone(outcome)) return yield* fail("timed_out");
        if (Option.isNone(outcome.value)) return yield* fail("unavailable");
        const answer = outcome.value.value;
        if (Redacted.value(answer).length > MAX_ENCODED_ANSWER_LENGTH)
          return yield* fail("refused");
        return answer;
      });

      return VpnFederatedSignIn.of({
        run: Effect.fn("VpnBrowserSignIn.run")(function* ({ challenge }) {
          return yield* Effect.scoped(signIn(challenge)).pipe(
            Effect.tapError((error) =>
              Effect.logWarning("The VPN browser sign-in ended.", { reason: error.reason }),
            ),
          );
        }),
      });
    }),
  );

export const layer = makeLayer({ port: SIGN_IN_ENDPOINT.port });
