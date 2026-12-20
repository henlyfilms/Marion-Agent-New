import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { translateFor } from "@marion/i18n";
import { type Browser, chromium, type Page } from "playwright-core";

const ROOT = resolve(import.meta.dirname, "..");
const OUT = resolve(ROOT, ".marion-build/chart-hover-e2e");
const t = translateFor("en");
const SCHEMES = ["light", "dark"] as const;
const HOVER_LIMIT = 8;

type Scheme = (typeof SCHEMES)[number];

interface Point {
  x: number;
  y: number;
}

interface CheckResult {
  name: string;
  passed: boolean;
  detail: string;
}

interface SchemeReport {
  scheme: Scheme;
  checks: CheckResult[];
  pageErrors: string[];
  screenshots: string[];
}

interface Report {
  storybook: string;
  passed: boolean;
  schemes: SchemeReport[];
  error: string | null;
}

function errorText(error: unknown): string {
  return error instanceof Error ? (error.stack ?? error.message) : String(error);
}

function storyUrl(base: URL, scheme: Scheme): string {
  const url = new URL("iframe.html", `${base.href.replace(/\/$/u, "")}/`);
  url.searchParams.set("id", "app--playground");
  url.searchParams.set("viewMode", "story");
  url.searchParams.set("globals", `colorScheme:${scheme}`);
  return url.href;
}

async function usagePoints(page: Page): Promise<Point[]> {
  const chart = page.locator(".ui-chart").first();
  await page.waitForFunction(() =>
    Array.from(document.querySelectorAll(".ui-chart .recharts-area-area")).some((path) => {
      const box = path.getBoundingClientRect();
      return box.width > 0 && box.height > 1;
    }),
  );
  const bounds = await chart.locator(".recharts-cartesian-grid-horizontal").first().boundingBox();
  assert.ok(bounds && bounds.width > 0 && bounds.height > 1, "The usage chart must have a plot area.");
  const dates = await chart.locator(".recharts-xAxis text").evaluateAll((ticks) =>
    ticks.map((tick) => {
      const { x, width } = tick.getBoundingClientRect();
      return x + width / 2;
    }),
  );
  return dates
    .filter((x) => x >= bounds.x && x <= bounds.x + bounds.width)
    .sort((a, b) => a - b)
    .slice(0, HOVER_LIMIT)
    .map((x) => ({ x, y: bounds.y + bounds.height / 2 }));
}

async function settledText(page: Page, selector: string, previous: string | null): Promise<string | null> {
  try {
    await page.waitForFunction(
      ({ selector, previous }) => {
        const text = document.querySelector(selector)?.textContent ?? null;
        return text !== null && text !== previous;
      },
      { selector, previous },
      { timeout: 2_000 },
    );
  } catch {
    return page
      .locator(selector)
      .first()
      .textContent({ timeout: 500 })
      .catch(() => null);
  }
  return page.locator(selector).first().textContent();
}

async function finishAnimations(page: Page): Promise<void> {
  await page.waitForFunction(
    async () => {
      await Promise.all(
        document
          .getAnimations()
          .filter(
            (animation) =>
              (animation.playState === "running" || animation.pending) &&
              Number.isFinite(animation.effect?.getComputedTiming().endTime),
          )
          .map((animation) => animation.finished.catch(() => undefined)),
      );
      return true;
    },
    undefined,
    { timeout: 15_000 },
  );
}

async function focusOutline(page: Page): Promise<string> {
  return page.evaluate(() => {
    const active = document.activeElement;
    return active instanceof Element ? getComputedStyle(active).outlineStyle : "none";
  });
}

