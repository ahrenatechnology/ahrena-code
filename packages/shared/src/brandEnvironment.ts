import * as Config from "effect/Config";
import * as Option from "effect/Option";

/** Canonical input wins even when empty; legacy values are only an absence fallback. */
export function brandEnvironmentValue(
  environment: Readonly<Record<string, string | null | undefined>> | null | undefined,
  name: string,
): string | undefined {
  const canonical = name.replace(/^T3CODE_/, "AHRENA_CODE_");
  const legacy = canonical.replace(/^AHRENA_CODE_/, "T3CODE_");
  return environment?.[canonical] ?? environment?.[legacy] ?? undefined;
}

/** Invalid canonical configuration must fail rather than silently selecting a legacy value. */
export function withLegacyBrandConfig<A>(
  canonical: Config.Config<A>,
  legacy: () => Config.Config<A>,
): Config.Config<A> {
  return Config.flatMap(Config.option(canonical), (value) =>
    Option.isSome(value) ? Config.succeed(value.value) : legacy(),
  );
}

/** Child processes can still run an older binary; emit both spellings with one chosen value. */
export function withBrandEnvironmentAliases(
  environment: Readonly<Record<string, string | undefined>>,
): Record<string, string | undefined> {
  const result = { ...environment };
  for (const name of Object.keys(environment)) {
    if (!/^(?:AHRENA_CODE_|T3CODE_)/.test(name)) continue;
    const canonical = name.replace(/^T3CODE_/, "AHRENA_CODE_");
    const value = brandEnvironmentValue(environment, canonical);
    result[canonical] = value;
    result[canonical.replace(/^AHRENA_CODE_/, "T3CODE_")] = value;
  }
  return result;
}
