import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { translateFor } from "@marion/i18n";
import type { Frame, Page } from "playwright-core";
import { InspectorClient } from "./dev-automation/inspector-client";
import { findAvailablePort } from "./dev-services";
import { type PhoneRealPage, startPhoneRealPage } from "./phone-real-page-harness";

const OUT = resolve(import.meta.dirname, "../.marion-build/ui-polish-e2e");
const t = translateFor("en");
const ELECTRON = `(process.mainModule ? process.mainModule.require("electron") : require("electron"))`;
const LINUX_OVERVIEW = "linux-computer:overview";
const FAKE_LINUX_ERROR = "Fake Docker check failure";

interface Check {
  name: string;
  passed: boolean;
  detail: string;
  screenshot?: string;
}

const report: { checks: Check[]; passed: boolean; error?: string } = { checks: [], passed: false };
mkdirSync(OUT, { recursive: true });

async function check(page: Page, name: string, body: () => Promise<string>): Promise<void> {
  const entry: Check = { name, passed: false, detail: "" };
  report.checks.push(entry);
  try {
    entry.detail = await body();
    entry.passed = true;
  } catch (error) {
    entry.detail = error instanceof Error ? (error.message.split("\n")[0] ?? error.message) : String(error);
  }
  const screenshot = join(OUT, `${name.replace(/[^a-z0-9]+/giu, "-").toLowerCase()}.png`);
  await page.screenshot({ path: screenshot }).catch(() => undefined);
  entry.screenshot = screenshot;
  await recover(page).catch(() => undefined);
  process.stdout.write(`${entry.passed ? "PASS" : "FAIL"} ${name}: ${entry.detail}\n`);
}

