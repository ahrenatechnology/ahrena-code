import { assert, describe, it } from "@effect/vitest";
import { DESKTOP_VPN_MAX_PROFILES } from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Logger from "effect/Logger";
import * as Redacted from "effect/Redacted";
import { TestClock } from "effect/testing";
import type { AwsVpnClientCandidate } from "./AwsVpnClientProfiles.ts";
import { VALID_PROFILE, makeDetectorHold, storedProfile } from "./test/vpnFakes.ts";
import { makeProfilesFixture, type ProfilesFixture } from "./test/vpnUnitFixtures.ts";

const WITH_SECRETS = storedProfile({
  credentials: "stored",
  secrets: { username: Redacted.make("alice-for-test"), password: Redacted.make("p4ss-for-test") },
});

const reveal = (value: Redacted.Redacted<string> | undefined) =>
  value === undefined ? "" : Redacted.value(value);

// The person picks the file in the main process, so the fake picker holds it before the import.
const importAtlas = (fixture: ProfilesFixture, content = VALID_PROFILE) => {
  fixture.dialogs.file = { _tag: "Picked", fileName: "atlas.ovpn", content };
  return fixture.profiles.importProfile();
};

describe("VpnProfiles import", () => {
  it.effect("keeps a valid profile after the person confirms its servers", () =>
    Effect.gen(function* () {
      const fixture = makeProfilesFixture();
      yield* importAtlas(fixture);
      assert.deepStrictEqual(fixture.dialogs.confirm.asked, [
        { kind: "import", name: "atlas", hosts: ["vpn.example.com"] },
      ]);
      assert.equal(fixture.memory.importRefusal, null);
      assert.equal(fixture.saved.length, 1);
      const kept = fixture.saved[0]?.profiles[0];
      assert.equal(kept?.id, "atlas");
      assert.equal(kept?.hostsConfirmedAt, null);
      assert.equal(kept?.credentials, "ask");
    }),
  );

  it.effect("marks an AWS federated profile as federated", () =>
    Effect.gen(function* () {
      const fixture = makeProfilesFixture();
      yield* importAtlas(fixture, `${VALID_PROFILE}\nauth-federate\nauth-user-pass`);
      const kept = fixture.saved[0]?.profiles[0];
      assert.equal(kept?.federated, true);
      assert.equal(kept?.needsCredentials, false);
    }),
  );

  it.effect("refuses a profile that runs a command and says why, asking and saving nothing", () =>
    Effect.gen(function* () {
      const fixture = makeProfilesFixture();
      yield* importAtlas(fixture, `${VALID_PROFILE}\nup /tmp/evil.sh`);
      assert.deepStrictEqual(fixture.memory.importRefusal, {
        fileName: "atlas.ovpn",
        reason: "runs-commands",
        subject: "up",
      });
      assert.equal(fixture.saved.length, 0);
      assert.equal(fixture.dialogs.confirm.asked.length, 0);
    }),
  );

  it.effect("refuses a second profile with the same name", () =>
    Effect.gen(function* () {
      const fixture = makeProfilesFixture();
      yield* importAtlas(fixture);
      yield* importAtlas(fixture);
      assert.equal(fixture.memory.importRefusal?.reason, "duplicate");
      assert.equal(fixture.saved.length, 1);
    }),
  );

  it.effect("refuses an import the store cannot keep", () =>
    Effect.gen(function* () {
      const fixture = makeProfilesFixture({ saveFails: true });
      yield* importAtlas(fixture);
      assert.equal(fixture.memory.importRefusal?.reason, "storage-unavailable");
      assert.equal(fixture.saved.length, 0);
    }),
  );

  it.effect("saves nothing, and reports no refusal, when the person declines", () =>
    Effect.gen(function* () {
      const fixture = makeProfilesFixture();
      fixture.dialogs.confirm.importProfile = false;
      yield* importAtlas(fixture);
      assert.equal(fixture.memory.importRefusal, null);
      assert.equal(fixture.saved.length, 0);
    }),
  );

  it.effect("does nothing when the person cancels the file picker", () =>
    Effect.gen(function* () {
      const fixture = makeProfilesFixture();
      yield* fixture.profiles.importProfile();
      assert.equal(fixture.memory.importRefusal, null);
      assert.equal(fixture.dialogs.confirm.asked.length, 0);
      assert.equal(fixture.saved.length, 0);
    }),
  );

  it.effect("refuses a file the picker could not read or found too large", () =>
    Effect.gen(function* () {
      const fixture = makeProfilesFixture();
      fixture.dialogs.file = { _tag: "TooLarge", fileName: "big.ovpn" };
      yield* fixture.profiles.importProfile();
      assert.equal(fixture.memory.importRefusal?.reason, "too-large");
      fixture.dialogs.file = { _tag: "Unreadable", fileName: "gone.ovpn" };
      yield* fixture.profiles.importProfile();
      assert.equal(fixture.memory.importRefusal?.reason, "not-a-profile");
      assert.equal(fixture.saved.length, 0);
    }),
  );
});

