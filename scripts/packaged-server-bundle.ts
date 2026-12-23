import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { isDynamicRecord } from "@marion/contracts/runtime-values";

const BUNDLE_FILES = ["checksums.txt", "servers/bundle.json", "servers/linux-x64.tgz", "servers/linux-arm64.tgz"];

export async function verifyServerBundle(marionCodePath: string): Promise<void> {
  for (const file of BUNDLE_FILES) {
    const info = await stat(join(marionCodePath, file)).catch(() => null);
    if (!info?.isFile() || info.size === 0) {
      throw new Error(`The files for a server on another computer are not complete: marion-code/${file} is missing.`);
    }
  }
  if (!isServerManifest(await readFile(join(marionCodePath, "servers/bundle.json"), "utf8"))) {
    throw new Error("Marion Code would refuse marion-code/servers/bundle.json, so it could not install a server.");
  }
}

function isServerManifest(text: string): boolean {
  let manifest: unknown;
  try {
    manifest = JSON.parse(text);
  } catch {
    return false;
  }
  return (
    isDynamicRecord(manifest) &&
    typeof manifest.id === "string" &&
    manifest.id !== "" &&
    Number.isSafeInteger(manifest.schema) &&
    Number.isSafeInteger(manifest.builtAt) &&
    typeof manifest.nodeEngineRange === "string" &&
    manifest.nodeEngineRange !== ""
  );
}
