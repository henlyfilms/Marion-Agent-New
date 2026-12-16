import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { type DynamicRecord, isDynamicRecord } from "@marion/contracts/runtime-values";
import { translateFor } from "@marion/i18n";
import { Effect } from "effect";
import { parse as parseYaml } from "yaml";
import { type RunCommand, readLocalSigningStatus, runCommand, setUpLocalSigning } from "../../src/main/local-signing";
import { runBuilder } from "../builder-thread-fakes/harness";
import { closeDesktopSettings } from "../phone-real-page-harness";
import { expect, REPOSITORY, type Room, type RoomContext, recordsAt, requireChecks, stringAt } from "./harness";

const run = promisify(execFile);
const t = translateFor("en");

const roleGuard = (room: RoomContext) =>
  room.script("role-guard-e2e", { report: ".marion-build/role-guard-e2e/report.json" });
const builderThread = (room: RoomContext) =>
  room.script("builder-marion-code-thread-e2e", {
    report: ".marion-build/builder-marion-code-thread-e2e/report.json",
  });

const SIGNING_SCRIPT = join(REPOSITORY, "scripts/setup-local-signing.sh");
const BUILDER_CONFIG = join(REPOSITORY, "electron-builder.yml");
const INHERIT_ENTITLEMENTS = join(REPOSITORY, "build/entitlements.mac.inherit.plist");
const APPLE_EVENTS = "com.apple.security.automation.apple-events";
const REMOVABLE_VOLUMES = "NSRemovableVolumesUsageDescription";

function chosenBundle(): string {
  const argument = process.argv.find((value) => value.startsWith("--app="));
  return argument ? argument.slice("--app=".length) : join(REPOSITORY, "dist/mac-arm64/Marion Agent.app");
}

async function plistJson(path: string): Promise<DynamicRecord> {
  const { stdout } = await run("/usr/bin/plutil", ["-convert", "json", "-o", "-", path]);
  const parsed = JSON.parse(stdout);
  expect(isDynamicRecord(parsed), `${path} is not a property list dictionary.`);
  return parsed;
}

async function runtimeModeOf(room: RoomContext, fullAccess: boolean): Promise<string> {
  const builders = await room.builders();
  const relay = builders.relay({ fullAccess: () => fullAccess });
  await Effect.runPromise(relay.load());
  const folder = builders.repository(`room-4-runtime-${fullAccess ? "on" : "off"}`);
  const { report } = await runBuilder(relay, builders.run(folder, { provider: "antigravity", prompt: "Check it" }));
  expect(report.status === "completed", `The run ended ${report.status}: ${report.error}`);
  const threadId = report.usage?.marionCodeThreadId ?? "";
  expect(threadId !== "", "The run names no thread.");
  return new Promise((resolveMode, reject) => {
    const timer = setTimeout(() => {
      subscription.close();
      reject(new Error(`No snapshot of thread ${threadId}.`));
    }, 20_000);
    const subscription = builders.client.subscribeThread(threadId, {
      item: (item) => {
        if (item.kind !== "snapshot") return;
        clearTimeout(timer);
        subscription.close();
        resolveMode(item.snapshot.thread.runtimeMode ?? "none");
      },
    });
  });
}

function keychainRun(keychain: string): RunCommand {
  return (command, args, options) =>
    runCommand(
      "/usr/bin/env",
      [`MARION_SIGNING_KEYCHAIN=${keychain}`, "MARION_SIGNING_SKIP_TRUST=1", command, ...args],
      options,
    );
}

async function createIdentityWithScript(keychain: string, folder: string): Promise<void> {
  const source = readFileSync(SIGNING_SCRIPT, "utf8");
  const start = source.indexOf("create_identity() {");
  const end = source.indexOf("\n}\n", start);
  expect(start >= 0 && end > start, "setup-local-signing.sh has no create_identity function.");
  const body = source.slice(start, end + 2);
  await run("/bin/bash", ["-c", `set -euo pipefail\n${body}\ncreate_identity "$1"`, "create-identity", folder], {
    env: { ...process.env, KEYCHAIN: keychain, IDENTITY_NAME: "Marion Agent Local Signer" },
  });
}

