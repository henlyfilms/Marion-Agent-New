import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { type Page, webkit } from "playwright-core";
import { IPC_ENDPOINTS, LOCAL_SERVER_ID } from "../packages/contracts/src/ipc";
import { PHONE_SESSION_COOKIE, type PhoneResyncEvent, PhoneServer } from "../src/main/phone-access/phone-server";

const OUT = resolve(import.meta.dirname, "../.marion-build/phone-reconnect-e2e");
const WEBKIT = join(homedir(), "Library/Caches/ms-playwright/webkit-2359/pw_run.sh");
const SESSION = "reconnect-session";
const AGENT_CHANNEL = IPC_ENDPOINTS.agent.scopedEvent.channel;
const root = await mkdtemp(join(tmpdir(), "marion-phone-reconnect-"));
const checks: Array<{ name: string; detail?: unknown }> = [];
const report: { checks: typeof checks; passed: boolean; browser: string; error?: string } = {
  checks,
  passed: false,
  browser: WEBKIT,
};

function check(name: string, detail?: unknown): void {
  checks.push(detail === undefined ? { name } : { name, detail });
}

async function buildBridge(directory: string): Promise<void> {
  const shim = resolve(import.meta.dirname, "../src/phone/electron-shim.ts");
  const result = await Bun.build({
    entrypoints: [resolve(import.meta.dirname, "../src/phone/bridge.ts")],
    target: "browser",
    format: "esm",
    plugins: [
      {
        name: "phone-electron-shim",
        setup(build) {
          build.onResolve({ filter: /^electron$/u }, () => ({ path: shim }));
        },
      },
    ],
  });
  const output = result.outputs[0];
  if (!result.success || !output) throw new Error(`The phone bridge did not build: ${result.logs.join("\n")}`);
  await writeFile(join(directory, "phone-bridge.js"), await output.text());
}

const PAGE = `<!doctype html><html><head><meta name="viewport" content="width=device-width" /></head><body>
<textarea id="composer" aria-label="Message"></textarea>
<div data-card-id="prompt:agent-scout:turn-1"><div class="question-prompt-bubble"><h2 class="question-prompt-title">Which plan should run tonight?</h2>
<input id="answer" type="text" aria-label="Your answer" /></div></div>
<script type="module" src="/app.js"></script></body></html>`;

const APP = `const loads = Number(sessionStorage.getItem("loads") ?? "0") + 1;
sessionStorage.setItem("loads", String(loads));
document.body.dataset.loads = String(loads);
document.body.dataset.marker = String(Math.random());
const seen = [];
window.addEventListener("marion-phone:refresh-data", () => {
  seen.push("refresh-data");
  document.body.dataset.events = JSON.stringify(seen);
});
window.marion.agent.onScopedEvent((scoped) => {
  seen.push("event:" + String(scoped.event.agentId).slice(1));
  document.body.dataset.events = JSON.stringify(seen);
});
`;

function agentsChanged(count: number): unknown[] {
  return [{ serverId: LOCAL_SERVER_ID, event: { type: "memories-changed", agentId: `m${count}` } }];
}

function conversationDelta(agentId: string): unknown[] {
  return [{ serverId: LOCAL_SERVER_ID, event: { type: "conversation-invalidated", agentId, revision: 1 } }];
}

function newServer(directory: string, resyncCalls: string[][]): PhoneServer {
  return new PhoneServer({
    rendererDirectory: directory,
    sessionMatches: (value) => value === SESSION,
    pair: () => null,
    invoke: (channel, _payload, reply) => reply.failed(new Error(`No handler in this test for ${channel}.`)),
    fetchResource: async () => new Response("", { status: 404 }),
    clientsChanged: () => undefined,
    resync: async (agentIds): Promise<readonly PhoneResyncEvent[]> => {
      resyncCalls.push([...agentIds]);
      return [{ channel: AGENT_CHANNEL, args: agentsChanged(9) }];
    },
    image: async () => null,
  });
}

