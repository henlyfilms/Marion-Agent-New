import { chmodSync, mkdtempSync, rmSync, statSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createSecretStorage, SECRET_STORAGE_KEY_FILE } from "./secret-storage-cipher";

vi.mock("electron", () => ({ app: {}, safeStorage: {} }));

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "marion-private-key-"));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

it.skipIf(process.platform === "win32")("persists macOS secrets locally and restores private modes on reopen", () => {
  const profile = join(root, "profile");
  const keyPath = join(profile, SECRET_STORAGE_KEY_FILE);
  const cipher = () => createSecretStorage({ keyPath, platform: "darwin" }).cipher(() => "Unavailable");
  const encrypted = cipher().encrypt("test secret");
  expect(encrypted.includes("test secret")).toBe(false);
  expect(statSync(profile).mode & 0o777).toBe(0o700);
  expect(statSync(keyPath).mode & 0o777).toBe(0o600);
  chmodSync(profile, 0o755);
  chmodSync(keyPath, 0o644);
  expect(cipher().decrypt(encrypted)).toBe("test secret");
  expect(statSync(profile).mode & 0o777).toBe(0o700);
  expect(statSync(keyPath).mode & 0o777).toBe(0o600);
});

it.skipIf(process.platform === "win32")("does not chmod a symlink target as a profile", () => {
  chmodSync(root, 0o755);
  symlinkSync(root, join(root, "linked"));
  const keyPath = join(root, "linked", SECRET_STORAGE_KEY_FILE);
  expect(() => createSecretStorage({ keyPath, platform: "darwin" })).toThrow();
  expect(statSync(root).mode & 0o777).toBe(0o755);
});