async function localSigning(room: RoomContext): Promise<string> {
  expect(process.platform === "darwin", "Local signing is for macOS only.");
  const folder = await room.temporaryFolder("keychain");
  const keychain = join(folder, "test-room.keychain-db");
  const password = randomBytes(18).toString("hex");
  const searchBefore = (await run("/usr/bin/security", ["list-keychains", "-d", "user"])).stdout;
  await run("/usr/bin/security", ["create-keychain", "-p", password, keychain]);
  try {
    const context = {
      platform: "darwin" as const,
      scriptPath: SIGNING_SCRIPT,
      scriptExists: () => existsSync(SIGNING_SCRIPT),
      executablePath: process.execPath,
      run: keychainRun(keychain),
    };
    const empty = await readLocalSigningStatus(context);
    expect(empty.signer === "missing", `An empty keychain reads as ${empty.signer}, not missing.`);
    await createIdentityWithScript(keychain, folder);
    const created = await readLocalSigningStatus(context);
    expect(created.signer === "untrusted", `A new untrusted identity reads as ${created.signer}.`);
    const status = await keychainRun(keychain)("/bin/bash", [SIGNING_SCRIPT, "status"], { deadlineMs: 20_000 });
    const fingerprint = /^fingerprint=([0-9A-F]{40})$/mu.exec(status.stdout)?.[1];
    expect(fingerprint !== undefined, `The status gives no fingerprint: ${status.stdout}`);
    const identities = (await run("/usr/bin/security", ["find-identity", "-p", "codesigning", keychain])).stdout;
    expect(identities.includes('"Marion Agent Local Signer"'), "The keychain has no code signing identity.");
    await createIdentityWithScript(keychain, folder);
    const steps: string[] = [];
    const duplicate = await setUpLocalSigning(context, (step) => steps.push(step));
    expect(
      duplicate.failure === "duplicate-certificate",
      `Setup with two certificates gave ${duplicate.failure ?? "no failure"}.`,
    );
    return `empty keychain: missing; the script's create_identity made identity ${fingerprint} that reads as untrusted; a second certificate stops setup with duplicate-certificate before any signing`;
  } finally {
    await run("/usr/bin/security", ["delete-keychain", keychain]);
    const searchAfter = (await run("/usr/bin/security", ["list-keychains", "-d", "user"])).stdout;
    expect(searchAfter === searchBefore, "The keychain search list changed during the check.");
  }
}

async function packageConfig(): Promise<string> {
  const parsed = parseYaml(readFileSync(BUILDER_CONFIG, "utf8"));
  const config = isDynamicRecord(parsed) ? parsed : null;
  const text = stringAt(config, "mac", "extendInfo", REMOVABLE_VOLUMES);
  expect(text !== null && text.length > 0, `electron-builder.yml gives no ${REMOVABLE_VOLUMES}.`);
  const inherit = stringAt(config, "mac", "entitlementsInherit");
  expect(inherit === "build/entitlements.mac.inherit.plist", `entitlementsInherit is ${inherit}.`);
  await run("/usr/bin/plutil", ["-lint", INHERIT_ENTITLEMENTS]);
  const entitlements = await plistJson(INHERIT_ENTITLEMENTS);
  expect(entitlements[APPLE_EVENTS] === true, `The inherit entitlements do not grant ${APPLE_EVENTS}.`);
  expect(entitlements["com.apple.security.inherit"] === true, "The inherit entitlements do not inherit.");
  return `electron-builder.yml sets ${REMOVABLE_VOLUMES}; ${INHERIT_ENTITLEMENTS.slice(REPOSITORY.length + 1)} grants ${APPLE_EVENTS}`;
}

async function packagedBundle(): Promise<string> {
  const bundle = chosenBundle();
  expect(existsSync(bundle), `No packaged app at ${bundle}. Run bun run package, or give --app=<path>.`);
  const built = statSync(join(bundle, "Contents/Info.plist")).mtimeMs;
  for (const source of [BUILDER_CONFIG, INHERIT_ENTITLEMENTS])
    expect(
      built >= statSync(source).mtimeMs,
      `${bundle} is older than ${source.slice(REPOSITORY.length + 1)}. Run bun run package, or give --app=<path>.`,
    );
  const info = await plistJson(join(bundle, "Contents/Info.plist"));
  expect(typeof info[REMOVABLE_VOLUMES] === "string", `The packaged Info.plist has no ${REMOVABLE_VOLUMES}.`);
  const helper = join(bundle, "Contents/Frameworks/Marion Agent Helper.app");
  const signed = await run("/usr/bin/codesign", ["-d", "--entitlements", "-", "--xml", helper]);
  expect(signed.stdout.includes(APPLE_EVENTS), `The packaged helper app has no ${APPLE_EVENTS} entitlement.`);
  return `${bundle}: Info.plist has ${REMOVABLE_VOLUMES}; the helper is signed with ${APPLE_EVENTS}`;
}

