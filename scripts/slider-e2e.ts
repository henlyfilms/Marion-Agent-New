import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { chromium, type Locator, webkit } from "playwright-core";

const storybook = process.argv.find((arg) => arg.startsWith("--storybook="))?.slice("--storybook=".length);
assert.ok(storybook, "Pass --storybook=<url> from bun run storybook.");
const engine = process.argv.includes("--webkit") ? webkit : chromium;
const out = resolve(import.meta.dirname, "../.marion-build/slider-e2e");
mkdirSync(out, { recursive: true });

async function trackPoint(track: Locator, fraction: number) {
  await track.waitFor();
  const bounds = await track.boundingBox();
  assert.ok(bounds && bounds.width > 0);
  return { x: bounds.x + bounds.width * fraction, y: bounds.y + bounds.height / 2 };
}

const checks: string[] = [];
const browser = await engine.launch({ headless: true });
try {
  const page = await browser.newPage({ reducedMotion: "reduce" });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const open = async (story: string) => {
    await page.goto(new URL(`/iframe.html?id=${story}&viewMode=story`, storybook).href);
    await page.getByRole("slider").first().waitFor({ timeout: 60_000 });
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
  };
  await open("foundations-slider--gallery");
  const width = page.getByRole("slider", { name: "Width" });
  await width.press("ArrowRight");
  await page.getByText("Saved: 105%", { exact: true }).waitFor();
  checks.push("A keyboard step saves the chosen width.");
  const thumb = await width.boundingBox();
  assert.ok(thumb);
  const target = await trackPoint(page.locator(".ui-slider-track").first(), 0.25);
  await page.mouse.move(thumb.x + thumb.width / 2, thumb.y + thumb.height / 2);
  await page.mouse.down();
  await page.mouse.move(target.x, target.y, { steps: 8 });
  await page.mouse.up();
  await page.getByText("Saved: 85%", { exact: true }).waitFor();
  assert.equal(await width.getAttribute("aria-valuenow"), "85");
  checks.push("A drag saves the displayed width when released.");
  const disabled = await trackPoint(page.locator(".ui-slider-track").last(), 0.8);
  await page.mouse.click(disabled.x, disabled.y);
  assert.equal(await page.getByRole("slider", { name: "Disabled" }).getAttribute("aria-valuenow"), "40");
  checks.push("The disabled slider ignores clicks.");

  await open("conversation-voiceplayer--voice-message");
  const track = await trackPoint(page.locator(".ui-seek-slider-track"), 0.5);
  await page.mouse.click(track.x, track.y);
  const seek = page.getByRole("slider");
  await page.getByText("0:03", { exact: true }).waitFor();
  assert.equal(await seek.getAttribute("aria-valuenow"), "3");
  await seek.press("ArrowRight");
  assert.equal(await seek.getAttribute("aria-valuenow"), "3.5");
  checks.push("A voice message seeks with a click and a keyboard step.");
  assert.deepEqual(errors, []);
  process.stdout.write(`${checks.join("\n")}\n`);
} finally {
  await browser.close();
  writeFileSync(resolve(out, `${engine.name()}.json`), JSON.stringify(checks, null, 2));
}
