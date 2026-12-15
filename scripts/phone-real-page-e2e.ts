import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { AppAppearance } from "@marion/contracts/app-appearance";
import { translateFor } from "@marion/i18n";
import type { Page } from "playwright-core";
import {
  makeHeicPhoto,
  openDesktopPhoneSettings,
  type PhoneRealPage,
  pairPhone,
  readShortCode,
  startPhoneRealPage,
} from "./phone-real-page-harness";

const OUT = resolve(import.meta.dirname, "../.marion-build/phone-real-page-e2e");
const t = translateFor("en");
const SIZES = [
  { width: 390, height: 844 },
  { width: 320, height: 568 },
] as const;
const THEMES = ["light", "soft", "dark"] as const satisfies readonly AppAppearance[];

interface FlowResult {
  name: string;
  width: number;
  passed: boolean;
  screenshot: string | null;
  detail?: unknown;
  error?: string;
}

const report: {
  flows: FlowResult[];
  desktop: Array<{ theme: string; state: string; screenshot: string; text: string }>;
  pairing: { voidedAfterFiveTries?: boolean };
  skipped: Array<{ name: string; width: number; reason: string }>;
  passed: boolean;
  error?: string;
} = { flows: [], desktop: [], pairing: {}, skipped: [], passed: false };

mkdirSync(OUT, { recursive: true });

async function layout(page: Page) {
  return page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    const small: string[] = [];
    for (const element of document.querySelectorAll<HTMLElement>(
      "#root button, #root [role=button], #root [role=switch], #root a[href]",
    )) {
      const box = element.getBoundingClientRect();
      if (box.width === 0 || box.height === 0 || box.bottom < 0 || box.top > innerHeight) continue;
      const after = getComputedStyle(element, "::after");
      const hit = after.content !== "none" && after.position === "absolute";
      if (!hit && Math.min(box.width, box.height) < 24)
        small.push(element.getAttribute("aria-label") ?? element.textContent?.trim().slice(0, 30) ?? "");
    }
    return { scrollWidth: document.documentElement.scrollWidth, width, small: small.slice(0, 8) };
  });
}

async function flow(
  run: PhoneRealPage,
  page: Page,
  width: number,
  name: string,
  action: () => Promise<unknown>,
): Promise<void> {
  const screenshot = join(OUT, `phone-${width}-${name}.png`);
  const result: FlowResult = { name, width, passed: false, screenshot: null };
  report.flows.push(result);
  try {
    const detail = await action();
    await page.waitForTimeout(450);
    await page.screenshot({ path: screenshot });
    result.screenshot = screenshot;
    const measured = await layout(page);
    result.detail = { ...(detail === undefined ? {} : { result: detail }), layout: measured };
    assert.ok(measured.scrollWidth <= width, `${name} at ${width} px scrolls sideways (${measured.scrollWidth} px).`);
    result.passed = true;
  } catch (error) {
    result.error = error instanceof Error ? error.message.split("\n")[0] : String(error);
    await page.screenshot({ path: screenshot }).catch(() => undefined);
    result.screenshot = screenshot;
  }
  void run;
}

async function backToChats(page: Page): Promise<void> {
  const back = page.getByRole("button", { name: t("app.simple.backToChats") });
  if (await back.isVisible()) await back.click();
  await page.getByRole("button", { name: t("app.rail.tasks") }).waitFor({ timeout: 8_000 });
}

async function dismissNotices(page: Page): Promise<void> {
  const later = page.getByRole("button", { name: t("webClient.phone.install.later") });
  if (await later.isVisible().catch(() => false)) await later.click();
  for (const close of await page.getByRole("button", { name: t("notification.toast.close") }).all())
    await close.click().catch(() => undefined);
}

async function openChief(page: Page): Promise<void> {
  await page
    .getByRole("button", { name: /^Chief\./u })
    .first()
    .click();
  await page.getByRole("textbox", { name: "Message Chief" }).waitFor({ timeout: 10_000 });
}

