import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Redacted from "effect/Redacted";
import * as TestClock from "effect/testing/TestClock";
import * as ElectronShell from "../electron/ElectronShell.ts";
import {
  layer,
  makeLayer,
  MAX_ENCODED_ANSWER_LENGTH,
  SIGN_IN_ENDPOINT,
  SIGN_IN_TIMEOUT,
} from "./VpnBrowserSignIn.ts";
import { VpnFederatedSignIn, type VpnFederatedSignInFailure } from "./VpnPorts.ts";
import {
  answerBase64,
  formFor,
  freePort,
  HOST,
  holdPort,
  IDP_URL,
  isFree,
  post,
  RELAY_STATE,
  REQUEST_ID,
  SAML_REQUEST,
  type Reply,
} from "./test/vpnSamlFixtures.ts";

interface Browser {
  readonly opened: string[];
  /** Done when the browser was asked to open the URL. */
  readonly signal: Deferred.Deferred<void>;
  readonly reply: Deferred.Deferred<Reply>;
  readonly shell: Layer.Layer<ElectronShell.ElectronShell>;
}
// A browser that opens the URL and then, when it is told to, posts what the identity provider sends.
const makeBrowser = (
  port: number,
  options: {
    readonly opens?: boolean;
    readonly post?: string | null;
    /** The opener never settles, and cannot be cancelled, as a hung call into the system can be. */
    readonly hangs?: boolean;
  } = {},
): Browser => {
  const opened: string[] = [];
  const reply = Deferred.makeUnsafe<Reply>();
  const signal = Deferred.makeUnsafe<void>();
  const answer = options.post === undefined ? formFor() : options.post;
  // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the browser is the one thing the sign-in must not really open
  const shell = Layer.mock(ElectronShell.ElectronShell, {
    openExternal: (url) =>
      Effect.gen(function* () {
        opened.push(String(url));
        yield* Deferred.succeed(signal, undefined);
        if (answer !== null) yield* Deferred.succeed(reply, yield* post(port, answer));
        if (options.hangs) return yield* Effect.never.pipe(Effect.uninterruptible);
        return options.opens ?? true;
      }),
  });
  return { opened, signal, reply, shell };
};

const runWith = (port: number, browser: Browser, challenge: string | null = IDP_URL) =>
  Effect.gen(function* () {
    const signIn = yield* VpnFederatedSignIn;
    return yield* signIn.run({
      profileId: "atlas",
      challenge: challenge === null ? null : Redacted.make(challenge),
    });
  }).pipe(Effect.provide(makeLayer({ port }).pipe(Layer.provide(browser.shell))));

const failureOf = <A, E extends { readonly reason: VpnFederatedSignInFailure }>(
  effect: Effect.Effect<A, E>,
) =>
  effect.pipe(
    Effect.flip,
    Effect.map((error) => error.reason),
  );

describe("#447/AC-4 the production sign-in listens on one fixed loopback address", () => {
  it("is 127.0.0.1 on port 35001, the address AWS Client VPN sends the answer to", () => {
    assert.deepStrictEqual(SIGN_IN_ENDPOINT, { host: HOST, port: 35001 });
    assert.isDefined(layer);
    assert.equal(SIGN_IN_TIMEOUT, "3 minutes");
  });
});

describe("#447/AC-1 the browser sign-in", () => {
  it.live("listens before it opens the browser, and returns the answer encoded and redacted", () =>
    Effect.gen(function* () {
      const port = yield* freePort;
      const browser = makeBrowser(port);
      const answer = yield* runWith(port, browser);
      assert.deepStrictEqual(browser.opened, [new URL(IDP_URL).href]);
      assert.equal(Redacted.value(answer), encodeURIComponent(answerBase64()));
      assert.notInclude(String(answer), answerBase64());
      const reply = yield* Deferred.await(browser.reply);
      assert.equal(reply.status, 200);
      assert.include(reply.body, "return to");
      assert.notInclude(reply.body, REQUEST_ID);
      assert.equal(yield* isFree(port), true);
    }),
  );

  it.live("refuses a challenge that is not a sign-in URL before it binds or opens anything", () =>
    Effect.gen(function* () {
      const port = yield* freePort;
      for (const challenge of [
        null,
        "https://portal.example.com/no-request",
        IDP_URL.replace("https:", "http:"),
        "not a url",
      ]) {
        const browser = makeBrowser(port, { post: null });
        assert.equal(yield* failureOf(runWith(port, browser, challenge)), "unavailable");
        assert.deepStrictEqual(browser.opened, []);
      }
    }),
  );

  it.live("ends as port_busy, with the browser never opened, when the port is taken", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const port = yield* freePort;
        yield* holdPort(port);
        const browser = makeBrowser(port, { post: null });
        assert.equal(yield* failureOf(runWith(port, browser)), "port_busy");
        assert.deepStrictEqual(browser.opened, []);
      }),
    ),
  );

  it.live("closes the listener when the browser will not open", () =>
    Effect.gen(function* () {
      const port = yield* freePort;
      const browser = makeBrowser(port, { opens: false, post: null });
      assert.equal(yield* failureOf(runWith(port, browser)), "unavailable");
      assert.equal(yield* isFree(port), true);
    }),
  );

  it.live("keeps waiting after an answer to another request, and then takes the right one", () =>
    Effect.gen(function* () {
      const port = yield* freePort;
      const browser = makeBrowser(port, { post: formFor(0, "another-relay-state") });
      const run = yield* Effect.forkChild(runWith(port, browser));
      assert.equal((yield* Deferred.await(browser.reply)).status, 400);
      assert.equal((yield* post(port, formFor())).status, 200);
      assert.equal(Redacted.value(yield* Fiber.join(run)), encodeURIComponent(answerBase64()));
    }),
  );

  it.live("refuses an answer too long for the helper, and frees the port", () =>
    Effect.gen(function* () {
      const port = yield* freePort;
      const browser = makeBrowser(port, { post: formFor(MAX_ENCODED_ANSWER_LENGTH) });
      assert.equal(yield* failureOf(runWith(port, browser)), "refused");
      assert.equal(yield* isFree(port), true);
    }),
  );

  it.live("frees the port when Cancel interrupts the wait", () =>
    Effect.gen(function* () {
      const port = yield* freePort;
      const browser = makeBrowser(port, { post: null });
      const run = yield* Effect.forkChild(runWith(port, browser));
      yield* Deferred.await(browser.signal);
      assert.equal(yield* isFree(port), false);
      yield* Fiber.interrupt(run);
      assert.equal(yield* isFree(port), true);
    }),
  );
});

