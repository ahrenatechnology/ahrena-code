import { assert, describe, it } from "vite-plus/test";
import * as Schema from "effect/Schema";

import { ArgosRoundsRequestError, ArgosRoundsResetInput } from "./argosRounds.ts";
import { CLIENT_GUARDED_RPC_SCOPES } from "./clientRpcPermissions.ts";
import { AuthOrchestrationOperateScope } from "./auth.ts";
import { WS_METHODS, WsRpcGroup } from "./rpc.ts";

const encodeArgosRoundsResetInput = Schema.encodeSync(ArgosRoundsResetInput);
const encodeArgosRoundsRequestError = Schema.encodeSync(ArgosRoundsRequestError);

const decode = Schema.decodeUnknownSync(ArgosRoundsResetInput);
const branch = "feat/704-develop-issue-builders";

describe("argosRounds.reset contract", () => {
  it("#704/AC-8 decodes and encodes the repository and branch whose rounds are reset", () => {
    const input = { repository: "acme/app", branch };
    assert.deepStrictEqual(decode(input), input);
    assert.deepStrictEqual(encodeArgosRoundsResetInput(decode(input)), input);
  });

  it("#704/AC-8 refuses a reset that names no repository or no branch", () => {
    assert.throws(() => decode({ branch }));
    assert.throws(() => decode({ repository: "acme/app", branch: "  " }));
    assert.throws(() => decode({ repository: "app", branch }));
  });

  it("#704/AC-8 is a client RPC behind the operate scope, with its own refusal", () => {
    assert.isTrue(WsRpcGroup.requests.has(WS_METHODS.argosRoundsReset));
    assert.strictEqual(
      CLIENT_GUARDED_RPC_SCOPES[WS_METHODS.argosRoundsReset],
      AuthOrchestrationOperateScope,
    );
    const error = new ArgosRoundsRequestError({ message: "Failed to reset the Argos rounds." });
    assert.deepStrictEqual(encodeArgosRoundsRequestError(error), {
      _tag: "ArgosRoundsRequestError",
      message: "Failed to reset the Argos rounds.",
    });
  });
});
