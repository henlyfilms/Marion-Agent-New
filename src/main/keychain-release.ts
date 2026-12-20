import { spawnSync } from "node:child_process";
import { createDecipheriv, pbkdf2Sync, randomUUID } from "node:crypto";
import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  linkSync,
  openSync,
  readdirSync,
  rmSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createMarionLogger } from "@marion/logging";
import { Effect, Schema } from "effect";
import { withTransaction } from "../backend/database/sqlite-transaction";
import { isMissingFileError } from "../backend/file-errors";
import { ensurePrivateProfile, readPrivateKeyText } from "./profile-permissions";

export const LEGACY_SAFE_STORAGE_KEY_FILE = "legacy-safe-storage.key";

const CHROMIUM_V10 = Buffer.from("v10", "ascii");
const LEGACY_KEY_BYTES = 16;
const DOMAIN_HASH_BYTES = 32;
const DOMAIN_HASH_COOKIE_VERSION = 24;
const SECURITY_TIMEOUT_MS = 180_000;
const SECURITY_ITEM_MISSING = 44;

const logger = createMarionLogger("keychain-release");

class KeychainReleaseFailure extends Schema.TaggedError<KeychainReleaseFailure>()("KeychainReleaseFailure", {
  step: Schema.String,
  cause: Schema.Defect(),
}) {}

interface SecurityResult {
  status: number | null;
  stdout: string;
}

export type SecurityRunner = (args: readonly string[]) => SecurityResult;

export const runSecurity: SecurityRunner = (args) => {
  const result = spawnSync("/usr/bin/security", args, { encoding: "utf8", timeout: SECURITY_TIMEOUT_MS });
  return { status: result.status, stdout: typeof result.stdout === "string" ? result.stdout : "" };
};

export function legacySafeStorageKey(password: string): Buffer {
  return pbkdf2Sync(password, "saltysalt", 1003, LEGACY_KEY_BYTES, "sha1");
}

export function isLegacySafeStorageValue(value: Uint8Array): boolean {
  return value.length > CHROMIUM_V10.length && Buffer.from(value.subarray(0, CHROMIUM_V10.length)).equals(CHROMIUM_V10);
}

export function decryptLegacySafeStorage(value: Uint8Array, key: Buffer): Buffer {
  const decipher = createDecipheriv("aes-128-cbc", key, Buffer.alloc(16, 0x20));
  return Buffer.concat([decipher.update(value.subarray(CHROMIUM_V10.length)), decipher.final()]);
}

export function readLegacySafeStorageKey(userDataPath: string): Buffer | null {
  let text: string;
  try {
    text = readPrivateKeyText(join(userDataPath, LEGACY_SAFE_STORAGE_KEY_FILE));
  } catch (error) {
    if (isMissingFileError(error)) return null;
    throw error;
  }
  const key = Buffer.from(text.trim(), "base64");
  return key.length === LEGACY_KEY_BYTES ? key : null;
}

function writeLegacySafeStorageKey(userDataPath: string, key: Buffer): void {
  const path = join(userDataPath, LEGACY_SAFE_STORAGE_KEY_FILE);
  const temporaryPath = `${path}.${randomUUID()}.tmp`;
  try {
    const file = openSync(temporaryPath, "wx", 0o600);
    try {
      writeSync(file, `${key.toString("base64")}\n`);
      fsyncSync(file);
    } finally {
      closeSync(file);
    }
    chmodSync(temporaryPath, 0o600);
    if (!existsSync(path)) linkSync(temporaryPath, path);
  } finally {
    rmSync(temporaryPath, { force: true });
  }
}

export type LegacyKeyCapture =
  | { outcome: "cached"; key: Buffer }
  | { outcome: "captured"; key: Buffer }
  | { outcome: "no-keychain-item" }
  | { outcome: "not-allowed" };

