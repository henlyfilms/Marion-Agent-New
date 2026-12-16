import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, lstatSync, mkdtempSync, openSync, readdirSync, readSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";

export const LOCAL_SIGNER_NAME = "Marion Agent Local Signer";
export const SIGNING_NAME = "Marion Agent Local Signing";

const DEVELOPER_ID_PREFIX = "Developer ID Application:";
const STEP_TIMEOUT_MS = 120_000;
const BUNDLE_SUFFIXES = [".app", ".framework", ".xpc", ".appex"];
const MACH_O_MAGICS = new Set(["feedface", "feedfacf", "cefaedfe", "cffaedfe", "cafebabe", "bebafeca"]);
const KEPT_SIGNATURE_FOLDERS = ["Contents/Resources/cua-driver"];

function run(command, args) {
  return execFileSync(command, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
    timeout: STEP_TIMEOUT_MS,
  });
}

function runQuiet(command, args) {
  try {
    return execFileSync(command, args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: STEP_TIMEOUT_MS,
    });
  } catch (error) {
    return `${error.stdout ?? ""}${error.stderr ?? ""}`;
  }
}

/**
 * @param {string} text
 * @returns {{ fingerprint: string, name: string }[]}
 */
export function parseIdentities(text) {
  const found = [];
  for (const line of text.split("\n")) {
    const match = /^\s*\d+\)\s+([0-9A-F]{40})\s+"([^"]+)"/.exec(line);
    if (match) found.push({ fingerprint: match[1], name: match[2] });
  }
  return found;
}

/**
 * @param {{ fingerprint: string, name: string }[]} valid
 * @param {{ fingerprint: string, name: string }[]} all
 * @returns {{ kind: "local-signer" | "developer-id", fingerprint: string, name: string, trusted: boolean } | null}
 */
export function chooseIdentity(valid, all) {
  const trustedLocal = valid.find((identity) => identity.name === LOCAL_SIGNER_NAME);
  if (trustedLocal) return { kind: "local-signer", trusted: true, ...trustedLocal };
  const untrustedLocal = all.find((identity) => identity.name === LOCAL_SIGNER_NAME);
  if (untrustedLocal) return { kind: "local-signer", trusted: false, ...untrustedLocal };
  const developerId = valid.find((identity) => identity.name.startsWith(DEVELOPER_ID_PREFIX));
  if (developerId) return { kind: "developer-id", trusted: true, ...developerId };
  return null;
}

/**
 * @param {string} id
 * @param {string} fingerprint
 */
export function localSignerRequirement(id, fingerprint) {
  return `=designated => identifier "${id}" and certificate leaf = H"${fingerprint.toLowerCase()}"`;
}

function persistentIdentity() {
  const valid = parseIdentities(runQuiet("security", ["find-identity", "-v", "-p", "codesigning"]));
  const all = parseIdentities(runQuiet("security", ["find-identity", "-p", "codesigning"]));
  return chooseIdentity(valid, all);
}

function isMachO(path) {
  const header = Buffer.alloc(4);
  const file = openSync(path, "r");
  try {
    if (readSync(file, header, 0, 4, 0) < 4) return false;
  } finally {
    closeSync(file);
  }
  return MACH_O_MAGICS.has(header.toString("hex"));
}

function keepsOwnSignature(app, path) {
  const inside = relative(app, path).split(sep).join("/");
  return KEPT_SIGNATURE_FOLDERS.some((folder) => inside === folder || inside.startsWith(`${folder}/`));
}

/**
 * @param {string} app
 * @returns {string[]}
 */
export function nestedCode(app) {
  const found = [];
  const walk = (folder, depth) => {
    for (const entry of readdirSync(folder)) {
      const path = join(folder, entry);
      if (keepsOwnSignature(app, path)) continue;
      const stat = lstatSync(path);
      if (stat.isSymbolicLink()) continue;
      if (stat.isDirectory()) {
        walk(path, depth + 1);
        if (BUNDLE_SUFFIXES.some((suffix) => entry.endsWith(suffix))) found.push({ path, depth });
        continue;
      }
      if (stat.isFile() && stat.size >= 4 && isMachO(path)) found.push({ path, depth: depth + 1 });
    }
  };
  walk(join(app, "Contents"), 0);
  return found.sort((a, b) => b.depth - a.depth).map((item) => item.path);
}

function needsLocalSignature(path) {
  const details = runQuiet("codesign", ["-dv", "--verbose=2", path]);
  return details.includes("Signature=adhoc") || details.includes("not signed at all");
}

function signNested(path, identity) {
  execFileSync(
    "codesign",
    ["--force", "--sign", identity, "--timestamp=none", "--preserve-metadata=identifier,entitlements,flags", path],
    { stdio: ["ignore", "ignore", "inherit"], timeout: STEP_TIMEOUT_MS },
  );
}

function signOuter(app, identity, requirement, keychain) {
  execFileSync(
    "codesign",
    [
      "--force",
      "--sign",
      identity,
      ...(keychain ? ["--keychain", keychain] : []),
      "--timestamp=none",
      "--preserve-metadata=entitlements,flags",
      ...(requirement ? ["--requirements", requirement] : []),
      app,
    ],
    { stdio: "inherit", timeout: STEP_TIMEOUT_MS },
  );
}

/**
 * @param {string} app
 * @param {string} id
 * @param {{ kind: "local-signer" | "developer-id", fingerprint: string, name: string, trusted: boolean }} identity
 */