function expect(condition: boolean, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

async function until<T>(what: string, probe: () => Promise<T | null | false>, timeoutMs = 10_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe().catch(() => null);
    if (value !== null && value !== false) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}.`);
    await new Promise((done) => setTimeout(done, 100));
  }
}

const marionCodeOpen = (page: Page) =>
  page.evaluate(() => document.querySelector(".app-window-marion-code-open") !== null);

async function setAppearance(page: Page, appearance: "light" | "soft" | "dark"): Promise<void> {
  await page.evaluate((value) => window.marion.setAppAppearancePreference({ appearance: value }), appearance);
  const scheme = appearance === "dark" ? "dark" : "light";
  await until(`the ${appearance} theme`, () =>
    page.evaluate(
      ([wanted, tone]) =>
        document.documentElement.dataset.marionColorScheme === wanted &&
        (tone !== "soft" || document.documentElement.dataset.marionTone === "soft"),
      [scheme, appearance] as const,
    ),
  );
  await page.waitForTimeout(400);
}

async function setUiMode(page: Page, mode: "simple" | "advanced"): Promise<void> {
  const simple = await page.evaluate(() => document.querySelector(".app-window-simple") !== null);
  if (simple === (mode === "simple")) return;
  const label = mode === "simple" ? t("app.rail.switchToSimple") : t("app.rail.switchToAdvanced");
  await page.getByRole("button", { name: label }).first().click();
  await until(`${mode} mode`, () =>
    page.evaluate((wanted) => (document.querySelector(".app-window-simple") !== null) === wanted, mode === "simple"),
  );
  await page.waitForTimeout(500);
}

async function closeSettings(page: Page): Promise<void> {
  await page.mouse.click(5, 300);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const open = await page.evaluate(() => document.querySelector(".settings-page") !== null);
    if (!open) return;
    await page.keyboard.press("Escape");
    await page.waitForTimeout(400);
  }
}

async function recover(page: Page): Promise<void> {
  await page.keyboard.press("Escape");
  await page.mouse.move(700, 450);
  if (await page.evaluate(() => document.querySelector(".app-window-simple") !== null))
    await setUiMode(page, "advanced");
  if (await marionCodeOpen(page)) {
    await page.evaluate(() => {
      const iframe = document.querySelector(".marion-code-frame");
      if (iframe instanceof HTMLElement) iframe.blur();
    });
    await page.keyboard.press("Meta+Shift+KeyM");
    await until("Marion Code to close", async () => !(await marionCodeOpen(page)), 5_000).catch(() => undefined);
  }
  await closeSettings(page);
}

async function marionCodeFrame(page: Page): Promise<Frame> {
  return until(
    "the Marion Code page",
    async () => {
      const ready = await page.evaluate(
        () => document.querySelector(".marion-code-frame")?.getAttribute("data-ready") === "true",
      );
      if (!ready) return null;
      const element = await page.$(".marion-code-frame");
      return (await element?.contentFrame()) ?? null;
    },
    90_000,
  );
}

async function openMarionCode(page: Page): Promise<Frame> {
  const button = page.getByRole("button", { name: t("app.rail.switchToMarionCode") }).first();
  await button.focus();
  await button.click();
  await until("Marion Code to open", () => marionCodeOpen(page));
  const frame = await marionCodeFrame(page);
  await page.waitForTimeout(500);
  return frame;
}

async function focusInsideFrame(page: Page, frame: Frame): Promise<void> {
  await frame.evaluate(() => {
    const target =
      document.querySelector<HTMLElement>("[contenteditable=true], textarea, input") ??
      document.querySelector<HTMLElement>("button");
    target?.focus();
  });
  await until("the focus inside Marion Code", () => page.evaluate(() => document.activeElement?.tagName === "IFRAME"));
}

const codeText = (frame: Frame) =>
  frame.evaluate(() => document.querySelector("[contenteditable=true]")?.textContent?.trim() ?? "");

const hasCodeTextBox = (frame: Frame) =>
  frame.evaluate(() => document.querySelector("[contenteditable=true]") !== null);

async function startMarionCodeDraft(page: Page): Promise<void> {
  const frame = await openMarionCode(page);
  if (!(await hasCodeTextBox(frame))) await frame.getByRole("button", { name: "Start without a project" }).click();
  await until("a Marion Code draft", () => hasCodeTextBox(frame), 20_000);
  await page.waitForTimeout(1_000);
  await page.keyboard.press("Meta+Shift+KeyM");
  await until("Marion Code to close", async () => !(await marionCodeOpen(page)));
}

async function typingStaysInChat(page: Page): Promise<string> {
  await startMarionCodeDraft(page);
  await page.reload();
  const chat = page.locator(".app-window [role=textbox][contenteditable=true]").first();
  await chat.waitFor({ timeout: 60_000 });
  await chat.click();
  await page.keyboard.press("Meta+KeyA");
  await page.keyboard.press("Backspace");
  let typed = "";
  const type = async (untilMs: number) => {
    while (Date.now() < untilMs) {
      const letter = "abcdefghij"[typed.length % 10] ?? "a";
      await page.keyboard.press(letter);
      typed += letter;
      await page.waitForTimeout(40);
    }
  };
  const loadDeadline = Date.now() + 60_000;
  const ready = () =>
    page.evaluate(() => document.querySelector(".marion-code-frame")?.getAttribute("data-ready") === "true");
  while (!(await ready())) {
    expect(Date.now() < loadDeadline, "The hidden Marion Code page did not load.");
    await type(Date.now() + 500);
  }
  const code = await marionCodeFrame(page);
  await type(Date.now() + 5_000);
  expect(await hasCodeTextBox(code), "The hidden Marion Code page has no text box, so this check proves nothing.");
  const whileLoading = { typed: typed.length, arrived: (await chat.innerText()).trim() === typed };
  expect(whileLoading.arrived, `The chat lost letters while Marion Code loaded: ${JSON.stringify(whileLoading)}.`);
  await code.evaluate(() => document.querySelector<HTMLElement>("[contenteditable=true], textarea, input")?.focus());
  await page.waitForTimeout(200);
  await type(Date.now() + 1_000);
  expect((await chat.innerText()).trim() === typed, "The hidden Marion Code page took the keys.");
  const hidden = await codeText(code);
  expect(hidden === "", `The hidden Marion Code page holds ${hidden.length} letters.`);
  await page.keyboard.press("Meta+KeyA");
  await page.keyboard.press("Backspace");
  return JSON.stringify({ typed: typed.length, lost: 0, hiddenPage: hidden.length });
}

async function openingFocusesMarionCode(page: Page): Promise<string> {
  const frame = await openMarionCode(page);
  await until("the cursor in the Marion Code text box", () =>
    frame.evaluate(() => document.hasFocus() && document.activeElement?.getAttribute("contenteditable") === "true"),
  );
  await page.keyboard.press("z");
  const text = await until("the typed letter in Marion Code", async () => (await codeText(frame)) || null);
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Meta+Shift+KeyM");
  await until("Marion Code to close", async () => !(await marionCodeOpen(page)));
  return JSON.stringify({ text });
}

function luminance(rgb: readonly number[]): number {
  const [r = 0, g = 0, b = 0] = rgb.map((value) => {
    const channel = value / 255;
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: readonly number[], b: readonly number[]): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return Math.round((((light ?? 0) + 0.05) / ((dark ?? 0) + 0.05)) * 100) / 100;
}

async function newButtonColors(
  page: Page,
): Promise<{ fill: number[]; ink: number[]; ground: number[]; opacity: number }> {
  return page.evaluate(() => {
    const parse = (value: string): number[] => {
      const parts = value.match(/[\d.]+/gu)?.map(Number) ?? [0, 0, 0, 0];
      return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0, parts[3] ?? 1];
    };
    const over = (top: number[], below: number[]): number[] => {
      const alpha = top[3] ?? 1;
      return [0, 1, 2].map((index) => (top[index] ?? 0) * alpha + (below[index] ?? 0) * (1 - alpha)).concat(1);
    };
    const groundOf = (element: Element | null): number[] => {
      const layers: number[][] = [];
      for (let node = element; node; node = node.parentElement) {
        const color = parse(getComputedStyle(node).backgroundColor);
        if ((color[3] ?? 0) > 0) layers.push(color);
        if ((color[3] ?? 0) >= 1) break;
      }
      return layers.reduceRight((below, top) => over(top, below), [255, 255, 255, 1]);
    };
    const button = document.querySelector<HTMLElement>(".sidebar-new-button");
    if (!button) throw new Error("No sidebar + button.");
    const style = getComputedStyle(button);
    const ground = groundOf(button.parentElement);
    return {
      fill: over(parse(style.backgroundColor), ground).slice(0, 3),
      ink: parse(style.color).slice(0, 3),
      ground: ground.slice(0, 3),
      opacity: Number(style.opacity),
    };
  });
}

async function linuxErrorRetry(run: PhoneRealPage, inspector: InspectorClient): Promise<string> {
  const page = run.desktop;
  await inspector.evaluate(`(() => {
    const { ipcMain } = ${ELECTRON};
    globalThis.__polishLinuxOverview = ipcMain._invokeHandlers.get(${JSON.stringify(LINUX_OVERVIEW)});
    ipcMain.removeHandler(${JSON.stringify(LINUX_OVERVIEW)});
    ipcMain.handle(${JSON.stringify(LINUX_OVERVIEW)}, () => { throw new Error(${JSON.stringify(FAKE_LINUX_ERROR)}); });
    return true;
  })()`);
  try {
    await page.keyboard.press("Meta+Comma");
    await page.getByRole("tab", { name: t("settings.tab.linuxComputer.title"), exact: true }).click();
    const alert = page.getByRole("alert").filter({ hasText: FAKE_LINUX_ERROR });
    await alert.waitFor({ timeout: 10_000 });
    const retry = alert.getByRole("button", { name: t("common.retry") });
    expect(await retry.isVisible(), "The error has no Retry button.");
    await inspector.evaluate(`(() => {
      const { ipcMain } = ${ELECTRON};
      ipcMain.removeHandler(${JSON.stringify(LINUX_OVERVIEW)});
      ipcMain._invokeHandlers.set(${JSON.stringify(LINUX_OVERVIEW)}, globalThis.__polishLinuxOverview);
      return true;
    })()`);
    await retry.click();
    await alert.waitFor({ state: "detached", timeout: 15_000 });
    await page.locator('[data-settings-row="settings.linuxComputer.docker.title"]').waitFor({ timeout: 15_000 });
    return "The error and Retry show with no overview, and Retry loads the tab.";
  } finally {
    await inspector.evaluate(`(() => {
      const { ipcMain } = ${ELECTRON};
      if (!ipcMain._invokeHandlers.has(${JSON.stringify(LINUX_OVERVIEW)}) && globalThis.__polishLinuxOverview)
        ipcMain._invokeHandlers.set(${JSON.stringify(LINUX_OVERVIEW)}, globalThis.__polishLinuxOverview);
      return true;
    })()`);
    await closeSettings(page);
  }
}

async function shortcutClosesMarionCode(
  page: Page,
  key: string,
  inside: boolean,
  shown: () => Promise<boolean>,
): Promise<string> {
  const frame = await openMarionCode(page);
  if (inside) await focusInsideFrame(page, frame);
  await page.keyboard.press(key);
  await until("Marion Code to close", async () => !(await marionCodeOpen(page)));
  await until("the asked page", shown);
  return JSON.stringify({ key, focusInside: inside });
}

const settingsShown = (page: Page) => () =>
  page.evaluate(() => {
    const settings = document.querySelector(".settings-page");
    return settings !== null && settings.getClientRects().length > 0;
  });

const keyboardTabShown = (page: Page) => () =>
  page
    .getByRole("tab", { name: t("settings.tab.keyboard.title"), exact: true })
    .getAttribute("aria-selected")
    .then((selected) => selected === "true");

async function tooltipChecks(page: Page): Promise<string> {
  const rail = page.getByRole("button", { name: t("app.rail.usage"), exact: true }).first();
  await page.mouse.move(600, 400);
  await page.keyboard.press("Shift");
  await rail.focus();
  await page
    .getByRole("tooltip")
    .filter({ hasText: t("app.rail.usage") })
    .first()
    .waitFor({ state: "visible" });
  const keyboard = await page.evaluate(() => ({
    tooltip: document.querySelector("[role=tooltip]") !== null,
    blocked: document.documentElement.hasAttribute("data-label-open"),
  }));
  expect(keyboard.tooltip, "Keyboard focus did not show the label.");
  expect(!keyboard.blocked, "A label for keyboard focus blocks embedded pages.");
  await page.evaluate(() => {
    const active = document.activeElement;
    if (active instanceof HTMLElement) active.blur();
  });
  const box = await rail.boundingBox();
  expect(box !== null, "The rail button has no box.");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  const hovered = await until("the hover label", () =>
    page.evaluate(() => document.documentElement.hasAttribute("data-label-open")),
  );
  await page.mouse.move(700, 450);
  await page.evaluate(() =>
    document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse" })),
  );
  const pressed = await page.evaluate(() => document.documentElement.hasAttribute("data-label-open"));
  expect(!pressed, "A pointer press did not free embedded pages.");
  return JSON.stringify({ keyboard, hovered, freedOnPress: !pressed });
}

async function contrastChecks(page: Page): Promise<string> {
  const results: string[] = [];
  const dark = { fill: [240, 240, 240], ink: [20, 20, 20], hover: [220, 220, 220] };
  for (const appearance of ["light", "soft", "dark"] as const) {
    await setAppearance(page, appearance);
    await page.mouse.move(700, 500);
    await page.waitForTimeout(300);
    const rest = await newButtonColors(page);
    const button = page.locator(".sidebar-new-button").first();
    await button.hover();
    await page.waitForTimeout(400);
    const hover = await newButtonColors(page);
    await page.mouse.down();
    await page.waitForTimeout(250);
    const press = await newButtonColors(page);
    await page.mouse.move(700, 500);
    await page.mouse.up();
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
    const measured = {
      restFillOnSidebar: contrast(rest.fill, rest.ground),
      restIcon: contrast(rest.ink, rest.fill),
      hoverFillOnSidebar: contrast(hover.fill, hover.ground),
      hoverIcon: contrast(hover.ink, hover.fill),
      pressOpacity: press.opacity,
      rest,
      hover,
    };
    results.push(JSON.stringify({ appearance, ...measured }));
    await page.screenshot({ path: join(OUT, `new-button-${appearance}.png`), clip: await sidebarClip(page) });
    if (appearance === "dark") {
      expect(rest.fill.join() === dark.fill.join(), `Dark rest fill changed: ${rest.fill.join()}`);
      expect(rest.ink.join() === dark.ink.join(), `Dark icon changed: ${rest.ink.join()}`);
      expect(hover.fill.join() === dark.hover.join(), `Dark hover fill changed: ${hover.fill.join()}`);
      continue;
    }
    expect(measured.restFillOnSidebar >= 3, `${appearance}: the button at rest is ${measured.restFillOnSidebar}:1.`);
    expect(measured.restIcon >= 4.5, `${appearance}: the icon at rest is ${measured.restIcon}:1.`);
    expect(measured.hoverFillOnSidebar >= 3, `${appearance}: the button on hover is ${measured.hoverFillOnSidebar}:1.`);
    expect(measured.hoverIcon >= 4.5, `${appearance}: the icon on hover is ${measured.hoverIcon}:1.`);
  }
  await setAppearance(page, "dark");
  return results.join(" ");
}

async function sidebarClip(page: Page) {
  const box = await page.locator(".sidebar-new-button").first().boundingBox();
  if (!box) throw new Error("The sidebar button has no visible bounds.");
  return { x: Math.max(0, box.x - 220), y: Math.max(0, box.y - 20), width: 280, height: box.height + 40 };
}

async function focusOutlineChecks(page: Page): Promise<string> {
  const assets = join(import.meta.dirname, "../out/renderer/assets");
  const css = readdirSync(assets)
    .filter((name) => name.endsWith(".css"))
    .map((name) => readFileSync(join(assets, name), "utf8"));
  return page.evaluate((sheets) => {
    const wanted = [".subagents-row:focus-visible", ".provider-settings-usage-badge:focus-visible"];
    const found = new Map<string, string>();
    const walk = (rules: CSSRuleList) => {
      for (const rule of rules) {
        if (rule instanceof CSSStyleRule && wanted.includes(rule.selectorText))
          found.set(rule.selectorText, rule.style.cssText);
        if (rule instanceof CSSGroupingRule || rule instanceof CSSStyleRule) walk(rule.cssRules);
      }
    };
    for (const text of sheets) {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(text.replace(/@import[^;]+;/gu, ""));
      walk(sheet.cssRules);
    }
    const probes = new CSSStyleSheet();
    const results = wanted.map((selector, index) => {
      const declarations = found.get(selector);
      if (declarations === undefined) return { selector, style: "missing", width: "" };
      probes.insertRule(`.polish-focus-probe-${index} { ${declarations} }`);
      const probe = document.createElement("div");
      probe.className = `polish-focus-probe-${index}`;
      document.body.append(probe);
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, probes];
      const style = getComputedStyle(probe);
      const result = { selector, style: style.outlineStyle, width: style.outlineWidth };
      probe.remove();
      document.adoptedStyleSheets = document.adoptedStyleSheets.filter((sheet) => sheet !== probes);
      return result;
    });
    for (const outline of results)
      if (outline.style !== "solid" || outline.width !== "2px")
        throw new Error(`${outline.selector} draws no outline (${outline.style} ${outline.width}).`);
    return JSON.stringify(results);
  }, css);
}

async function firstGlide(page: Page): Promise<string> {
  await setUiMode(page, "simple");
  await page.reload();
  await page.locator(".simple-sidebar-scroll").waitFor({ timeout: 30_000 });
  await page.waitForTimeout(1_500);
  await page.evaluate(() => {
    const scroller = document.querySelector(".simple-sidebar-scroll");
    const root = document.documentElement;
    root.dataset.polishGlide = "";
    new MutationObserver(() => {
      const seen = new Set((root.dataset.polishGlide ?? "").split(" ").filter(Boolean));
      if (scroller?.hasAttribute("data-selection-gliding")) seen.add("gliding");
      if (scroller?.querySelector(".sidebar-selection-glider")) seen.add("glider");
      root.dataset.polishGlide = [...seen].join(" ");
    }).observe(scroller ?? document.body, { attributes: true, childList: true, subtree: true });
  });
  const rows = page.locator(".simple-bot-row");
  const count = await rows.count();
  expect(count >= 2, "Fewer than two bots in the Simple sidebar.");
  const active = await page.evaluate(() =>
    [...document.querySelectorAll(".simple-bot-row")].findIndex((row) => row.matches('[aria-current="page"]')),
  );
  await rows.nth(active === 0 ? 1 : 0).click();
  const seen = await until(
    "the first switch to glide",
    () => page.evaluate(() => document.documentElement.dataset.polishGlide || null),
    3_000,
  );
  return `First switch: ${seen}`;
}

async function marionCodeMotion(page: Page, frame: Frame): Promise<string> {
  const surface = await page.evaluate(() => {
    const element = document.querySelector(".marion-code-surface");
    return element ? getComputedStyle(element).transitionProperty : "";
  });
  expect(!surface.includes("grid-template-columns"), `The surface still lists ${surface}.`);
  const cdp = await page.context().newCDPSession(frame);
  await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  try {
    const collapsed = await frame.evaluate(() => {
      const probe = document.createElement("div");
      probe.className = "marion-agent-return-collapsed";
      probe.dataset.visible = "true";
      document.body.append(probe);
      const style = getComputedStyle(probe);
      const result = { property: style.transitionProperty, duration: style.transitionDuration };
      probe.remove();
      return result;
    });
    const durations = collapsed.duration.split(",").map((value) => Number.parseFloat(value));
    expect(
      collapsed.property === "none" || durations.every((value) => value === 0),
      `The collapsed return button still moves under reduced motion: ${collapsed.property} ${collapsed.duration}.`,
    );
    return JSON.stringify({ surface, collapsed });
  } finally {
    await cdp.send("Emulation.setEmulatedMedia", { features: [] });
    await cdp.detach();
  }
}

async function roleBadges(page: Page): Promise<string> {
  const resizer = page.locator(".left-panel-resizer").first();
  const box = await resizer.boundingBox();
  if (box) {
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x - 400, box.y + box.height / 2, { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(500);
  }
  const measured = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>(".agent-row .agent-role-badge")]
      .filter((badge) => badge.getClientRects().length > 0)
      .map((badge) => {
        const label = badge.querySelector("span[dir]");
        return {
          text: badge.textContent?.trim() ?? "",
          height: Math.round(badge.getBoundingClientRect().height),
          lines: label ? label.getClientRects().length : 1,
          sidebar: Math.round(document.querySelector(".sidebar")?.getBoundingClientRect().width ?? 0),
        };
      }),
  );
  expect(measured.length > 0, "No role badge in the sidebar.");
  for (const badge of measured)
    expect(badge.lines === 1 && badge.height <= 24, `The ${badge.text} badge wraps: ${JSON.stringify(badge)}.`);
  const first = page.locator(".agent-row .agent-role-badge").first();
  await first.hover();
  await page.waitForTimeout(1_200);
  const labels = await page.evaluate(
    () => [...document.querySelectorAll("[role=tooltip]")].filter((label) => label.getClientRects().length > 0).length,
  );
  expect(labels <= 1, `Hovering a role badge shows ${labels} labels.`);
  await page.mouse.move(700, 450);
  return JSON.stringify({ badges: measured, hoverLabels: labels });
}

const root = await mkdtemp(join(tmpdir(), "marion-ui-polish-"));
let run: PhoneRealPage | null = null;
let inspector: InspectorClient | null = null;
try {
  const inspectorPort = await findAvailablePort(9_791, new Set(), new Set());
  const earlierOptions = process.env.NODE_OPTIONS;
  process.env.NODE_OPTIONS = `--inspect=127.0.0.1:${inspectorPort}`;
  run = await startPhoneRealPage({ root }).finally(() => {
    if (earlierOptions === undefined) delete process.env.NODE_OPTIONS;
    else process.env.NODE_OPTIONS = earlierOptions;
  });
  inspector = await InspectorClient.connect(inspectorPort);
  const page = run.desktop;
  await page.setViewportSize({ width: 1280, height: 820 }).catch(() => undefined);
  await page
    .getByRole("button", { name: /^Chief[.,]/u })
    .first()
    .waitFor({ timeout: 60_000 });
  await setUiMode(page, "advanced");
  const app = run;
  const main = inspector;
  await check(page, "1 Linux computer error shows Retry with no overview and Retry works", () =>
    linuxErrorRetry(app, main),
  );
  await check(page, "3 Tooltips block frames only for pointer hover and free them on press", () => tooltipChecks(page));
  await check(page, "4 The sidebar + button reads in Light, Soft and Dark", () =>
    contrastChecks(page).finally(async () => {
      await page.keyboard.press("Escape");
      await setAppearance(page, "dark");
    }),
  );
  await check(page, "5 Focus outlines are valid", () => focusOutlineChecks(page));
  await check(page, "2 Cmd+, closes Marion Code first and opens Settings", async () => {
    const result = await shortcutClosesMarionCode(page, "Meta+Comma", false, settingsShown(page));
    await closeSettings(page);
    return result;
  });
  await check(page, "2 Cmd+/ closes Marion Code first and opens Shortcuts", async () => {
    const result = await shortcutClosesMarionCode(page, "Meta+Slash", false, keyboardTabShown(page));
    await closeSettings(page);
    return result;
  });
  await check(page, "2 The new bot shortcut closes Marion Code first", async () => {
    const result = await shortcutClosesMarionCode(page, "Meta+Shift+KeyE", false, async () =>
      page.evaluate(() => document.querySelector(".app-window-marion-code-open") === null),
    );
    await page.keyboard.press("Escape");
    return result;
  });
  await check(page, "2 Cmd+, from inside Marion Code closes it and opens Settings", async () => {
    const result = await shortcutClosesMarionCode(page, "Meta+Comma", true, settingsShown(page));
    await closeSettings(page);
    return result;
  });
  await check(page, "2 Cmd+/ from inside Marion Code closes it and opens Shortcuts", async () => {
    const result = await shortcutClosesMarionCode(page, "Meta+Slash", true, keyboardTabShown(page));
    await closeSettings(page);
    return result;
  });
  await check(page, "2 The mode switch closes Marion Code first", async () => {
    await openMarionCode(page);
    await page
      .getByRole("button", { name: t("app.rail.switchToSimple") })
      .first()
      .click();
    await until("Marion Code to close", async () => !(await marionCodeOpen(page)));
    const simple = await page.evaluate(() => document.querySelector(".app-window-simple") !== null);
    expect(simple, "The mode did not switch.");
    await setUiMode(page, "advanced");
    return JSON.stringify({ simple });
  });
  await check(page, "2 Closing Marion Code from inside returns the focus to its opener", async () => {
    const frame = await openMarionCode(page);
    await focusInsideFrame(page, frame);
    const frameUrl = frame.url();
    await page.keyboard.press("Meta+Shift+KeyM");
    await until("Marion Code to close", async () => !(await marionCodeOpen(page)));
    const focus = await until("the focus to come back", () =>
      page.evaluate(() => {
        const active = document.activeElement;
        if (!active || active === document.body || active.tagName === "IFRAME") return null;
        return active.getAttribute("aria-label") ?? active.className;
      }),
    );
    const sameFrame = page.frames().some((candidate) => candidate.url() === frameUrl);
    expect(sameFrame, "The Marion Code page was unloaded on close.");
    return JSON.stringify({ focus, marionCodeStillLoaded: sameFrame });
  });
  await check(page, "8 Marion Code motion leftovers are gone", async () => {
    const frame = await openMarionCode(page);
    const result = await marionCodeMotion(page, frame);
    await page
      .getByRole("button", { name: t("app.rail.switchToMarionAgent") })
      .first()
      .click();
    await until("Marion Code to close", async () => !(await marionCodeOpen(page)));
    return result;
  });
  await check(page, "9 Typing stays in the chat while the hidden Marion Code loads", () => typingStaysInChat(page));
  await check(page, "9 Opening Marion Code puts the cursor in its text box", () => openingFocusesMarionCode(page));
  await check(page, "Role badges stay on one line in a narrow sidebar", () => roleBadges(page));
  await check(page, "6 The first Simple chat switch glides", () => firstGlide(page));
  await setUiMode(page, "advanced");
  report.passed = report.checks.every((entry) => entry.passed);
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
} finally {
  inspector?.close();
  await run?.stop();
  await rm(root, { recursive: true, force: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  const failed = report.checks.filter((entry) => !entry.passed);
  process.stdout.write(
    `${report.passed ? "PASS" : "FAIL"} ui-polish-e2e: ${report.checks.length - failed.length}/${report.checks.length} checks\n`,
  );
  if (report.error) process.stdout.write(`${report.error}\n`);
  if (!report.passed) process.exitCode = 1;
}
