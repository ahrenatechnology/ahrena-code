/** Ahrena runs beside T3 Code, so only the `AHRENA_CODE_*` spelling is ever read. */
export function brandEnvironmentValue(
  environment: Readonly<Record<string, string | null | undefined>> | null | undefined,
  name: `AHRENA_CODE_${string}`,
): string | undefined {
  return environment?.[name] ?? undefined;
}