describe("#447/AC-5 the wait ends after three minutes", () => {
  it.effect("ends as timed_out and frees the port", () =>
    Effect.gen(function* () {
      const port = yield* freePort;
      const browser = makeBrowser(port, { post: null });
      const run = yield* Effect.forkChild(Effect.flip(runWith(port, browser)));
      yield* Deferred.await(browser.signal);
      yield* Effect.yieldNow;
      yield* Effect.yieldNow;
      yield* TestClock.adjust(SIGN_IN_TIMEOUT);
      const error = yield* Fiber.join(run);
      assert.equal(error.reason, "timed_out");
      assert.equal(yield* isFree(port), true);
    }),
  );
});

describe("#447/AC-5 a browser that never answers the call to open it", () => {
  it.effect("ends as timed_out under the same three minutes, and frees the port", () =>
    Effect.gen(function* () {
      const port = yield* freePort;
      const browser = makeBrowser(port, { post: null, hangs: true });
      const run = yield* Effect.forkChild(Effect.flip(runWith(port, browser)));
      yield* Deferred.await(browser.signal);
      yield* Effect.yieldNow;
      yield* Effect.yieldNow;
      yield* TestClock.adjust(SIGN_IN_TIMEOUT);
      const error = yield* Fiber.join(run);
      assert.equal(error.reason, "timed_out");
      assert.equal(yield* isFree(port), true);
    }),
  );

  it.live("returns on Cancel, and frees the port", () =>
    Effect.gen(function* () {
      const port = yield* freePort;
      const browser = makeBrowser(port, { post: null, hangs: true });
      const run = yield* Effect.forkChild(runWith(port, browser));
      yield* Deferred.await(browser.signal);
      assert.equal(yield* isFree(port), false);
      yield* Fiber.interrupt(run);
      assert.equal(yield* isFree(port), true);
    }),
  );

  it.live("takes the answer that arrives before the opener has settled", () =>
    Effect.gen(function* () {
      const port = yield* freePort;
      const browser = makeBrowser(port, { hangs: true });
      const answer = yield* runWith(port, browser);
      assert.equal(Redacted.value(answer), encodeURIComponent(answerBase64()));
      assert.equal(yield* isFree(port), true);
    }),
  );
});

describe("#447/AC-3 the sign-in keeps its secrets out of logs and errors", () => {
  it.live("writes none of the URL, the relay state, the request or the answer anywhere", () => {
    const logged: string[] = [];
    const logger = Logger.make(({ message }) => {
      logged.push(JSON.stringify(message));
    });
    return Effect.gen(function* () {
      const failures: string[] = [];
      for (const post of [null, formFor(MAX_ENCODED_ANSWER_LENGTH), formFor()]) {
        const port = yield* freePort;
        const browser = makeBrowser(port, { post, opens: post !== null });
        const exit = yield* Effect.exit(runWith(port, browser));
        failures.push(JSON.stringify(exit), String(exit));
      }
      const everything = [...logged, ...failures].join("\n");
      for (const secret of [
        "portal.sso.example.com",
        SAML_REQUEST,
        encodeURIComponent(SAML_REQUEST),
        RELAY_STATE,
        REQUEST_ID,
        answerBase64(),
        encodeURIComponent(answerBase64()),
      ]) {
        assert.notInclude(everything, secret);
      }
    }).pipe(Effect.provide(Logger.layer([logger], { mergeWithExisting: false })));
  });
});