describe("VpnProfiles credentials", () => {
  it.effect("clears the stored secrets when the mode goes back to ask", () =>
    Effect.gen(function* () {
      const fixture = makeProfilesFixture({ storedDocument: { profiles: [WITH_SECRETS] } });
      yield* fixture.profiles.setMode("atlas", "ask");
      const kept = fixture.saved.at(-1)?.profiles[0];
      assert.equal(kept?.credentials, "ask");
      assert.equal(kept?.secrets, null);
    }),
  );

  it.effect("keeps a stored password when only the username arrives", () =>
    Effect.gen(function* () {
      const fixture = makeProfilesFixture({ storedDocument: { profiles: [WITH_SECRETS] } });
      yield* fixture.profiles.remember("atlas", { username: Redacted.make("bob-for-test") });
      const secrets = fixture.saved.at(-1)?.profiles[0]?.secrets;
      assert.equal(reveal(secrets?.username), "bob-for-test");
      assert.equal(reveal(secrets?.password), "p4ss-for-test");
    }),
  );

  it.effect("stores nothing when it has only half of the account", () =>
    Effect.gen(function* () {
      const fixture = makeProfilesFixture({ storedDocument: { profiles: [storedProfile()] } });
      yield* fixture.profiles.remember("atlas", { username: Redacted.make("bob-for-test") });
      assert.equal(fixture.saved.at(-1)?.profiles[0]?.secrets ?? null, null);
    }),
  );

  it.effect("forgets stored credentials", () =>
    Effect.gen(function* () {
      const fixture = makeProfilesFixture({ storedDocument: { profiles: [WITH_SECRETS] } });
      yield* fixture.profiles.forget("atlas");
      assert.equal(fixture.saved.at(-1)?.profiles[0]?.secrets, null);
    }),
  );
});

describe("VpnProfiles lookup", () => {
  it.effect("records unknown-profile for a profile it does not have", () =>
    Effect.gen(function* () {
      const fixture = makeProfilesFixture({ storedDocument: { profiles: [storedProfile()] } });
      assert.equal(yield* fixture.profiles.require("missing"), undefined);
      assert.equal(fixture.memory.problem, "unknown-profile");
    }),
  );

  it.effect(
    "records storage-unavailable, and logs the reason, when the document cannot be read",
    () => {
      const logged: string[] = [];
      const logger = Logger.make(({ message }) => {
        logged.push(JSON.stringify(message));
      });
      return Effect.gen(function* () {
        const fixture = makeProfilesFixture({ loadFails: true });
        assert.equal(yield* fixture.profiles.require("atlas"), undefined);
        assert.equal(fixture.memory.problem, "storage-unavailable");
        assert.equal(logged.length, 1);
        assert.equal(logged[0]?.includes("unavailable"), true);
      }).pipe(Effect.provide(Logger.layer([logger], { mergeWithExisting: false })));
    },
  );
});

const found = (
  name: string,
  content = VALID_PROFILE,
  federatedAuth = false,
): AwsVpnClientCandidate => ({
  _tag: "Found",
  name,
  content: Redacted.make(content),
  federatedAuth,
});