function captureLegacySafeStorageKey(input: {
  userDataPath: string;
  serviceName: string;
  security: SecurityRunner;
}): LegacyKeyCapture {
  ensurePrivateProfile(input.userDataPath);
  const cached = readLegacySafeStorageKey(input.userDataPath);
  if (cached) return { outcome: "cached", key: cached };
  const found = input.security(["find-generic-password", "-s", input.serviceName]);
  if (found.status === SECURITY_ITEM_MISSING) return { outcome: "no-keychain-item" };
  if (found.status !== 0) return { outcome: "not-allowed" };
  const read = input.security(["find-generic-password", "-w", "-s", input.serviceName]);
  const password = read.stdout.replace(/\n$/, "");
  if (read.status !== 0 || password.length === 0) return { outcome: "not-allowed" };
  const key = legacySafeStorageKey(password);
  writeLegacySafeStorageKey(input.userDataPath, key);
  return { outcome: "captured", key };
}

function cookieDatabases(userDataPath: string): string[] {
  const holders = [userDataPath, join(userDataPath, "Network")];
  let partitions: string[] = [];
  try {
    partitions = readdirSync(join(userDataPath, "Partitions"));
  } catch (error) {
    if (!isMissingFileError(error)) throw error;
  }
  for (const partition of partitions)
    holders.push(join(userDataPath, "Partitions", partition), join(userDataPath, "Partitions", partition, "Network"));
  return holders.map((holder) => join(holder, "Cookies")).filter((path) => existsSync(path));
}

function cookieVersion(db: DatabaseSync): number {
  const row = db.prepare("SELECT value FROM meta WHERE key = 'version'").get();
  const value = Number(row?.value);
  return Number.isInteger(value) ? value : 0;
}

interface CookieRelease {
  databases: number;
  released: number;
  failed: number;
}

function releaseCookieDatabase(path: string, key: Buffer): { released: number; failed: number } {
  const db = new DatabaseSync(path);
  try {
    const withDomainHash = cookieVersion(db) >= DOMAIN_HASH_COOKIE_VERSION;
    const rows = db
      .prepare("SELECT rowid AS id, encrypted_value AS encrypted FROM cookies WHERE length(encrypted_value) > 0")
      .all();
    const update = db.prepare("UPDATE cookies SET value = ?, encrypted_value = X'' WHERE rowid = ?");
    let released = 0;
    let failed = 0;
    withTransaction(db, () => {
      for (const row of rows) {
        const encrypted = row.encrypted;
        if (!(encrypted instanceof Uint8Array) || !isLegacySafeStorageValue(encrypted)) {
          failed += 1;
          continue;
        }
        try {
          const plain = decryptLegacySafeStorage(encrypted, key);
          const value = withDomainHash ? plain.subarray(DOMAIN_HASH_BYTES) : plain;
          update.run(value.toString("utf8"), Number(row.id));
          released += 1;
        } catch {
          failed += 1;
        }
      }
    });
    return { released, failed };
  } finally {
    db.close();
  }
}

function releaseCookies(userDataPath: string, key: Buffer): CookieRelease {
  const result: CookieRelease = { databases: 0, released: 0, failed: 0 };
  for (const path of cookieDatabases(userDataPath)) {
    const one = releaseCookieDatabase(path, key);
    result.databases += 1;
    result.released += one.released;
    result.failed += one.failed;
  }
  return result;
}

export interface KeychainReleaseInput {
  userDataPath: string;
  serviceName: string;
  security: SecurityRunner;
}

export function releaseKeychain(input: KeychainReleaseInput): LegacyKeyCapture["outcome"] | "failed" {
  return Effect.runSync(
    Effect.gen(function* () {
      const capture = yield* Effect.try({
        try: () => captureLegacySafeStorageKey(input),
        catch: (cause) => new KeychainReleaseFailure({ step: "capture", cause }),
      });
      if (capture.outcome === "cached" || capture.outcome === "captured") {
        const cookies = yield* Effect.try({
          try: () => releaseCookies(input.userDataPath, capture.key),
          catch: (cause) => new KeychainReleaseFailure({ step: "cookies", cause }),
        });
        if (cookies.released > 0 || cookies.failed > 0) logger.info("Moved browser cookies off the Keychain.", cookies);
      }
      return capture.outcome;
    }).pipe(
      Effect.catch((failure) =>
        Effect.sync(() => {
          logger.warn("Marion Agent could not move its data off the Keychain.", {
            step: failure.step,
            error: failure.cause instanceof Error ? failure.cause.name : typeof failure.cause,
          });
          return "failed" as const;
        }),
      ),
    ),
  );
}