export function signWithPersistentIdentity(app, id, identity) {
  const nested = nestedCode(app).filter(needsLocalSignature);
  for (const path of nested) signNested(path, identity.fingerprint);
  const requirement = identity.kind === "local-signer" ? localSignerRequirement(id, identity.fingerprint) : null;
  signOuter(app, identity.fingerprint, requirement, null);
  execFileSync("codesign", ["--verify", "--deep", "--strict", app], { stdio: "inherit", timeout: STEP_TIMEOUT_MS });
  return nested.length;
}

function makeSigningKeychain(folder) {
  const password = randomBytes(24).toString("hex");
  const key = join(folder, "key.pem");
  const certificate = join(folder, "certificate.pem");
  const bundle = join(folder, "identity.p12");
  const keychain = join(folder, "signing.keychain-db");
  const config = join(folder, "openssl.cnf");
  writeFileSync(
    config,
    [
      "[req]",
      "distinguished_name = name",
      "x509_extensions = code_signing",
      "prompt = no",
      "[name]",
      `CN = ${SIGNING_NAME}`,
      "[code_signing]",
      "basicConstraints = CA:false",
      "keyUsage = critical, digitalSignature",
      "extendedKeyUsage = critical, codeSigning",
      "subjectKeyIdentifier = hash",
      "",
    ].join("\n"),
  );
  run("openssl", [
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-sha256",
    "-days",
    "3650",
    "-nodes",
    "-keyout",
    key,
    "-out",
    certificate,
    "-config",
    config,
  ]);
  run("openssl", [
    "pkcs12",
    "-export",
    "-inkey",
    key,
    "-in",
    certificate,
    "-out",
    bundle,
    "-passout",
    `pass:${password}`,
    "-keypbe",
    "PBE-SHA1-3DES",
    "-certpbe",
    "PBE-SHA1-3DES",
    "-macalg",
    "sha1",
  ]);
  const fingerprint = run("openssl", ["x509", "-in", certificate, "-noout", "-fingerprint", "-sha1"])
    .trim()
    .split("=")[1]
    .replaceAll(":", "");
  run("security", ["create-keychain", "-p", password, keychain]);
  run("security", ["set-keychain-settings", keychain]);
  run("security", ["unlock-keychain", "-p", password, keychain]);
  run("security", ["import", bundle, "-k", keychain, "-P", password, "-T", "/usr/bin/codesign"]);
  run("security", ["set-key-partition-list", "-S", "apple-tool:,apple:", "-s", "-k", password, keychain]);
  return { keychain, fingerprint, certificate };
}

function trustForCodeSigning(certificate, keychain) {
  run("sudo", [
    "-n",
    "security",
    "add-trusted-cert",
    "-d",
    "-r",
    "trustRoot",
    "-p",
    "codeSign",
    "-k",
    keychain,
    certificate,
  ]);
}

function searchList() {
  return run("security", ["list-keychains", "-d", "user"])
    .split("\n")
    .map((line) => line.trim().replace(/^"|"$/g, ""))
    .filter(Boolean);
}

function setSearchList(keychains) {
  run("security", ["list-keychains", "-d", "user", "-s", ...keychains]);
}

function signWithTemporaryIdentity(app, id) {
  const folder = mkdtempSync(join(tmpdir(), "marion-signing-"));
  const requirement = `=designated => identifier "${id}"`;
  let keychain = null;
  let previousSearchList = null;
  try {
    const made = makeSigningKeychain(folder);
    keychain = made.keychain;
    previousSearchList = searchList();
    setSearchList([keychain, ...previousSearchList]);
    if (process.env.CI) trustForCodeSigning(made.certificate, keychain);
    console.log(run("security", ["find-identity", "-p", "codesigning", keychain]));
    signOuter(app, made.fingerprint, requirement, keychain);
  } catch (error) {
    if (process.env.CI) throw error;
    console.warn(`Signing with a certificate failed, so the app is signed ad hoc: ${error.message}`);
    signOuter(app, "-", requirement, null);
  } finally {
    if (previousSearchList) {
      try {
        setSearchList(previousSearchList);
      } catch (error) {
        console.warn(`The keychain search list was not restored: ${error.message}`);
      }
    }
    if (keychain) {
      try {
        execFileSync("security", ["delete-keychain", keychain], { stdio: "ignore", timeout: STEP_TIMEOUT_MS });
      } catch (error) {
        console.warn(`The temporary signing keychain was not deleted: ${error.message}`);
      }
    }
    rmSync(folder, { recursive: true, force: true });
  }
}

function warnNoPersistentIdentity() {
  console.warn(
    [
      "",
      "WARNING: no persistent signing identity is in the keychain.",
      `This build gets a temporary "${SIGNING_NAME}" certificate.`,
      "macOS can ask again for Accessibility, Screen Recording and Full Disk Access after each build.",
      "Run scripts/setup-local-signing.sh one time, then build again.",
      "",
    ].join("\n"),
  );
}

export default async function signForInAppUpdates(context) {
  if (context.electronPlatformName !== "darwin") return;
  const { appInfo } = context.packager;
  const app = join(context.appOutDir, `${appInfo.productFilename}.app`);
  const identity = process.env.CI ? null : persistentIdentity();
  if (identity) {
    if (!identity.trusted) {
      console.warn(
        `WARNING: "${identity.name}" is not trusted for code signing. Run scripts/setup-local-signing.sh to trust it.`,
      );
    }
    const count = signWithPersistentIdentity(app, appInfo.id, identity);
    console.log(`Signed ${count} nested items and the app with "${identity.name}" (${identity.fingerprint}).`);
    return;
  }
  if (!process.env.CI) warnNoPersistentIdentity();
  signWithTemporaryIdentity(app, appInfo.id);
}
