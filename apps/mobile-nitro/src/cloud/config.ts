// Ahrena Connect public configuration. Empty by default: an Ahrena build ships without a Connect
// entry point until a build sets all three values. Native bundles cannot read env at runtime
// (`import.meta.env` is stripped), so a Connect-enabled build edits these constants.
export const CLERK_PUBLISHABLE_KEY = "";
export const CLERK_RELAY_JWT_TEMPLATE = "";
export const RELAY_URL = "";

export function hasCloudPublicConfig(): boolean {
  return CLERK_PUBLISHABLE_KEY !== "" && CLERK_RELAY_JWT_TEMPLATE !== "" && RELAY_URL !== "";
}