async function usageChecks(page: Page, checks: CheckResult[]): Promise<void> {
  await page
    .getByRole("button", { name: t("app.rail.usage"), exact: true })
    .first()
    .click();
  const chart = page.locator(".ui-chart").first();
  await chart.waitFor({ state: "visible", timeout: 30_000 });
  await chart.scrollIntoViewIfNeeded();
  await finishAnimations(page);
  const columns = await usagePoints(page);
  checks.push({
    name: "usage: visible dates in the plotted area",
    passed: columns.length >= 2,
    detail: `${columns.length} dates`,
  });
  const labels: string[] = [];
  let previous: string | null = null;
  for (const column of columns) {
    await page.mouse.move(column.x, column.y, { steps: 3 });
    const text = await settledText(page, ".ui-chart-tooltip strong", previous);
    labels.push(text ?? "");
    previous = text;
  }
  checks.push({
    name: "usage: each hovered date shows its own tooltip",
    passed: labels.length === columns.length && new Set(labels).size === labels.length && !labels.includes(""),
    detail: labels.join(" | "),
  });

  const box = await chart.boundingBox();
  assert.ok(box, "Usage chart must have a box.");
  await page.mouse.move(box.x + box.width / 2, box.y - 60, { steps: 3 });
  await page.waitForFunction(() => document.querySelector(".ui-chart-tooltip") === null, undefined, {
    timeout: 3_000,
  });
  checks.push({ name: "usage: tooltip clears when the pointer leaves", passed: true, detail: "no tooltip" });

  const last = columns.at(-1);
  if (last) {
    await page.mouse.move(last.x, last.y, { steps: 3 });
    const reentered = await settledText(page, ".ui-chart-tooltip strong", null);
    checks.push({
      name: "usage: re-entering shows the date under the pointer",
      passed: reentered === labels.at(-1),
      detail: `${reentered ?? "none"} (expected ${labels.at(-1) ?? "none"})`,
    });
    await page.mouse.down();
    await page.mouse.up();
    const outline = await focusOutline(page);
    checks.push({ name: "usage: no focus ring after a pointer click", passed: outline === "none", detail: outline });
    await page.mouse.move(box.x + box.width / 2, box.y - 60, { steps: 3 });
    await page.waitForFunction(() => document.querySelector(".ui-chart-tooltip") === null);
    await page.evaluate(() => {
      const active = document.activeElement;
      if (active instanceof HTMLElement || active instanceof SVGElement) active.blur();
    });
    let tabs = 0;
    while (tabs < 6 && !(await page.evaluate(() => Boolean(document.activeElement?.closest(".ui-chart"))))) {
      await page.keyboard.press("Shift+Tab");
      tabs += 1;
    }
    const keyboardOutline = await focusOutline(page);
    checks.push({
      name: "usage: keyboard focus shows a focus ring",
      passed: keyboardOutline !== "none",
      detail: `${keyboardOutline} after ${tabs} Tab presses`,
    });
    await page.keyboard.press("ArrowRight");
    const first = await settledText(page, ".ui-chart-tooltip strong", null);
    await page.keyboard.press("ArrowRight");
    const second = await settledText(page, ".ui-chart-tooltip strong", first);
    checks.push({
      name: "usage: ArrowRight moves the tooltip to the next date",
      passed: first !== null && second !== null && first !== second,
      detail: `${first ?? "none"} -> ${second ?? "none"}`,
    });
  }
}

