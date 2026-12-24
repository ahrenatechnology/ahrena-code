import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as PullRequestReadCache from "../pullRequest/PullRequestReadCache.ts";
import * as SourceControlDrivers from "../sourceControl/builtInDrivers.ts";

/** For toolkit tests that never read GitHub: no driver, and a cache that keeps nothing. */
export const layerNoGitHub = Layer.merge(
  Layer.succeed(
    SourceControlDrivers.SourceControlDrivers,
    SourceControlDrivers.SourceControlDrivers.of({
      kinds: [],
      get: () => Effect.succeed(null),
      loaded: () => [],
    }),
  ),
  Layer.succeed(
    PullRequestReadCache.PullRequestReadCache,
    PullRequestReadCache.PullRequestReadCache.of({
      get: (_key, lookup) => lookup,
      invalidate: () => Effect.void,
      revalidated: () => Effect.die("unused"),
    }),
  ),
);