const CAPABILITIES = [
  "full-disk-access",
  "files-and-folders",
  "removable-volumes",
  "accessibility",
  "screen-recording",
  "automation",
];

async function permissionsHealth(room: RoomContext): Promise<string> {
  const app = await room.app();
  const page = app.desktop;
  const health = await page.evaluate("window.marion.macAutomation.health()");
  const records = recordsAt(isDynamicRecord(health) ? health : null, "checks");
  expect(records.length > 0, "The live health answer has no checks.");
  for (const capability of CAPABILITIES)
    expect(
      records.some((check) => check.capability === capability),
      `The live health answer has no ${capability} check.`,
    );
  const broken = records.filter((check) => check.reason === "probe-error" || check.reason === "probe-timeout");
  expect(
    broken.length === 0,
    `These live probes failed: ${broken.map((check) => `${String(check.capability)} ${String(check.app ?? "")} ${String(check.reason)}`).join(", ")}`,
  );
  await page.keyboard.press("Meta+Comma");
  await page.getByRole("tab", { name: t("settings.tab.general.title"), exact: true }).click();
  await page.getByRole("button", { name: t("settings.macHealth.checkAgain") }).click();
  const prefix = t("settings.macHealth.checkedAt", { time: "\u0000" }).split("\u0000")[0] ?? "";
  await page.getByRole("status").filter({ hasText: prefix }).first().waitFor({ timeout: 30_000 });
  await closeDesktopSettings(page);
  const states = records.map(
    (check) => `${String(check.capability)}${check.app ? `/${String(check.app)}` : ""}=${String(check.state)}`,
  );
  return `live probes in the real app: ${states.join(", ")}; the Settings panel shows the checked result`;
}

export const room4: Room = {
  number: 4,
  title: "Full access, local signing and permission probes",
  requirements: [
    {
      id: "4.1",
      text: "Full access gives Claude bypassPermissions, with no reporter guard on a Builder",
      prove: async (room) =>
        requireChecks(await roleGuard(room), [
          /^claude, Full access on: the (builder|builder_reporter) session has the expected launch state$/u,
          /^claude, Full access on: the (builder|builder_reporter) turn raises zero approval cards$/u,
          /^claude: Full access off and on again applies in a running session, without a reload$/u,
        ]),
    },
    {
      id: "4.2",
      text: 'Full access gives OpenCode "allow", not "provider-asks"',
      prove: async (room) =>
        requireChecks(await roleGuard(room), [
          /^opencode, Full access on: the (builder|builder_reporter) session has the expected launch state$/u,
          /^opencode, Full access on: the (builder|builder_reporter) turn raises zero approval cards$/u,
          /^opencode: a process that started with allow permissions starts again when Full access goes off$/u,
        ]),
    },
    {
      id: "4.3",
      text: "Full access gives Antigravity its bypass flags",
      prove: async (room) =>
        requireChecks(await roleGuard(room), [
          /^antigravity, Full access (on|off): the (builder|builder_reporter) session has the expected launch state$/u,
          /^antigravity, Full access (on|off): the Reporter session has the guarded launch state$/u,
        ]),
    },
    {
      id: "4.4",
      text: 'Full access gives Marion Code threads the "full-access" runtime mode',
      prove: async (room) => {
        const on = await runtimeModeOf(room, true);
        const off = await runtimeModeOf(room, false);
        expect(on === "full-access", `With Full access the thread runs in ${on} mode.`);
        expect(off === "auto", `Without Full access the thread runs in ${off} mode.`);
        const step = requireChecks(
          await builderThread(room),
          [/^Full access runs a request for the owner without a wait$/u],
          "steps",
        );
        return `thread mode with Full access: ${on}, without: ${off}; ${step}`;
      },
    },
    {
      id: "4.5",
      text: "setup-local-signing.sh creates and detects the signing certificate (temporary keychain)",
      prove: localSigning,
    },
    {
      id: "4.6",
      text: "The package config gives NSRemovableVolumesUsageDescription and the apple-events inherit entitlement",
      prove: packageConfig,
    },
    {
      id: "4.7",
      text: "The packaged app carries the Info.plist key and the helper entitlement",
      prove: packagedBundle,
    },
    {
      id: "4.8",
      text: "The live Permissions Health probes answer in the real app and the panel shows them",
      prove: permissionsHealth,
    },
  ],
};
