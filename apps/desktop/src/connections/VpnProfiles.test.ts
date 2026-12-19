import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Logger from "effect/Logger";
import * as Redacted from "effect/Redacted";
import { VALID_PROFILE, storedProfile } from "./test/vpnFakes.ts";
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
