import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { translateFor } from "@marion/i18n";
import { type Browser, chromium, type Page } from "playwright-core";

const ROOT = resolve(import.meta.dirname, "..");
const OUT = resolve(ROOT, ".marion-build/screenshot-picker-e2e");
const t = translateFor("en");
const SHORTCUT = process.platform === "darwin" ? "Meta+Shift+KeyS" : "Control+Shift+KeyS";

interface Variant {
  scheme: "light" | "dark";
  mode: "advanced" | "simple";
  reducedMotion: boolean;
}

const VARIANTS: readonly Variant[] = [
  { scheme: "light", mode: "advanced", reducedMotion: false },
  { scheme: "dark", mode: "advanced", reducedMotion: true },
  { scheme: "light", mode: "simple", reducedMotion: true },
  { scheme: "dark", mode: "simple", reducedMotion: false },
];

interface CheckResult {
  name: string;
  passed: boolean;
  detail: string;
}

interface VariantReport extends Variant {
  checks: CheckResult[];
  pageErrors: string[];
  screenshot: string | null;
}

interface Report {
  storybook: string;
  passed: boolean;
  variants: VariantReport[];
  error: string | null;
}

function errorText(error: unknown): string {
  return error instanceof Error ? (error.stack ?? error.message) : String(error);
}

function storyUrl(base: URL, scheme: Variant["scheme"]): string {
  const url = new URL("iframe.html", `${base.href.replace(/\/$/u, "")}/`);
  url.searchParams.set("id", "app--playground");
  url.searchParams.set("viewMode", "story");
  url.searchParams.set("globals", `colorScheme:${scheme}`);
  return url.href;
}

const dialog = (page: Page) => page.getByRole("dialog", { name: t("composer.screenshots.title") });
const historyDialog = (page: Page) => page.getByRole("dialog", { name: t("composer.screenshots.allTitle") });

async function focusInDialog(page: Page): Promise<{ inside: boolean; label: string }> {
  return page.evaluate(() => {
    const active = document.activeElement;
    const inside = active instanceof Element && active.closest("[role=dialog]") !== null;
    const label = active?.getAttribute("aria-label") ?? active?.textContent?.trim() ?? active?.tagName ?? "";
    return { inside, label: label.slice(0, 60) };
  });
}

async function openPicker(page: Page): Promise<void> {
  await page.getByRole("textbox").first().click();
  const consent = page.getByRole("alertdialog", { name: t("settings.permissionPrompt.title.screenshotsFolder") });
  const shown = dialog(page).or(consent).first();
  const deadline = Date.now() + 30_000;
  while (!(await shown.isVisible()) && Date.now() < deadline) {
    await page.keyboard.press(SHORTCUT);
    await shown.waitFor({ state: "visible", timeout: 2_000 }).catch(() => undefined);
  }
  await shown.waitFor({ state: "visible", timeout: 1_000 });
  if (await consent.isVisible()) {
    await consent.getByRole("button", { name: t("settings.permissionPrompt.allow"), exact: true }).click();
    await consent.waitFor({ state: "detached" });
  }
  await dialog(page).waitFor({ state: "visible" });
  await page.getByRole("button", { name: t("composer.screenshots.browseAll"), exact: true }).waitFor();
  await page.waitForFunction(() => document.activeElement?.closest("[role=dialog]") != null);
  await page.evaluate(
    () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );
  assert.ok((await focusInDialog(page)).inside, "The picker must keep focus after the permission dialog closes.");
}

async function historyAndBack(page: Page, checks: CheckResult[], via: "pointer" | "keyboard"): Promise<void> {
  const history = page.getByRole("button", { name: t("composer.screenshots.browseAll"), exact: true });
  if (via === "pointer") await history.click();
  else {
    await history.focus();
    await page.keyboard.press("Enter");
  }
  await historyDialog(page).waitFor({ state: "visible" });
  const inHistory = await focusInDialog(page);
  checks.push({
    name: `${via}: focus stays in the dialog after History`,
    passed: inHistory.inside,
    detail: inHistory.label,
  });
  const back = page.getByRole("button", { name: t("composer.screenshots.back"), exact: true });
  if (via === "pointer") await back.click();
  else {
    await back.focus();
    await page.keyboard.press("Enter");
  }
  await dialog(page).waitFor({ state: "visible" });
  const afterBack = await focusInDialog(page);
  checks.push({
    name: `${via}: focus stays in the dialog after Back`,
    passed: afterBack.inside,
    detail: afterBack.label,
  });
}

async function tabCycle(page: Page, checks: CheckResult[]): Promise<void> {
  const seen = new Set<string>();
  let escaped = 0;
  for (let step = 0; step < 14; step += 1) {
    await page.keyboard.press(step % 4 === 3 ? "Shift+Tab" : "Tab");
    const focus = await focusInDialog(page);
    if (!focus.inside) escaped += 1;
    seen.add(focus.label);
  }
  checks.push({
    name: "Tab and Shift+Tab stay in the dialog",
    passed: escaped === 0 && seen.size > 1,
    detail: `${escaped} escapes, ${seen.size} distinct stops`,
  });
}