async function waitOnline(page: Page): Promise<void> {
  await page.waitForFunction(() => document.documentElement.dataset.marionPhoneConnection === "online", null, {
    timeout: 20_000,
  });
}

async function waitEvent(page: Page, name: string): Promise<void> {
  await page.waitForFunction((wanted) => (document.body.dataset.events ?? "").includes(`"${wanted}"`), name, {
    timeout: 20_000,
  });
}

async function events(page: Page): Promise<string[]> {
  const text = await page.evaluate(() => document.body.dataset.events ?? "[]");
  return JSON.parse(text);
}

if (!existsSync(WEBKIT)) {
  process.stdout.write(`SKIP phone-reconnect-e2e: no Playwright WebKit at ${WEBKIT}\n`);
  process.exit(1);
}

const browser = await webkit.launch({ executablePath: WEBKIT });
const resyncCalls: string[][] = [];
let server = newServer(root, resyncCalls);
try {
  await writeFile(join(root, "index.html"), PAGE);
  await writeFile(join(root, "app.js"), APP);
  await buildBridge(root);
  const port = await server.start(0);
  const base = `http://127.0.0.1:${port}`;
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  await context.addCookies([{ name: PHONE_SESSION_COOKIE, value: SESSION, url: base }]);
  const page = await context.newPage();
  await page.goto(`${base}/`);
  await waitOnline(page);
  const marker = await page.evaluate(() => document.body.dataset.marker);
  server.broadcast(AGENT_CHANNEL, conversationDelta("agent-scout"));
  server.broadcast(AGENT_CHANNEL, agentsChanged(1));
  await waitEvent(page, "event:1");
  await page.fill("#composer", "Draft that must not be lost");
  await page.click("#answer");
  await page.keyboard.type("Plan B, after 2 AM");
  check("The phone page is online and has a typed draft and a half-filled card");

  await server.stop();
  await page.waitForFunction(() => document.documentElement.dataset.marionPhoneConnection === "offline");
  server.broadcast(AGENT_CHANNEL, agentsChanged(2));
  server.broadcast(AGENT_CHANNEL, agentsChanged(3));
  await server.start(port);
  await waitOnline(page);
  await waitEvent(page, "event:3");
  const afterBlip = await events(page);
  assert.deepEqual(afterBlip.slice(-2), ["event:2", "event:3"]);
  assert.equal(resyncCalls.length, 0, "A short drop replays missed events and needs no full refresh.");
  assert.equal(await page.evaluate(() => document.body.dataset.marker), marker);
  assert.equal(await page.inputValue("#composer"), "Draft that must not be lost");
  assert.equal(await page.inputValue("#answer"), "Plan B, after 2 AM");
  check("A dropped connection catches up by sequence number with no page reload", { events: afterBlip });

  await server.stop();
  await page.waitForFunction(() => document.documentElement.dataset.marionPhoneConnection === "offline");
  server = newServer(root, resyncCalls);
  await server.start(port);
  await waitOnline(page);
  await waitEvent(page, "event:9");
  assert.equal(resyncCalls.length, 1);
  assert.ok(resyncCalls[0]?.includes("agent-scout"), "The phone asks to refresh the chats it showed.");
  assert.equal(await page.evaluate(() => document.body.dataset.marker), marker);
  assert.equal(await page.evaluate(() => document.body.dataset.loads), "1");
  assert.equal(await page.inputValue("#composer"), "Draft that must not be lost");
  assert.equal(await page.inputValue("#answer"), "Plan B, after 2 AM");
  await page.waitForTimeout(3_000);
  assert.ok(!(await events(page)).includes("refresh-data"), "No refresh while the cursor is in a card field.");
  await page.evaluate(() => (document.activeElement instanceof HTMLElement ? document.activeElement.blur() : null));
  await waitEvent(page, "refresh-data");
  assert.equal(await page.evaluate(() => document.body.dataset.loads), "1");
  check("After a Mac app restart the page refreshes its data in place; the draft and the card stay", {
    resyncAgents: resyncCalls[0],
  });

  server.broadcast(AGENT_CHANNEL, agentsChanged(4));
  await waitEvent(page, "event:4");
  check("Live events flow again after the refresh");

  await page.reload();
  await waitOnline(page);
  await page.waitForFunction(() => document.querySelector<HTMLInputElement>("#answer")?.value !== "");
  assert.equal(await page.inputValue("#answer"), "Plan B, after 2 AM");
  check("The half-filled card comes back after a full page reload (iOS killed the app)");

  await page.click("#composer");
  await page.keyboard.type(" and more");
  await server.stop();
  await page.waitForFunction(() => document.documentElement.dataset.marionPhoneConnection === "offline");
  await writeFile(join(root, "index.html"), PAGE.replace("</body>", "<!-- build two --></body>"));
  server = newServer(root, resyncCalls);
  await server.start(port);
  await waitOnline(page);
  await page.keyboard.type(" still typing");
  await page.waitForTimeout(3_000);
  assert.equal(await page.evaluate(() => document.body.dataset.loads), "2", "No reload while the owner types.");
  await page.evaluate(() => (document.activeElement instanceof HTMLElement ? document.activeElement.blur() : null));
  await page.waitForFunction(() => document.body.dataset.loads === "3", null, { timeout: 20_000 });
  await waitOnline(page);
  await page.waitForFunction(() => document.querySelector<HTMLInputElement>("#answer")?.value !== "");
  assert.equal(await page.inputValue("#answer"), "Plan B, after 2 AM");
  check("A new app build on the Mac reloads the page once typing stops, and the card draft stays");

  mkdirSync(OUT, { recursive: true });
  await page.screenshot({ path: join(OUT, "reconnect-390x844.png") });

  for (const width of [390, 320]) {
    const iphone = await browser.newContext({
      viewport: { width, height: 844 },
      deviceScaleFactor: 2,
      hasTouch: true,
      userAgent:
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1",
    });
    await iphone.addCookies([{ name: PHONE_SESSION_COOKIE, value: SESSION, url: base }]);
    const phonePage = await iphone.newPage();
    await phonePage.goto(`${base}/`);
    const sheet = phonePage.locator(".marion-phone-sheet");
    await sheet.waitFor({ state: "visible", timeout: 10_000 });
    await phonePage.waitForTimeout(600);
    const layout = await phonePage.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      buttons: [...document.querySelectorAll(".marion-phone-sheet button")].map((button) => {
        const box = button.getBoundingClientRect();
        return Math.round(Math.min(box.width, box.height));
      }),
    }));
    assert.equal(layout.scrollWidth, width, "The install guide makes no sideways scroll.");
    assert.ok(
      layout.buttons.length > 0 && layout.buttons.every((size) => size >= 44),
      "Sheet buttons are 44 px or more.",
    );
    await phonePage.screenshot({ path: join(OUT, `install-guide-${width}.png`) });
    await phonePage.getByRole("button", { name: "Not now" }).click();
    await sheet.waitFor({ state: "detached", timeout: 5_000 });
    await phonePage.reload();
    await waitOnline(phonePage);
    assert.equal(await phonePage.locator(".marion-phone-sheet").count(), 0, "Not now keeps the guide closed.");
    await iphone.close();
    check(`iPhone Safari at ${width} px shows the Add to Home Screen guide once, with 44 px buttons`, layout);
  }
  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.exitCode = 1;
} finally {
  await browser.close();
  await server.stop();
  await rm(root, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(`${report.passed ? "PASS" : "FAIL"} phone-reconnect-e2e: ${checks.length} checks\n`);
  if (report.error) process.stdout.write(`${report.error}\n`);
}
