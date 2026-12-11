import { makeSecretProviderDefinitionRegistry } from "@marion-code/secret-provider-core/shared/definition";
import * as OnePassword from "@marion-code/secret-provider-onepassword/shared/definition";

export const builtInSecretProviderDefinitions = makeSecretProviderDefinitionRegistry([
  OnePassword.definition,
]);