async function runVariant(browser: Browser, base: URL, variant: Variant): Promise<VariantReport> {
  const report: VariantReport = { ...variant, checks: [], pageErrors: [], screenshot: null };
  const page = await browser.newPage({
    viewport: { width: 1400, height: 900 },
    reducedMotion: variant.reducedMotion ? "reduce" : "no-preference",
  });
  page.setDefaultTimeout(15_000);
  page.on("pageerror", (error) => report.pageErrors.push(errorText(error)));
  const { checks } = report;
  try {
    await page.goto(storyUrl(base, variant.scheme), { waitUntil: "load", timeout: 120_000 });
    await page.locator(".app-window").first().waitFor({ state: "visible", timeout: 150_000 });
    if (variant.mode === "simple") {
      await page
        .getByRole("button", { name: t("app.rail.switchToSimple"), exact: true })
        .first()
        .click();
      await page.locator(".app-window-simple").first().waitFor({ state: "visible" });
    }

    await openPicker(page);
    await historyAndBack(page, checks, "pointer");
    await tabCycle(page, checks);
    const screenshot = `${variant.scheme}-${variant.mode}.png`;
    await page.screenshot({ path: resolve(OUT, screenshot) });
    report.screenshot = screenshot;
    await page.keyboard.press(SHORTCUT);
    await dialog(page).waitFor({ state: "detached" });
    checks.push({ name: "shortcut closes the picker after History and Back", passed: true, detail: SHORTCUT });

    await openPicker(page);
    await historyAndBack(page, checks, "keyboard");
    await page.evaluate(() => {
      const active = document.activeElement;
      if (active instanceof HTMLElement) active.blur();
    });
    await page.keyboard.press(SHORTCUT);
    await dialog(page).waitFor({ state: "detached" });
    checks.push({ name: "shortcut closes the picker when focus is on the page", passed: true, detail: SHORTCUT });

    await openPicker(page);
    await historyAndBack(page, checks, "pointer");
    await page.keyboard.press("Escape");
    await dialog(page).waitFor({ state: "detached" });
    checks.push({ name: "Escape closes the picker after History and Back", passed: true, detail: "Escape" });

    await openPicker(page);
    const first = await page.getByRole("listitem").first().getByRole("button").getAttribute("title");
    await page.keyboard.press("1");
    await dialog(page).waitFor({ state: "detached" });
    checks.push({ name: "1 attaches the newest screenshot", passed: first !== null, detail: first ?? "" });

    await openPicker(page);
    await page.getByRole("button", { name: t("composer.screenshots.browseAll"), exact: true }).click();
    await historyDialog(page).waitFor({ state: "visible" });
    const tiles = historyDialog(page).getByRole("listitem");
    const tileCount = await tiles.count();
    const seventh = tiles.nth(Math.min(6, tileCount - 1)).getByRole("button");
    const seventhName = await seventh.getAttribute("title");
    await seventh.focus();
    await page.keyboard.press("Enter");
    await historyDialog(page).waitFor({ state: "detached" });
    checks.push({
      name: "History attaches a screenshot from the keyboard",
      passed: tileCount >= 8 && seventhName !== null,
      detail: `${tileCount} tiles, attached ${seventhName ?? "none"}`,
    });
  } catch (error) {
    checks.push({ name: "variant run", passed: false, detail: errorText(error) });
  } finally {
    await page.close();
  }
  return report;
}

async function main(): Promise<void> {
  const storybook = process.argv.find((arg) => arg.startsWith("--storybook="))?.slice("--storybook=".length);
  assert.ok(storybook, "Pass --storybook=<url> for the running Storybook.");
  const base = new URL(storybook);
  assert.ok(base.protocol === "http:" || base.protocol === "https:", "Storybook must use HTTP or HTTPS.");
  mkdirSync(OUT, { recursive: true });
  const report: Report = { storybook: base.href, passed: false, variants: [], error: null };
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ channel: "chrome", headless: true, timeout: 30_000 });
    for (const variant of VARIANTS) report.variants.push(await runVariant(browser, base, variant));
  } catch (error) {
    report.error = errorText(error);
  } finally {
    await browser?.close();
    report.passed =
      report.error === null &&
      report.variants.length === VARIANTS.length &&
      report.variants.every(
        (variant) =>
          variant.pageErrors.length === 0 && variant.checks.length > 0 && variant.checks.every((check) => check.passed),
      );
    writeFileSync(resolve(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    if (!report.passed) process.exitCode = 1;
  }
}

await main().catch((error) => {
  process.stderr.write(`${errorText(error)}\n`);
  process.exitCode = 1;
});
