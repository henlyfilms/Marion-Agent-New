import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const SIGNING_NAME = "Marion Agent Local Signing";

function run(command, args) {
  return execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
}

function makeSigningKeychain(folder) {
  const password = randomBytes(24).toString("hex");
  const key = join(folder, "key.pem");
  const certificate = join(folder, "certificate.pem");
  const bundle = join(folder, "identity.p12");
  const keychain = join(folder, "signing.keychain-db");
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
    "-subj",
    `/CN=${SIGNING_NAME}`,
    "-addext",
    "basicConstraints=critical,CA:false",
    "-addext",
    "keyUsage=critical,digitalSignature",
    "-addext",
    "extendedKeyUsage=critical,codeSigning",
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

function removeTrust(certificate) {
  run("sudo", ["-n", "security", "remove-trusted-cert", "-d", certificate]);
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

function codesign(app, id, identity, keychain) {
  execFileSync(
    "codesign",
    [
      "--force",
      "--sign",
      identity,
      ...(keychain ? ["--keychain", keychain] : []),
      "--timestamp=none",
      "--preserve-metadata=entitlements,flags",
      "--requirements",
      `=designated => identifier "${id}"`,
      app,
    ],
    { stdio: "inherit" },
  );
}

export default async function signForInAppUpdates(context) {
  if (context.electronPlatformName !== "darwin") return;
  const { appInfo } = context.packager;
  const app = join(context.appOutDir, `${appInfo.productFilename}.app`);
  const folder = mkdtempSync(join(tmpdir(), "marion-signing-"));
  let keychain = null;
  let previousSearchList = null;
  let trusted = null;
  try {
    const made = makeSigningKeychain(folder);
    keychain = made.keychain;
    previousSearchList = searchList();
    setSearchList([keychain, ...previousSearchList]);
    trustForCodeSigning(made.certificate, keychain);
    trusted = made.certificate;
    console.log(run("security", ["find-identity", "-p", "codesigning", keychain]));
    codesign(app, appInfo.id, made.fingerprint, keychain);
  } catch (error) {
    if (process.env.CI) throw error;
    console.warn(`Signing with a certificate failed, so the app is signed ad hoc: ${error.message}`);
    codesign(app, appInfo.id, "-", null);
  } finally {
    if (trusted) {
      try {
        removeTrust(trusted);
      } catch {}
    }
    if (previousSearchList) {
      try {
        setSearchList(previousSearchList);
      } catch {}
    }
    if (keychain) {
      try {
        execFileSync("security", ["delete-keychain", keychain], { stdio: "ignore" });
      } catch {}
    }
    rmSync(folder, { recursive: true, force: true });
  }
}
