import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { AppAppearance } from "@marion/contracts/app-appearance";
import { translateFor } from "@marion/i18n";
import type { Page } from "playwright-core";
import {
  dismissDesktopToasts,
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
const PHONE_THEMES = ["dark", "light"] as const satisfies readonly AppAppearance[];
type PhoneTheme = (typeof PHONE_THEMES)[number];

interface FlowResult {
  name: string;
  width: number;
  theme: PhoneTheme;
  passed: boolean;
  screenshot: string | null;
  detail?: unknown;
  error?: string;
}

const report: {
  flows: FlowResult[];
  desktop: Array<{ theme: string; state: string; screenshot: string; text: string }>;
  push: { passed?: boolean; served?: Record<string, string>; iconPixels?: number };
  pairing: { voidedAfterFiveTries?: boolean; unpairedThisPhone?: boolean };
  skipped: Array<{ name: string; width: number; reason: string }>;
  passed: boolean;
  error?: string;
} = { flows: [], desktop: [], push: {}, pairing: {}, skipped: [], passed: false };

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
    const conversation = document.querySelector<HTMLElement>(".conversation-scroll");
    const conversationOverflow = conversation ? conversation.scrollWidth - conversation.clientWidth : 0;
    return { scrollWidth: document.documentElement.scrollWidth, width, conversationOverflow, small: small.slice(0, 8) };
  });
}

interface PhoneRun {
  page: Page;
  width: number;
  theme: PhoneTheme;
}

async function flow(phone: PhoneRun, name: string, action: () => Promise<unknown>): Promise<void> {
  const { page, width, theme } = phone;
  const screenshot = join(OUT, `phone-${theme}-${width}-${name}.png`);
  const result: FlowResult = { name, width, theme, passed: false, screenshot: null };
  report.flows.push(result);
  try {
    const detail = await action();
    await page.waitForTimeout(450);
    await page.screenshot({ path: screenshot });
    result.screenshot = screenshot;
    const measured = await layout(page);
    result.detail = { ...(detail === undefined ? {} : { result: detail }), layout: measured };
    assert.ok(measured.scrollWidth <= width, `${name} at ${width} px scrolls sideways (${measured.scrollWidth} px).`);
    assert.ok(measured.conversationOverflow <= 1, `${name} at ${width} px has a chat wider than the phone.`);
    result.passed = true;
  } catch (error) {
    result.error = error instanceof Error ? error.message.split("\n")[0] : String(error);
    await page.screenshot({ path: screenshot }).catch(() => undefined);
    result.screenshot = screenshot;
  }
}

async function waitForRefused(page: Page, fill: () => Promise<void>): Promise<void> {
  const answered = page.waitForResponse(
    (response) => response.url().endsWith("/pair") && response.request().method() === "POST",
  );
  await fill();
  await answered;
  await page.locator('body[data-state="refused"] #code').waitFor();
}

function sampleNavigation(page: Page): Promise<string[]> {
  return page.evaluate(
    () =>
      new Promise<string[]>((done) => {
        const frames: string[] = [];
        const start = performance.now();
        const tick = () => {
          const shown = [
            ...document.querySelectorAll<HTMLElement>(".simple-shell > :is(.simple-sidebar, .simple-main)"),
          ]
            .filter((element) => getComputedStyle(element).display !== "none")
            .map((element) => `${element.className.split(" ")[0]}:${Math.round(element.getBoundingClientRect().x)}`);
          frames.push(shown.join(" "));
          if (performance.now() - start < 900) requestAnimationFrame(tick);
          else done(frames);
        };
        requestAnimationFrame(tick);
      }),
  );
}

function slidIn(frames: readonly string[], part: string): boolean {
  const offsets = frames
    .map((frame) => frame.split(" ").find((entry) => entry.startsWith(`${part}:`)))
    .filter((entry): entry is string => entry !== undefined)
    .map((entry) => Number(entry.split(":")[1]));
  const moved = offsets.some((offset) => offset !== 0);
  const settled = offsets.at(-1) === 0;
  const steady = offsets.every((offset, index) => index === 0 || Math.abs(offset) <= Math.abs(offsets[index - 1] ?? 0));
  return moved && settled && steady;
}

