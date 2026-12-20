import assert from "node:assert/strict";
import { createCipheriv, createHash } from "node:crypto";
import { mkdirSync, statSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  decryptLegacySafeStorage,
  LEGACY_SAFE_STORAGE_KEY_FILE,
  legacySafeStorageKey,
  releaseKeychain,
  type SecurityRunner,
} from "../src/main/keychain-release";

const OUT = resolve(import.meta.dirname, "../.marion-build/keychain-release-e2e");
const root = await mkdtemp(join(tmpdir(), "marion-keychain-release-"));
const SERVICE = "Marion Agent Safe Storage";
const PASSWORD = "c2VjcmV0LWtleWNoYWluLXBhc3N3b3Jk";

interface Step {
  name: string;
  passed: boolean;
  detail?: unknown;
  error?: string;
}

const report: { passed: boolean; steps: Step[] } = { passed: false, steps: [] };

async function step<T>(name: string, run: () => Promise<T> | T): Promise<T> {
  process.stdout.write(`- ${name}\n`);
  try {
    const value = await run();
    report.steps.push({ name, passed: true, detail: value });
    return value;
  } catch (error) {
    report.steps.push({ name, passed: false, error: error instanceof Error ? error.message : String(error) });
    throw error;
  }
}

function chromiumEncrypt(plain: Buffer, password: string): Buffer {
  const cipher = createCipheriv("aes-128-cbc", legacySafeStorageKey(password), Buffer.alloc(16, 0x20));
  return Buffer.concat([Buffer.from("v10"), cipher.update(plain), cipher.final()]);
}

function makeCookies(path: string, version: number, cookies: Array<{ host: string; name: string; value: string }>) {
  mkdirSync(join(path, ".."), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec("CREATE TABLE meta (key LONGVARCHAR NOT NULL UNIQUE PRIMARY KEY, value LONGVARCHAR)");
  db.exec(
    "CREATE TABLE cookies (creation_utc INTEGER NOT NULL, host_key TEXT NOT NULL, name TEXT NOT NULL, value TEXT NOT NULL, encrypted_value BLOB NOT NULL)",
  );
  db.prepare("INSERT INTO meta (key, value) VALUES ('version', ?)").run(String(version));
  const insert = db.prepare(
    "INSERT INTO cookies (creation_utc, host_key, name, value, encrypted_value) VALUES (1, ?, ?, '', ?)",
  );
  for (const cookie of cookies) {
    const hash = createHash("sha256").update(cookie.host).digest();
    const plain = version >= 24 ? Buffer.concat([hash, Buffer.from(cookie.value)]) : Buffer.from(cookie.value);
    insert.run(cookie.host, cookie.name, chromiumEncrypt(plain, PASSWORD));
  }
  db.close();
}

function readCookies(path: string) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return db
      .prepare("SELECT host_key AS host, name, value, length(encrypted_value) AS encrypted FROM cookies ORDER BY name")
      .all();
  } finally {
    db.close();
  }
}

function fakeSecurity(options: { item: boolean; allow: boolean }) {
  const calls: string[][] = [];
  const runner: SecurityRunner = (args) => {
    calls.push([...args]);
    if (!args.includes(SERVICE)) return { status: 44, stdout: "" };
    if (!options.item) return { status: 44, stdout: "" };
    if (!args.includes("-w")) return { status: 0, stdout: "keychain: login\n" };
    return options.allow ? { status: 0, stdout: `${PASSWORD}\n` } : { status: 51, stdout: "" };
  };
  return { runner, calls };
}

try {
  await step("Reads a secret that Electron safeStorage wrote with the Keychain password", () => {
    const blob = chromiumEncrypt(Buffer.from("sk-live-provider-key"), PASSWORD);
    const plain = decryptLegacySafeStorage(blob, legacySafeStorageKey(PASSWORD)).toString("utf8");
    assert.equal(plain, "sk-live-provider-key");
    return { decrypted: true };
  });

  await step("A fresh install with no Keychain item asks nothing and writes no key", () => {
    const userData = join(root, "fresh");
    mkdirSync(userData, { recursive: true });
    const security = fakeSecurity({ item: false, allow: true });
    const outcome = releaseKeychain({ userDataPath: userData, serviceName: SERVICE, security: security.runner });
    assert.equal(outcome, "no-keychain-item");
    assert.equal(statSync(userData).mode & 0o777, 0o700);
    assert.equal(
      security.calls.some((args) => args.includes("-w")),
      false,
    );
    return { outcome, calls: security.calls.length };
  });

  await step("A declined Keychain prompt keeps the cookies and tries again at the next start", () => {
    const userData = join(root, "declined");
    makeCookies(join(userData, "Cookies"), 24, [{ host: ".example.com", name: "sid", value: "kept" }]);
    const security = fakeSecurity({ item: true, allow: false });
    const outcome = releaseKeychain({ userDataPath: userData, serviceName: SERVICE, security: security.runner });
    assert.equal(outcome, "not-allowed");
    const rows = readCookies(join(userData, "Cookies"));
    assert.equal(rows[0]?.encrypted !== 0, true);
    return { outcome };
  });

  const userData = join(root, "upgraded");
  await step("The first start after the update reads the Keychain once and moves every cookie off it", () => {
    makeCookies(join(userData, "Cookies"), 24, [
      { host: ".google.com", name: "SID", value: "google-session" },
      { host: ".whatsapp.com", name: "wa", value: "whatsapp-session" },
    ]);
    makeCookies(join(userData, "Partitions", "agent-barry", "Network", "Cookies"), 18, [
      { host: "github.com", name: "user_session", value: "github-session" },
    ]);
    const security = fakeSecurity({ item: true, allow: true });
    const outcome = releaseKeychain({ userDataPath: userData, serviceName: SERVICE, security: security.runner });
    assert.equal(outcome, "captured");
    assert.equal(statSync(userData).mode & 0o777, 0o700);
    assert.equal(security.calls.filter((args) => args.includes("-w")).length, 1);
    const main = readCookies(join(userData, "Cookies"));
    assert.deepEqual(
      main.map((row) => [row.name, row.value, row.encrypted]),
      [
        ["SID", "google-session", 0],
        ["wa", "whatsapp-session", 0],
      ],
    );
    const partition = readCookies(join(userData, "Partitions", "agent-barry", "Network", "Cookies"));
    assert.deepEqual(
      partition.map((row) => [row.name, row.value, row.encrypted]),
      [["user_session", "github-session", 0]],
    );
    const mode = statSync(join(userData, LEGACY_SAFE_STORAGE_KEY_FILE)).mode & 0o777;
    assert.equal(mode, 0o600);
    return { outcome, mode: mode.toString(8) };
  });

  await step("Later starts and updates never run the Keychain tool again", () => {
    const security = fakeSecurity({ item: true, allow: false });
    const outcome = releaseKeychain({ userDataPath: userData, serviceName: SERVICE, security: security.runner });
    assert.equal(outcome, "cached");
    assert.equal(security.calls.length, 0);
    return { outcome, calls: security.calls.length };
  });

  report.passed = true;
} finally {
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await rm(root, { recursive: true, force: true });
}

process.stdout.write(`Report: ${join(OUT, "report.json")}\n`);
