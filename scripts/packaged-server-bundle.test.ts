import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { verifyServerBundle } from "./packaged-server-bundle";

const MANIFEST = { id: "0123456789abcdef", schema: 71, builtAt: 1_766_000_000, nodeEngineRange: ">=24" };

describe("verifyServerBundle", () => {
  let folder = "";
  const manifest = (value: unknown) => writeFile(join(folder, "servers/bundle.json"), JSON.stringify(value));

  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), "marion-server-bundle-"));
    await mkdir(join(folder, "servers"));
    await writeFile(join(folder, "checksums.txt"), "sum  dist/bin.mjs\n");
    await writeFile(join(folder, "servers/linux-x64.tgz"), "packages");
    await writeFile(join(folder, "servers/linux-arm64.tgz"), "packages");
    await manifest(MANIFEST);
  });
  afterEach(() => rm(folder, { recursive: true, force: true }));

  it("accepts a complete bundle", async () => {
    await expect(verifyServerBundle(folder)).resolves.toBeUndefined();
  });

  it.each(["checksums.txt", "servers/bundle.json", "servers/linux-x64.tgz", "servers/linux-arm64.tgz"])(
    "refuses a bundle with no %s or an empty one",
    async (file) => {
      await writeFile(join(folder, file), "");
      await expect(verifyServerBundle(folder)).rejects.toThrow(file);
      await rm(join(folder, file));
      await expect(verifyServerBundle(folder)).rejects.toThrow(file);
    },
  );

  it.each([
    ["is not an object", []],
    ["has no id", { ...MANIFEST, id: undefined }],
    ["has a text as schema", { ...MANIFEST, schema: "71" }],
    ["has a broken build time", { ...MANIFEST, builtAt: 1.5 }],
    ["has no Node.js range", { ...MANIFEST, nodeEngineRange: null }],
  ])("refuses a manifest that %s", async (_name, value) => {
    await manifest(value);
    await expect(verifyServerBundle(folder)).rejects.toThrow("bundle.json");
  });

  it("refuses a manifest that is not JSON", async () => {
    await writeFile(join(folder, "servers/bundle.json"), "{");
    await expect(verifyServerBundle(folder)).rejects.toThrow("bundle.json");
  });
});