async function sendInChat(page: Page, text: string): Promise<void> {
  const composer = page.getByRole("textbox", { name: "Message Chief" });
  await composer.click();
  await page.keyboard.type(text);
  await page.keyboard.press("Enter");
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

async function phonePass(
  run: PhoneRealPage,
  theme: PhoneTheme,
  width: number,
  height: number,
  photo: string,
): Promise<void> {
  const context = await run.newPhone(width, height, theme);
  const page = await context.newPage();
  const phone: PhoneRun = { page, width, theme };
  const problems: string[] = [];
  page.on("pageerror", (error) => {
    if (!error.message.startsWith("ResizeObserver loop")) problems.push(error.message);
  });
  await flow(phone, "pair-page", async () => {
    await page.goto(`${run.base}/pair`);
    assert.equal(await page.locator("#code").getAttribute("inputmode"), "numeric");
    assert.equal(await page.locator("#code").getAttribute("autocomplete"), "one-time-code");
  });
  await flow(phone, "pair-wrong-code", async () => {
    await waitForRefused(page, () => page.locator("#code").fill("1234 5678"));
    const pair = await page.locator(".primary").boundingBox();
    assert.ok(pair && pair.y + pair.height <= height, "The Pair button is not fully on screen.");
    assert.equal(await page.locator(".primary").count(), 1, "The pairing page shows more than one button.");
  });
  await pairPhone(run, page);
  await page.waitForTimeout(1_500);
  await dismissNotices(page);
  await flow(phone, "chat-list", async () => {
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
  await flow(phone, "chat", async () => {
    const motion = sampleNavigation(page);
    await openChief(page);
    assert.ok(slidIn(await motion, "simple-main"), "The chat does not slide in smoothly.");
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
  await flow(phone, "send-message", async () => {
    const composer = page.getByRole("textbox", { name: "Message Chief" });
    await composer.click();
    await page.keyboard.type(`Hello from the phone at ${width} px`);
    await page.keyboard.press("Enter");
    await page.getByText(`Hello from the phone at ${width} px`).first().waitFor({ timeout: 15_000 });
    await page.waitForTimeout(800);
  });
  await flow(phone, "live-answer", async () => {
    await page.getByText("Request flow").last().waitFor({ timeout: 30_000 });
  });
  await flow(phone, "work-steps", async () => {
    const steps = page.locator(".agent-steps-summary").last();
    await steps.waitFor({ timeout: 30_000 });
    await steps.click();
    await page.getByText("ls -la").first().waitFor({ timeout: 8_000 });
  });
  await page.keyboard.press("Escape");
  await page.getByText("ls -la").first().waitFor({ state: "hidden", timeout: 8_000 });
  await flow(phone, "photo-upload", async () => {
    const chooser = page.waitForEvent("filechooser", { timeout: 8_000 });
    await page.getByRole("button", { name: t("composer.add.label") }).click();
    await page.getByRole("menuitem", { name: t("composer.add.files") }).click();
    await (await chooser).setFiles(photo);
    await page.getByText("phone-photo", { exact: false }).first().waitFor({ timeout: 15_000 });
  });
  await flow(phone, "photo-sent", async () => {
    const composer = page.getByRole("textbox", { name: "Message Chief" });
    await composer.click();
    await page.keyboard.type("Here is a photo");
    await page.keyboard.press("Enter");
    await page.getByText("Here is a photo").first().waitFor({ timeout: 15_000 });
  });
  await flow(phone, "question-card", async () => {
    await sendInChat(page, "CARD:ask");
    await page.getByText("Ship the release tonight?").last().waitFor({ timeout: 20_000 });
    await page.getByText("Ship the release tonight?").last().scrollIntoViewIfNeeded();
    const pending = page.locator("[data-card-id] .question-prompt-bubble").last();
    await pending.waitFor({ timeout: 20_000 });
    const cardId = await pending.evaluate(
      (card) => card.closest("[data-card-id]")?.getAttribute("data-card-id") ?? null,
    );
    assert.ok(cardId?.startsWith("prompt:chief:"), "The open question card has no stable prompt id.");
    return { cardId };
  });
  await page.getByRole("radio", { name: /Yes/u }).last().check({ force: true });
  await page
    .getByRole("button", { name: t("common.done"), exact: true })
    .last()
    .click();
  await flow(phone, "approval-card", async () => {
    await page.waitForTimeout(1_000);
    await sendInChat(page, "CARD:approve");
    await page.getByText("rm -rf dist").last().waitFor({ timeout: 20_000 });
    await page.getByText("rm -rf dist").last().scrollIntoViewIfNeeded();
  });
  await page.getByRole("button", { name: "Allow", exact: true }).last().click();
  await flow(phone, "waiting-for-replies", async () => {
    await page.waitForTimeout(1_000);
    await sendInChat(page, "CARD:wait AGENT:research");
    await page.locator(".awaiting-replies-item").first().waitFor({ timeout: 20_000 });
    const item = await page.locator(".awaiting-replies-item").first().boundingBox();
    assert.ok(item && item.x >= 0 && item.x + item.width <= width + 1, "Waiting for replies is wider than the phone.");
  });
  await flow(phone, "mission-card", async () => {
    await run.desktop.evaluate(async () => {
      const mission = await window.marion.missions.create({
        agentId: "chief",
        objective: "Ship the nightly report before 7 AM.",
        criteria: ["The report builds.", "The numbers match the dashboard."],
        deadline: new Date(Date.now() + 8 * 3_600_000).toISOString(),
        budget: { kind: "plan-percent", limit: 20 },
      });
      await window.marion.missions.act({ missionId: mission.id, action: "start" });
    });
    await page.locator(".mission-composer-card").waitFor({ timeout: 20_000 });
  });
  await run.desktop.evaluate(async () => {
    for (const mission of await window.marion.missions.list("chief"))
      await window.marion.missions.act({ missionId: mission.id, action: "stop" }).catch(() => undefined);
  });
  await page.locator(".mission-composer-card").waitFor({ state: "hidden", timeout: 20_000 });
  await flow(phone, "agent-settings", async () => {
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
  await flow(phone, "role", async () => {
    const role = page.getByText("Builder + Reporter").first();
    await role.waitFor({ timeout: 8_000 });
    await role.evaluate((element) => element.scrollIntoView({ block: "start" }));
  });
  await flow(phone, "routines", async () => {
    const routines = page
      .getByRole("button", { name: new RegExp(`^${t("agentSettings.links.routines")}`, "u") })
      .first();
    await routines.scrollIntoViewIfNeeded();
    await routines.click();
    await page.getByText("Morning launch brief").first().waitFor({ timeout: 8_000 });
  });
  const motion = sampleNavigation(page);
  await backToChats(page);
  const backMotion = await motion;
  report.flows.push({
    name: "back-motion",
    width,
    theme,
    passed: slidIn(backMotion, "simple-sidebar"),
    screenshot: null,
    detail: backMotion.filter((_, index) => index % 4 === 0),
  });
  for (const [name, label] of [
    ["tasks", t("app.rail.tasks")],
    ["sessions", t("app.rail.sessions")],
    ["usage", t("app.rail.usage")],
  ] as const) {
    await flow(phone, name, async () => {
      await page.getByRole("button", { name: label, exact: true }).click();
      await page.getByRole("button", { name: t("app.simple.backToChats") }).waitFor();
      await page.waitForTimeout(1_000);
    });
    await backToChats(page);
  }
  const marionCode = page.getByRole("button", { name: t("app.rail.switchToMarionCode") });
  if (await marionCode.isVisible()) {
    await flow(phone, "marion-code", async () => {
      await marionCode.click();
      await page.waitForTimeout(2_000);
    });
    await backToChats(page);
  } else {
    report.skipped.push({ name: "marion-code", width, reason: "The phone page does not offer Marion Code." });
  }
  await flow(phone, "settings", async () => {
    await page.getByRole("button", { name: t("app.rail.settings") }).click();
    await page.getByRole("tab", { name: t("settings.tab.phone.title") }).click();
    await page.getByText(t("settings.phone.this.paired")).first().waitFor();
    assert.equal(await page.locator(".phone-access-code-digits").count(), 0, "The phone shows a pairing code.");
    await page
      .getByRole("button", { name: t("settings.phone.this.unpair") })
      .first()
      .waitFor();
    const modal = await page.locator(".simple-settings-modal").boundingBox();
    assert.ok(modal && modal.width >= width - 2, "The settings sheet does not fill the phone width.");
    const refused = await page.evaluate(async () => {
      const outcomes: string[] = [];
      const calls = [
        () => window.marion.phoneAccess.getStatus(),
        () => window.marion.phoneAccess.resetPairing(),
        () => window.marion.phoneAccess.getAlertSettings(),
      ];
      for (const call of calls) {
        try {
          await call();
          outcomes.push("allowed");
        } catch (error) {
          outcomes.push(error instanceof Error ? error.message : String(error));
        }
      }
      return outcomes;
    });
    assert.ok(
      refused.every((outcome) => outcome.includes("PhoneChannelUnavailable")),
      `The phone can read pairing secrets or alert destinations: ${refused.join(" | ")}`,
    );
    return { refused };
  });
  await page
    .getByRole("button", { name: t("common.done") })
    .click()
    .catch(() => undefined);
  await flow(phone, "refresh-in-place", async () => {
    const before = await page.evaluate(() => {
      document.documentElement.dataset.refreshMarker = "kept";
      const count = document.getElementById("root")?.childElementCount ?? 0;
      window.dispatchEvent(new Event("marion-phone:refresh-data"));
      return count;
    });
    assert.ok(before > 0, "The app was not shown before the refresh.");
    await page.waitForTimeout(1_000);
    await page.waitForFunction((count) => document.getElementById("root")?.childElementCount === count, before, {
      timeout: 20_000,
    });
    await page.getByText("Chief").first().waitFor({ timeout: 20_000 });
    assert.equal(
      await page.evaluate(() => document.documentElement.dataset.refreshMarker),
      "kept",
      "The refresh reloaded the page.",
    );
  });
  report.flows.push({
    name: "page-errors",
    width,
    theme,
    passed: problems.length === 0,
    screenshot: null,
    detail: problems,
  });
  await context.close();
}

async function desktopShot(run: PhoneRealPage, theme: string, state: string, expected: string): Promise<void> {
  const desktop = run.desktop;
  await openDesktopPhoneSettings(desktop);
  await desktop.getByRole("tab", { name: t("settings.tab.general.title"), exact: true }).click();
  await desktop.getByRole("tab", { name: t("settings.tab.phone.title"), exact: true }).click();
  await desktop.getByText(expected).first().waitFor({ timeout: 15_000 });
  await dismissDesktopToasts(desktop);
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
    await dismissDesktopToasts(desktop);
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
  for (let attempt = 0; attempt < 5; attempt += 1)
    await waitForRefused(page, () => page.locator("#code").fill(attempt === 4 ? "0000 0001" : "0000 0000"));
  const afterWrongTries = await readShortCode(run.desktop, first);
  assert.notEqual(afterWrongTries, first, "The code stays the same after 5 wrong tries.");
  await page.locator("#code").fill(first);
  assert.ok(page.url().endsWith("/pair"), "A voided code still pairs.");
  report.pairing.voidedAfterFiveTries = true;
  await pairPhone(run, page);
  const later = page.getByRole("button", { name: t("webClient.phone.install.later") });
  if (await later.isVisible().catch(() => false)) await later.click();
  await page.getByRole("button", { name: t("app.rail.settings") }).click();
  await page.getByRole("tab", { name: t("settings.tab.phone.title") }).click();
  await page
    .getByRole("button", { name: t("settings.phone.this.unpair") })
    .first()
    .click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: t("settings.phone.this.unpair") })
    .click();
  await page.waitForURL(`${run.base}/pair`);
  await page.goto(`${run.base}/`);
  await page.locator("#code").waitFor();
  report.pairing.unpairedThisPhone = true;
  await context.close();
}

async function pushPath(run: PhoneRealPage): Promise<void> {
  const state = await run.tailscale.read();
  assert.ok(Object.values(state.served).includes(run.base), "Tailscale Serve does not point at the phone server.");
  report.push.served = state.served;
  const worker = await fetch(`${run.base}/sw.js`);
  assert.equal(worker.status, 200);
  assert.equal(worker.headers.get("service-worker-allowed"), "/");
  assert.match(await worker.text(), /addEventListener\("push"/u);
  const manifest = await (await fetch(`${run.base}/__marion/manifest.webmanifest`)).json();
  assert.equal(manifest.display, "standalone");
  assert.ok(manifest.icons.some((icon: { src: string }) => icon.src === "/__marion/icon-192.png"));
  const icon = await fetch(`${run.base}/__marion/icon-192.png`);
  assert.equal(icon.headers.get("content-type"), "image/png");
  const png = Buffer.from(await icon.arrayBuffer());
  assert.equal(png.subarray(1, 4).toString("latin1"), "PNG");
  report.push.iconPixels = png.readUInt32BE(16);
  assert.equal(report.push.iconPixels, 192);
  const key = await run.desktop.evaluate(() => window.marion.phoneAccess.pushKey());
  assert.equal(Buffer.from(key.publicKey, "base64url").length, 65);
  const again = await run.desktop.evaluate(() => window.marion.phoneAccess.pushKey());
  assert.equal(again.publicKey, key.publicKey, "The push key changes between two reads.");
  const none = await run.desktop.evaluate(() => window.marion.phoneAccess.sendTestAlert({ channel: "push" }));
  assert.equal(none.deliveries[0]?.outcome, "skipped", "A test push with no iPhone is not skipped.");
  report.push.passed = true;
}

const root = await mkdtemp(join(tmpdir(), "marion-phone-real-"));
let run: PhoneRealPage | null = null;
try {
  run = await startPhoneRealPage({ root });
  await pushPath(run);
  if (!process.argv.includes("--push-only")) {
    const photo = makeHeicPhoto(root);
    await pairingChecks(run);
    for (const theme of PHONE_THEMES) {
      await run.desktop.evaluate((appearance) => window.marion.setAppAppearancePreference({ appearance }), theme);
      for (const size of SIZES) await phonePass(run, theme, size.width, size.height, photo);
    }
    await desktopStates(run);
  }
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
  for (const entry of failed)
    process.stdout.write(`  FAIL ${entry.theme} ${entry.width} ${entry.name}: ${entry.error ?? ""}\n`);
  for (const entry of report.skipped) process.stdout.write(`  SKIP ${entry.width} ${entry.name}: ${entry.reason}\n`);
  if (report.error) process.stdout.write(`${report.error}\n`);
  if (!report.passed) process.exitCode = 1;
}
