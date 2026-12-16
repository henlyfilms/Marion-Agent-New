import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { MarionDesktopApi } from "@marion/contracts/ipc";
import { translateFor } from "@marion/i18n";
import { type Browser, chromium, type Page } from "playwright-core";

declare global {
  interface Window {
    marion: MarionDesktopApi;
    __modeSwitchSends?: string[];
    __modeSwitchRelease?: () => void;
  }
}

const ROOT = resolve(import.meta.dirname, "..");
const OUT = resolve(ROOT, ".marion-build/mode-switch-queue-e2e");
const t = translateFor("en");
const QUEUE_KEY = "marion-offline-prompt-queue-v1";
const CLIENT_MESSAGE_ID = "offline-mode-switch-e2e";
const SWITCHES = 4;

interface Report {
  storybook: string;
  passed: boolean;
  switches: number;
  sends: string[];
  queueAfter: string | null;
  ownedScopeErrors: string[];
  pageErrors: string[];
  error: string | null;
}

function errorText(error: unknown): string {
  return error instanceof Error ? (error.stack ?? error.message) : String(error);
}

async function toggleMode(page: Page, index: number): Promise<void> {
  const toSimple = index % 2 === 0;
  const name = t(toSimple ? "app.rail.switchToSimple" : "app.rail.switchToAdvanced");
  await page.getByRole("button", { name, exact: true }).first().click();
  await page.waitForFunction((simple) => (document.querySelector(".app-window-simple") !== null) === simple, toSimple);
  await page.getByRole("textbox").first().waitFor({ state: "visible" });
}

async function main(): Promise<void> {
  const storybook = process.argv.find((arg) => arg.startsWith("--storybook="))?.slice("--storybook=".length);
  assert.ok(storybook, "Pass --storybook=<url> for the running Storybook.");
  const base = new URL(storybook);
  assert.ok(base.protocol === "http:" || base.protocol === "https:", "Storybook must use HTTP or HTTPS.");
  mkdirSync(OUT, { recursive: true });
  const report: Report = {
    storybook: base.href,
    passed: false,
    switches: 0,
    sends: [],
    queueAfter: null,
    ownedScopeErrors: [],
    pageErrors: [],
    error: null,
  };
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ channel: "chrome", headless: true, timeout: 30_000 });
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    page.setDefaultTimeout(15_000);
    page.on("pageerror", (error) => report.pageErrors.push(errorText(error)));
    page.on("console", (message) => {
      if (message.text().includes("REACTIVE_WRITE_IN_OWNED_SCOPE")) report.ownedScopeErrors.push(message.text());
    });
    const url = new URL("iframe.html", `${base.href.replace(/\/$/u, "")}/`);
    url.searchParams.set("id", "app--playground");
    url.searchParams.set("viewMode", "story");
    await page.goto(url.href, { waitUntil: "load", timeout: 120_000 });
    await page.locator(".app-window").first().waitFor({ state: "visible", timeout: 150_000 });
    await page.getByRole("textbox").first().waitFor({ state: "visible" });

    await page.evaluate(
      ({ key, clientMessageId }) => {
        const sends: string[] = [];
        window.__modeSwitchSends = sends;
        let release: () => void = () => {};
        const held = new Promise<void>((resolve) => {
          release = resolve;
        });
        window.__modeSwitchRelease = release;
        const original = window.marion.agent.sendMessage.bind(window.marion.agent);
        window.marion.agent.sendMessage = async (input, serverId) => {
          if (input.clientMessageId) sends.push(input.clientMessageId);
          if (input.clientMessageId === clientMessageId) await held;
          return original(input, serverId);
        };
        localStorage.setItem(
          key,
          JSON.stringify([
            {
              id: "mode-switch-e2e",
              clientMessageId,
              serverId: "local",
              agentId: "chief",
              text: "Queued before the mode switch",
              replyToMessageId: null,
              createdAt: Date.now(),
            },
          ]),
        );
      },
      { key: QUEUE_KEY, clientMessageId: CLIENT_MESSAGE_ID },
    );
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));

    for (let index = 0; index < SWITCHES; index += 1) {
      await toggleMode(page, index);
      report.switches += 1;
      if (index === 0)
        await page.waitForFunction((id) => window.__modeSwitchSends?.includes(id) === true, CLIENT_MESSAGE_ID);
    }
    await page.evaluate(() => window.__modeSwitchRelease?.());
    await page.waitForFunction((key) => localStorage.getItem(key) === null, QUEUE_KEY);
    await page.getByText("Queued before the mode switch").first().waitFor({ state: "visible" });
    report.queueAfter = await page.evaluate((key) => localStorage.getItem(key), QUEUE_KEY);
    report.sends = await page.evaluate(() => window.__modeSwitchSends ?? []);
    await page.screenshot({ path: resolve(OUT, "after.png") });
  } catch (error) {
    report.error = errorText(error);
  } finally {
    await browser?.close();
    const sent = report.sends.filter((id) => id === CLIENT_MESSAGE_ID).length;
    report.passed =
      report.error === null &&
      report.switches === SWITCHES &&
      sent === 1 &&
      report.queueAfter === null &&
      report.ownedScopeErrors.length === 0 &&
      report.pageErrors.length === 0;
    writeFileSync(resolve(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    if (!report.passed) process.exitCode = 1;
  }
}

await main().catch((error) => {
  process.stderr.write(`${errorText(error)}\n`);
  process.exitCode = 1;
});