async function statsChecks(page: Page, checks: CheckResult[], hint: string): Promise<void> {
  await page.mouse.move(2, 2);
  await page
    .getByRole("button", { name: t("app.rail.stats"), exact: true })
    .first()
    .click();
  const plot = page.locator(".stats-bars-plot").first();
  await plot.waitFor({ state: "visible", timeout: 30_000 });
  await plot.scrollIntoViewIfNeeded();
  const caption = ".stats-chart .stats-caption-text";
  await page.waitForFunction(() => document.querySelector(".stats-page-body")?.getAttribute("aria-busy") !== "true");
  await finishAnimations(page);
  const barLocator = page.locator(".stats-bars-plot .stats-bar");
  const activeIndexes = (
    await barLocator.evaluateAll((nodes) =>
      nodes.flatMap((node, index) => (node.hasAttribute("data-active") ? [index] : [])),
    )
  ).slice(0, HOVER_LIMIT);
  const captions: string[] = [];
  let hits = 0;
  let previous: string | null = await page.locator(caption).first().textContent();
  for (const index of activeIndexes) {
    const box = await barLocator.nth(index).boundingBox();
    if (!box) continue;
    const point = { x: box.x + box.width / 2, y: box.y + box.height - 2 };
    const hit = await page.evaluate(
      ({ x, y, index }) =>
        document.elementFromPoint(x, y)?.closest(".stats-bar") ===
        document.querySelectorAll(".stats-bars-plot .stats-bar")[index],
      { ...point, index },
    );
    if (hit) hits += 1;
    await page.mouse.move(point.x, point.y, { steps: 3 });
    const text = await settledText(page, caption, previous);
    captions.push(text ?? "");
    previous = text;
  }
  checks.push({
    name: "stats: active bars receive the pointer",
    passed: activeIndexes.length >= 2 && hits === activeIndexes.length,
    detail: `${hits}/${activeIndexes.length} bars hit`,
  });
  checks.push({
    name: "stats: each active bar updates the caption",
    passed:
      captions.length === activeIndexes.length &&
      new Set(captions).size === captions.length &&
      captions.every((text) => text !== "" && text !== hint),
    detail: captions.join(" | "),
  });
  const box = await plot.boundingBox();
  assert.ok(box, "Stats plot must have a box.");
  await page.mouse.move(box.x + box.width / 2, box.y - 80, { steps: 3 });
  const reset = await settledText(page, caption, previous);
  checks.push({ name: "stats: caption resets after the pointer leaves", passed: reset === hint, detail: reset ?? "" });

  const counts: string[] = [];
  for (const key of ["stats.range.week", "stats.range.month", "stats.range.all"] as const) {
    await page
      .getByRole("tab", { name: t(key), exact: true })
      .first()
      .click();
    await page.waitForFunction(() => document.querySelector(".stats-page-body")?.getAttribute("aria-busy") !== "true");
    counts.push(`${t(key)}=${await page.locator(".stats-bars-plot .stats-bar").count()}`);
  }
  checks.push({ name: "stats: range tabs switch without errors", passed: true, detail: counts.join(", ") });
  const cell = page.locator(".stats-heat-grid .stats-cell[data-level]:not([data-level='0'])").last();
  checks.push({ name: "stats: heatmap has active days", passed: (await cell.count()) > 0, detail: "" });
  if ((await cell.count()) > 0) {
    await cell.scrollIntoViewIfNeeded();
    const heatCaption = ".stats-heat .stats-caption-text";
    const before = await page.locator(heatCaption).first().textContent();
    await cell.hover();
    const after = await settledText(page, heatCaption, before);
    checks.push({
      name: "stats: heatmap hover updates its caption",
      passed: after !== null && after !== hint,
      detail: after ?? "",
    });
  }
}

async function runScheme(browser: Browser, base: URL, scheme: Scheme): Promise<SchemeReport> {
  const report: SchemeReport = { scheme, checks: [], pageErrors: [], screenshots: [] };
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  page.setDefaultTimeout(15_000);
  page.on("pageerror", (error) => report.pageErrors.push(errorText(error)));
  try {
    await page.goto(storyUrl(base, scheme), { waitUntil: "load", timeout: 120_000 });
    await page.locator(".app-window").first().waitFor({ state: "visible", timeout: 150_000 });
    await usageChecks(page, report.checks);
    const usageShot = `${scheme}-usage.png`;
    await page.screenshot({ path: resolve(OUT, usageShot) });
    report.screenshots.push(usageShot);
    await statsChecks(page, report.checks, t("stats.heat.hint"));
    const statsShot = `${scheme}-stats.png`;
    await page.screenshot({ path: resolve(OUT, statsShot) });
    report.screenshots.push(statsShot);
  } catch (error) {
    report.checks.push({ name: "scheme run", passed: false, detail: errorText(error) });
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
  const report: Report = { storybook: base.href, passed: false, schemes: [], error: null };
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ channel: "chrome", headless: true, timeout: 30_000 });
    for (const scheme of SCHEMES) report.schemes.push(await runScheme(browser, base, scheme));
  } catch (error) {
    report.error = errorText(error);
  } finally {
    await browser?.close();
    report.passed =
      report.error === null &&
      report.schemes.length === SCHEMES.length &&
      report.schemes.every(
        (scheme) => scheme.pageErrors.length === 0 && scheme.checks.length > 0 && scheme.checks.every((c) => c.passed),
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