function boxesOverlap(
  a: { x: number; y: number; width: number; height: number } | null,
  b: { x: number; y: number; width: number; height: number } | null,
): boolean {
  if (!a || !b) return false;
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

async function phonePass(run: PhoneRealPage, width: number, height: number, photo: string): Promise<void> {
  const context = await run.newPhone(width, height);
  const page = await context.newPage();
  const problems: string[] = [];
  page.on("pageerror", (error) => {
    if (!error.message.startsWith("ResizeObserver loop")) problems.push(error.message);
  });
  await flow(run, page, width, "pair-page", async () => {
    await page.goto(`${run.base}/pair`);
    assert.equal(await page.locator("#code").getAttribute("inputmode"), "numeric");
    assert.equal(await page.locator("#code").getAttribute("autocomplete"), "one-time-code");
  });
  await flow(run, page, width, "pair-wrong-code", async () => {
    await page.locator("#code").fill("1234 5678");
    await page.getByRole("link", { name: t("error.connector.phonePageAgain") }).waitFor();
  });
  await pairPhone(run, page);
  await page.waitForTimeout(1_500);
  await dismissNotices(page);
  await flow(run, page, width, "chat-list", async () => {
    await page
      .getByRole("button", { name: /^Chief\./u })
      .first()
      .waitFor();
    const rail = await page
      .locator(".workspace-page-rail, .app-rail")
      .first()
      .isVisible()
      .catch(() => false);
    assert.equal(rail, false, "The desktop rail is visible on the phone.");
  });
  await flow(run, page, width, "chat", async () => {
    await openChief(page);
    const back = await page.getByRole("button", { name: t("app.simple.backToChats") }).boundingBox();
    const title = await page
      .getByRole("button", { name: /^Chief\./u })
      .first()
      .boundingBox();
    const panel = await page.getByRole("button", { name: t("conversation.sidePanel.open") }).boundingBox();
    assert.ok(!boxesOverlap(back, title) && !boxesOverlap(title, panel), "Header buttons overlap.");
    const placeholder = await page
      .locator(".composer-editor-placeholder")
      .first()
      .evaluate((node) => {
        const box = node.getBoundingClientRect();
        return { height: box.height, line: Number.parseFloat(getComputedStyle(node).lineHeight) };
      });
    assert.ok(placeholder.height <= placeholder.line * 1.5, "The composer placeholder wraps.");
    return { back, title, panel, placeholder };
  });
  await flow(run, page, width, "send-message", async () => {
    const composer = page.getByRole("textbox", { name: "Message Chief" });
    await composer.click();
    await page.keyboard.type(`Hello from the phone at ${width} px`);
    await page.keyboard.press("Enter");
    await page.getByText(`Hello from the phone at ${width} px`).first().waitFor({ timeout: 15_000 });
    await page.waitForTimeout(800);
  });
  await flow(run, page, width, "live-answer", async () => {
    await page.getByText("Request flow").last().waitFor({ timeout: 30_000 });
  });
  await flow(run, page, width, "photo-upload", async () => {
    const chooser = page.waitForEvent("filechooser", { timeout: 8_000 });
    await page.getByRole("button", { name: t("composer.add.label") }).click();
    await page.getByRole("menuitem", { name: t("composer.add.files") }).click();
    await (await chooser).setFiles(photo);
    await page.getByText("phone-photo", { exact: false }).first().waitFor({ timeout: 15_000 });
  });
  await flow(run, page, width, "photo-sent", async () => {
    const composer = page.getByRole("textbox", { name: "Message Chief" });
    await composer.click();
    await page.keyboard.type("Here is a photo");
    await page.keyboard.press("Enter");
    await page.getByText("Here is a photo").first().waitFor({ timeout: 15_000 });
  });
  await flow(run, page, width, "agent-settings", async () => {
    await page
      .getByRole("button", { name: /^Chief\./u })
      .first()
      .click();
    await page.locator(".side-panel-tab-label").first().waitFor({ timeout: 8_000 });
    const header = await page.locator(".side-panel-header").boundingBox();
    const back = await page.getByRole("button", { name: t("app.simple.backToChats") }).boundingBox();
    const tab = await page.locator(".side-panel-tab").first().boundingBox();
    assert.ok(header && header.width <= width + 1, "The agent settings panel is wider than the phone.");
    assert.ok(!boxesOverlap(back, tab), "The back button covers the agent settings tab.");
  });
  await flow(run, page, width, "role", async () => {
    const role = page.getByText("Builder + Reporter").first();
    await role.scrollIntoViewIfNeeded();
    await role.waitFor({ timeout: 8_000 });
  });
  await flow(run, page, width, "routines", async () => {
    const routines = page
      .getByRole("button", { name: new RegExp(`^${t("agentSettings.links.routines")}`, "u") })
      .first();
    await routines.scrollIntoViewIfNeeded();
    await routines.click();
    await page.getByText("Morning launch brief").first().waitFor({ timeout: 8_000 });
  });
  await backToChats(page);
  for (const [name, label] of [
    ["tasks", t("app.rail.tasks")],
    ["sessions", t("app.rail.sessions")],
    ["usage", t("app.rail.usage")],
  ] as const) {
    await flow(run, page, width, name, async () => {
      await page.getByRole("button", { name: label, exact: true }).click();
      await page.getByRole("button", { name: t("app.simple.backToChats") }).waitFor();
      await page.waitForTimeout(1_000);
    });
    await backToChats(page);
  }
  const marionCode = page.getByRole("button", { name: t("app.rail.switchToMarionCode") });
  if (await marionCode.isVisible()) {
    await flow(run, page, width, "marion-code", async () => {
      await marionCode.click();
      await page.waitForTimeout(2_000);
    });
    await backToChats(page);
  } else {
    report.skipped.push({ name: "marion-code", width, reason: "The phone page does not offer Marion Code." });
  }
  await flow(run, page, width, "settings", async () => {
    await page.getByRole("button", { name: t("app.rail.settings") }).click();
    await page.getByRole("tab", { name: t("settings.tab.phone.title") }).click();
    await page.getByText(t("settings.connections.phoneAccess.title")).first().waitFor();
    const modal = await page.locator(".simple-settings-modal").boundingBox();
    assert.ok(modal && modal.width >= width - 2, "The settings sheet does not fill the phone width.");
  });
  await page
    .getByRole("button", { name: t("common.done") })
    .click()
    .catch(() => undefined);
  report.flows.push({ name: "page-errors", width, passed: problems.length === 0, screenshot: null, detail: problems });
  await context.close();
}

async function desktopShot(run: PhoneRealPage, theme: string, state: string, expected: string): Promise<void> {
  const desktop = run.desktop;
  await openDesktopPhoneSettings(desktop);
  await desktop.getByRole("tab", { name: t("settings.tab.general.title"), exact: true }).click();
  await desktop.getByRole("tab", { name: t("settings.tab.phone.title"), exact: true }).click();
  await desktop.getByText(expected).first().waitFor({ timeout: 15_000 });
  await desktop.waitForTimeout(400);
  const section = desktop.locator(".settings-page-content");
  const text = (await desktop.locator("[role=status]").filter({ hasText: /./u }).first().textContent()) ?? "";
  const screenshot = join(OUT, `desktop-phone-${state}-${theme}.png`);
  await section.screenshot({ path: screenshot });
  report.desktop.push({ theme, state, screenshot, text: text.trim() });
}

async function desktopStates(run: PhoneRealPage): Promise<void> {
  const desktop = run.desktop;
  const toggle = () =>
    desktop.locator('[data-settings-row="settings.connections.phoneAccess.title"] .ui-switch-control');
  for (const theme of THEMES) {
    await desktop.evaluate((appearance) => window.marion.setAppAppearancePreference({ appearance }), theme);
    await run.tailscale.setMode("online");
    await desktopShot(run, theme, "ready", t("settings.phone.state.ready"));
    await run.tailscale.setMode("missing");
    await desktopShot(run, theme, "tailscale-missing", t("settings.phone.state.missing"));
    await run.tailscale.setMode("signed-out");
    await desktopShot(run, theme, "not-signed-in", t("settings.phone.state.signedOut"));
    await run.tailscale.setMode("online");
    await openDesktopPhoneSettings(desktop);
    await toggle().click();
    await desktopShot(run, theme, "off", t("settings.phone.state.off"));
    await run.tailscale.setMode("slow");
    await toggle().click();
    await desktop.getByText(t("settings.phone.state.starting")).waitFor();
    const starting = join(OUT, `desktop-phone-starting-${theme}.png`);
    await desktop.locator(".settings-page-content").screenshot({ path: starting });
    report.desktop.push({ theme, state: "starting", screenshot: starting, text: t("settings.phone.state.starting") });
    await desktop.locator(".phone-access-code-digits").waitFor({ timeout: 30_000 });
    await run.tailscale.setMode("online");
  }
  await desktop.evaluate(() => window.marion.setAppAppearancePreference({ appearance: "dark" }));
}

async function pairingChecks(run: PhoneRealPage): Promise<void> {
  const first = await readShortCode(run.desktop);
  const context = await run.newPhone(390, 844);
  const page = await context.newPage();
  await page.goto(`${run.base}/pair`);
  for (let attempt = 0; attempt < 5; attempt += 1) {
    await page.locator("#code").fill(attempt === 4 ? "0000 0001" : "0000 0000");
    await page.getByRole("link", { name: t("error.connector.phonePageAgain") }).click();
  }
  const afterWrongTries = await readShortCode(run.desktop);
  assert.notEqual(afterWrongTries, first, "The code stays the same after 5 wrong tries.");
  await page.locator("#code").fill(first);
  assert.ok(page.url().endsWith("/pair"), "A voided code still pairs.");
  report.pairing.voidedAfterFiveTries = true;
  await context.close();
}

const root = await mkdtemp(join(tmpdir(), "marion-phone-real-"));
let run: PhoneRealPage | null = null;
try {
  run = await startPhoneRealPage({ root });
  const photo = makeHeicPhoto(root);
  await pairingChecks(run);
  for (const size of SIZES) await phonePass(run, size.width, size.height, photo);
  await desktopStates(run);
  report.passed = report.flows.every((entry) => entry.passed);
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.exitCode = 1;
} finally {
  await run?.stop();
  await rm(root, { recursive: true, force: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  const failed = report.flows.filter((entry) => !entry.passed);
  process.stdout.write(
    `${report.passed ? "PASS" : "FAIL"} phone-real-page-e2e: ${report.flows.length - failed.length}/${report.flows.length} flows, ${report.desktop.length} desktop shots\n`,
  );
  for (const entry of failed) process.stdout.write(`  FAIL ${entry.width} ${entry.name}: ${entry.error ?? ""}\n`);
  for (const entry of report.skipped) process.stdout.write(`  SKIP ${entry.width} ${entry.name}: ${entry.reason}\n`);
  if (report.error) process.stdout.write(`${report.error}\n`);
  if (!report.passed) process.exitCode = 1;
}
