import { assert, it } from "@effect/vitest";

import { isPrivateFile } from "./privateFiles.ts";

it.each([
  "kubeconfig",
  "deploy/.s3cfg",
  ".boto",
  ".dockercfg",
  "google/token.json",
  "cookies.txt",
  ".yarnrc.yml",
  "site/wp-config.php",
])("keeps %s on its computer", (file) => assert.isTrue(isPrivateFile(file)));

it.each(["token.ts", "design-token.json", "wp-config-sample.php", "cookies.ts", "yarnrc.yml"])(
  "lets %s go along",
  (file) => assert.isFalse(isPrivateFile(file)),
);