describe("VpnProfiles detection of AWS VPN Client profiles", () => {
  it.effect("#519/AC-1 lists a saved profile as ready, without the import dialog", () =>
    Effect.gen(function* () {
      const fixture = makeProfilesFixture({ detected: [found("acme-prod")] });
      const document = yield* fixture.profiles.load;
      assert.equal(document?.profiles.length, 1);
      const kept = fixture.saved[0]?.profiles[0];
      assert.equal(kept?.id, "acme-prod");
      assert.equal(kept?.name, "acme-prod");
      assert.equal(kept?.fileName, "acme-prod");
      assert.equal(kept?.hostsConfirmedAt, null);
      assert.equal(kept?.credentials, "ask");
      assert.equal(kept?.secrets, null);
      assert.equal(fixture.dialogs.confirm.asked.length, 0);
      assert.equal(fixture.memory.importRefusal, null);
    }),
  );

  it.effect("#519/AC-1 does not duplicate a profile that was already imported", () =>
    Effect.gen(function* () {
      const fixture = makeProfilesFixture({
        storedDocument: { profiles: [storedProfile({ id: "acme-prod", name: "acme-prod" })] },
        detected: [found("acme-prod")],
      });
      yield* fixture.profiles.load;
      assert.equal(fixture.saved.length, 0);
      assert.equal(fixture.memory.importRefusal, null);
    }),
  );

  it.effect("#519/AC-1 does not bring back a detected profile the person removed", () =>
    Effect.gen(function* () {
      const first = makeProfilesFixture({ detected: [found("acme-prod")] });
      yield* first.profiles.load;
      yield* first.profiles.remove("acme-prod");
      const removed = first.saved.at(-1)!;
      assert.deepStrictEqual(removed?.profiles, []);
      assert.deepStrictEqual(removed?.dismissedDetections, ["acme-prod"]);
      // The next app run reads that document.
      const next = makeProfilesFixture({ storedDocument: removed, detected: [found("acme-prod")] });
      yield* next.profiles.load;
      assert.equal(next.saved.length, 0);
      // Importing the file by hand still works.
      next.dialogs.file = { _tag: "Picked", fileName: "acme-prod.ovpn", content: VALID_PROFILE };
      yield* next.profiles.importProfile();
      assert.equal(next.saved.at(-1)?.profiles[0]?.name, "acme-prod");
    }),
  );

  it.effect("#519/AC-1 keeps the removed names through later writes and bounds them", () =>
    Effect.gen(function* () {
      const names = Array.from({ length: DESKTOP_VPN_MAX_PROFILES }, (_, index) => `old-${index}`);
      const fixture = makeProfilesFixture({
        storedDocument: { profiles: [storedProfile()], dismissedDetections: names },
      });
      yield* fixture.profiles.setMode("atlas", "ask");
      assert.deepStrictEqual(fixture.saved.at(-1)?.dismissedDetections, names);
      yield* fixture.profiles.remove("atlas");
      const kept = fixture.saved.at(-1)?.dismissedDetections;
      assert.equal(kept?.length, DESKTOP_VPN_MAX_PROFILES);
      assert.equal(kept?.[0], "old-1");
      assert.equal(kept?.at(-1), "atlas");
    }),
  );

  it.effect("#519/AC-1 keeps an import made while the first detection is still reading", () =>
    Effect.gen(function* () {
      const hold = makeDetectorHold();
      const fixture = makeProfilesFixture({ detected: [found("acme-prod")], detectorHold: hold });
      const firstLoad = yield* Effect.forkChild(fixture.profiles.load);
      yield* Deferred.await(hold.started);
      const imported = yield* Effect.forkChild(importAtlas(fixture));
      // Lets the import run as far as it can while the detector is still held.
      yield* Effect.yieldNow;
      yield* Deferred.succeed(hold.release, undefined);
      yield* Fiber.join(firstLoad);
      yield* Fiber.join(imported);
      const names = fixture.saved.at(-1)?.profiles.map((profile) => profile.name);
      assert.deepStrictEqual(names, ["acme-prod", "atlas"]);
      assert.deepStrictEqual(
        fixture.memory.document?.profiles.map((profile) => profile.name),
        ["acme-prod", "atlas"],
      );
    }),
  );

  it.effect("#519/AC-1 keeps a removal made while the first detection is still reading", () =>
    Effect.gen(function* () {
      const hold = makeDetectorHold();
      const fixture = makeProfilesFixture({
        storedDocument: { profiles: [storedProfile()] },
        detected: [found("acme-prod")],
        detectorHold: hold,
      });
      const firstLoad = yield* Effect.forkChild(fixture.profiles.load);
      yield* Deferred.await(hold.started);
      const removed = yield* Effect.forkChild(fixture.profiles.remove("atlas"));
      // Lets the removal run as far as it can while the detector is still held.
      yield* Effect.yieldNow;
      yield* Deferred.succeed(hold.release, undefined);
      yield* Fiber.join(firstLoad);
      yield* Fiber.join(removed);
      const last = fixture.saved.at(-1);
      assert.deepStrictEqual(
        last?.profiles.map((profile) => profile.name),
        ["acme-prod"],
      );
      assert.deepStrictEqual(last?.dismissedDetections, ["atlas"]);
    }),
  );

  it.effect("#519/AC-2 stores a profile the client marks as SAML as federated", () =>
    Effect.gen(function* () {
      const fixture = makeProfilesFixture({
        detected: [
          found("saml-index", `${VALID_PROFILE}\nauth-user-pass`, true),
          found("saml-file", `${VALID_PROFILE}\nauth-federate\nauth-user-pass`),
        ],
      });
      yield* fixture.profiles.load;
      const kept = fixture.saved[0]?.profiles;
      assert.deepStrictEqual(
        kept?.map((profile) => [profile.name, profile.federated, profile.needsCredentials]),
        [
          ["saml-index", true, false],
          ["saml-file", true, false],
        ],
      );
    }),
  );

  it.effect("#519/AC-2 refuses an invalid profile by name, and never stores it", () =>
    Effect.gen(function* () {
      const fixture = makeProfilesFixture({
        detected: [
          found("runs-code", `${VALID_PROFILE}\nup /tmp/evil.sh`),
          found("fine"),
          { _tag: "TooLarge", name: "huge" },
        ],
      });
      const document = yield* fixture.profiles.load;
      assert.deepStrictEqual(
        document?.profiles.map((profile) => profile.name),
        ["fine"],
      );
      // Only the first refusal is kept for the screen.
      assert.deepStrictEqual(fixture.memory.importRefusal, {
        fileName: "runs-code",
        reason: "runs-commands",
        subject: "up",
      });
    }),
  );

  it.effect("#519/AC-2 refuses a profile too large, unreadable or without a usable name", () =>
    Effect.gen(function* () {
      const refusalFor = (candidate: AwsVpnClientCandidate) => {
        const fixture = makeProfilesFixture({ detected: [candidate] });
        return fixture.profiles.load.pipe(
          Effect.map(() => ({
            saved: fixture.saved.length,
            refusal: fixture.memory.importRefusal,
          })),
        );
      };
      assert.deepStrictEqual(yield* refusalFor({ _tag: "TooLarge", name: "huge" }), {
        saved: 0,
        refusal: { fileName: "huge", reason: "too-large", subject: null },
      });
      assert.deepStrictEqual(yield* refusalFor({ _tag: "Unreadable", name: "gone" }), {
        saved: 0,
        refusal: { fileName: "gone", reason: "not-a-profile", subject: null },
      });
      assert.equal((yield* refusalFor(found(""))).refusal?.reason, "not-a-profile");
    }),
  );

  it.effect("#519/AC-2 leaves a refusal already on the screen as it is", () =>
    Effect.gen(function* () {
      const fixture = makeProfilesFixture({ detected: [{ _tag: "Unreadable", name: "gone" }] });
      fixture.memory.importRefusal = { fileName: "x.ovpn", reason: "duplicate", subject: "x" };
      yield* fixture.profiles.load;
      assert.equal(fixture.memory.importRefusal.fileName, "x.ovpn");
    }),
  );

  it.effect("#519/AC-4 detects nothing, and shows nothing, when the store cannot be read", () =>
    Effect.gen(function* () {
      const fixture = makeProfilesFixture({ loadFails: true, detected: [found("acme-prod")] });
      assert.equal(yield* fixture.profiles.load, null);
      assert.equal(fixture.saved.length, 0);
      assert.equal(fixture.memory.importRefusal, null);
    }),
  );

  it.effect(
    "#539/AC-3 gives up on a detector that never answers, loads with no candidates and logs one warning",
    () => {
      const logged: string[] = [];
      const logger = Logger.make(({ message }) => {
        logged.push(JSON.stringify(message));
      });
      return Effect.gen(function* () {
        const fixture = makeProfilesFixture({
          detected: [found("acme-prod")],
          detectorHold: makeDetectorHold(),
        });
        const loading = yield* Effect.forkChild(fixture.profiles.load);
        yield* TestClock.adjust("1 minute");
        const document = yield* Fiber.join(loading);
        assert.deepStrictEqual(document, { profiles: [] });
        assert.equal(fixture.saved.length, 0);
        assert.equal(logged.length, 1);
        assert.equal(logged[0]?.includes("acme-prod"), false);
      }).pipe(Effect.provide(Logger.layer([logger], { mergeWithExisting: false })));
    },
  );

  it.effect("stops adding at the profile limit, silently", () =>
    Effect.gen(function* () {
      const profiles = Array.from({ length: DESKTOP_VPN_MAX_PROFILES }, (_, index) =>
        storedProfile({ id: `p${index}`, name: `p${index}` }),
      );
      const fixture = makeProfilesFixture({
        storedDocument: { profiles },
        detected: [found("acme-prod")],
      });
      yield* fixture.profiles.load;
      assert.equal(fixture.saved.length, 0);
      assert.equal(fixture.memory.importRefusal, null);
    }),
  );
});
