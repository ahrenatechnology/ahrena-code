import { makeSecretProviderDefinitionRegistry } from "@ahrena/secret-provider-core/shared/definition";
import * as OnePassword from "@ahrena/secret-provider-onepassword/shared/definition";

export const builtInSecretProviderDefinitions = makeSecretProviderDefinitionRegistry([
  OnePassword.definition,
]);
