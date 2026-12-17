import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { isDynamicRecord, isString } from "@marion/contracts/runtime-values";
import { translateFor } from "@marion/i18n";
import type { BrowserContext, Frame, Page } from "playwright-core";
import { WebSocket } from "ws";
import { marionCodeTokenCookieName } from "../src/main/marion-code/marion-code-cookies";
import { MARION_CODE_DEV_HOME_VARIABLE } from "../src/main/marion-code/marion-code-dev-home";
import { PHONE_SESSION_COOKIE } from "../src/main/phone-access/phone-server";
import {
  type BuilderClient,
  builderClient,
  codeConnection,
  gitFolder,
  type StartedThread,
  startThread,
} from "./phone-marion-code-threads";
import { DEV_CODE_HTTPS_PORT, type PhoneRealPage, pairPhone, startPhoneRealPage } from "./phone-real-page-harness";

const REPOSITORY = resolve(import.meta.dirname, "..");
const OUT = join(REPOSITORY, ".marion-build/phone-marion-code-e2e");
const SHOTS = join(REPOSITORY, ".marion-build/dev-automation/phonecode");
const FAKE = join(REPOSITORY, "scripts/phone-marion-code-fake-codex.cjs");
const THEMES = ["light", "soft", "dark"] as const;
const SIZES = [
  { name: "portrait", width: 390, height: 844 },
  { name: "landscape", width: 844, height: 390 },
] as const;
const MIN_TEXT_PX = 13;
const SOCKET_PATH = "/ws?orchestrationProtocol=2";
const MIN_TOUCH_PX = 44;
const BUILDS = [
  {
    files: ["marion-code/apps/server/dist/bin.mjs", "marion-code/apps/server/dist/client/index.html"],
    sources: ["marion-code/apps/web/src", "marion-code/apps/server/src", "marion-code/packages/contracts/src"],
    command:
      "(cd marion-code/apps/web && ../../node_modules/.bin/vp build) && (cd marion-code/apps/server && node scripts/cli.ts build)",
  },
  {
    files: ["out/main/index.js", "out/renderer/index.html"],
    sources: ["src", "packages/contracts/src", "packages/i18n/src"],
    command: "bun run build",
  },
] as const;
const t = translateFor("en");

const PHONE_MARION_CODE_CHECKS = [
  "off: the proxy answers 404 and starts no Marion Code",
  "off: the phone shows the off message",
  "unpaired phone: HTTP is refused",
  "unpaired phone: WebSocket upgrade is refused",
  "wrong pairing cookie is refused",
  "missing Origin on a change is refused",
  "wrong Origin on a change is refused",
  "WebSocket with a wrong or missing Origin is refused",
  "wrong Host (DNS rebinding) is refused",
  "another local port in Host is refused",
  "path tricks are refused",
  "absolute-form and CONNECT are refused",
  "server-only routes stay on the Mac",
  "terminal is refused unless the owner allows it",
  "terminal in a binary frame is refused unless the owner allows it",
  "terminal request with no id closes the socket unless the owner allows it",
  "unreadable text closes the socket",
  "a Mac setting change is refused",
  "phone opens Marion Code and sees Builder threads",
  "live update reaches the phone",
  "phone sends a message",
  "phone steers a running turn",
  "phone stops a run",
  "phone approves a command",
  "phone refuses a command",
  "phone sees the changed file",
  "phone reconnects after the network drops",
  "phone reconnects after Marion Code restarts on another port",
  "screens fit at 390x844 and landscape in Light, Soft and Dark",
  "no Marion Code token, cookie or port in any byte the phone got",
  "no Marion Code token in the app log",
  "removed phone: open sockets close at once",
  "expired session: an old cookie is refused",
  "Marion Code works on the phone with no main window",
  "phone reads a project file and nothing outside the project",
] as const;

type CheckName = (typeof PHONE_MARION_CODE_CHECKS)[number];

interface CheckResult {
  name: CheckName;
  passed: boolean;
  detail: string;
}

interface Measurement {
  theme: string;
  size: string;
  covered: string[];
  overflow: number;
  smallText: string[];
  smallTargets: string[];
}

interface Report {
  passed: boolean;
  checks: CheckResult[];
  screenshots: string[];
  measurements: Measurement[];
  error: string | null;
}

class CheckFailed extends Error {}

function expect(condition: boolean, message: string): asserts condition {
  if (!condition) throw new CheckFailed(message);
}

interface Raw {
  status: number;
  text: string;
}

function raw(port: number, text: string): Promise<Raw> {
  return new Promise((done, fail) => {
    const socket = connect(port, "127.0.0.1", () => socket.write(text));
    let answer = "";
    const timer = setTimeout(() => socket.destroy(), 15_000);
    socket.on("data", (chunk) => {
      answer += chunk.toString("utf8");
    });
    socket.on("close", () => {
      clearTimeout(timer);
      done({ status: Number(/^HTTP\/1\.1 (\d{3})/u.exec(answer)?.[1] ?? 0), text: answer });
    });
    socket.on("error", fail);
  });
}

function rawRequest(
  port: number,
  method: string,
  target: string,
  headers: Readonly<Record<string, string>>,
  body = "",
): Promise<Raw> {
  const lines = [`${method} ${target} HTTP/1.1`];
  for (const [name, value] of Object.entries(headers)) lines.push(`${name}: ${value}`);
  if (body.length > 0) lines.push(`Content-Length: ${Buffer.byteLength(body)}`);
  lines.push("Connection: close", "", body);
  return raw(port, lines.join("\r\n"));
}

function upgrade(url: string, headers: Readonly<Record<string, string>>): Promise<WebSocket | number> {
  return new Promise((done) => {
    const client = new WebSocket(url, { headers });
    client.once("open", () => done(client));
    client.once("unexpected-response", (_request, response) => {
      done(response.statusCode ?? 0);
      response.resume();
    });
    client.once("error", () => done(0));
  });
}

function nextFrame(client: WebSocket, timeoutMs = 10_000): Promise<string> {
  return new Promise((done) => {
    const timer = setTimeout(() => done(""), timeoutMs);
    client.once("message", (data) => {
      clearTimeout(timer);
      done(data.toString());
    });
  });
}

interface TerminalFields {
  readonly id?: string | null;
  readonly isNotification?: boolean;
}

interface SocketAnswer {
  readonly frames: string;
  readonly closeCode: number | null;
}

function socketAnswer(client: WebSocket, send: () => void, waitFor: string | null): Promise<SocketAnswer> {
  return new Promise((done) => {
    const frames: string[] = [];
    let finished = false;
    const finish = (closeCode: number | null) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (closeCode === null) client.close();
      done({ frames: frames.join("\n"), closeCode });
    };
    const timer = setTimeout(() => finish(null), 6_000);
    client.on("message", (data) => {
      frames.push(data.toString());
      if (waitFor !== null && frames.some((frame) => frame.includes(waitFor))) finish(null);
    });
    client.once("close", (code) => finish(code));
    send();
  });
}

function upstreamStatus(baseUrl: string, token: string, path: string, method = "GET"): Promise<number> {
  return new Promise((done) => {
    const target = new URL(path, baseUrl);
    const sent = httpRequest(
      target,
      { method, headers: { cookie: `${marionCodeTokenCookieName(token)}=${token}` } },
      (response) => {
        response.resume();
        done(response.statusCode ?? 0);
      },
    );
    sent.on("error", () => done(0));
    sent.end();
  });
}

interface FakeEntry {
  method: string;
  prompt: string;
  decision: string;
  error: string | null;
}

function fakeEntry(value: unknown): FakeEntry[] {
  if (!isDynamicRecord(value)) return [];
  const text = (key: string) => (isString(value[key]) ? value[key] : "");
  return [
    {
      method: text("method"),
      prompt: text("prompt"),
      decision: text("decision"),
      error: isString(value.error) ? value.error : null,
    },
  ];
}

function fakeLog(path: string): FakeEntry[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .flatMap((line) => fakeEntry(JSON.parse(line)));
}

async function waitFor(check: () => boolean | Promise<boolean>, timeoutMs: number, label: string): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new CheckFailed(`Timed out: ${label}`);
    await new Promise((done) => setTimeout(done, 150));
  }
}

async function servedCodeBase(run: PhoneRealPage): Promise<string> {
  const state = await run.tailscale.read();
  const base = state.served[DEV_CODE_HTTPS_PORT];
  if (!base) throw new CheckFailed("Tailscale Serve does not share the Marion Code proxy.");
  return base;
}

interface Capture {
  texts: string[];
  urls: string[];
}

function captureBytes(page: Page, codeOrigin: string, capture: Capture): void {
  page.on("request", (request) => capture.urls.push(request.url()));
  page.on("framenavigated", (frame) => capture.urls.push(frame.url()));
  page.on("response", (response) => {
    capture.texts.push(JSON.stringify(response.headers()));
    if (!response.url().startsWith(codeOrigin) && !response.url().startsWith(new URL(page.url()).origin)) return;
    response
      .body()
      .then((body) => capture.texts.push(body.toString("utf8")))
      .catch(() => undefined);
  });
  page.on("websocket", (socket) => {
    capture.urls.push(socket.url());
    socket.on("framereceived", (frame) => capture.texts.push(String(frame.payload)));
    socket.on("framesent", (frame) => capture.texts.push(String(frame.payload)));
  });
}

function codeFrame(page: Page, phoneBase: string): Frame {
  const phonePort = new URL(phoneBase).port;
  const frame = page.frames().find((entry) => {
    try {
      const url = new URL(entry.url());
      return url.protocol.startsWith("http") && url.port !== phonePort;
    } catch {
      return false;
    }
  });
  if (!frame) throw new CheckFailed("The Marion Code frame is not on the phone page.");
  return frame;
}

async function openCode(page: Page, phoneBase: string): Promise<Frame> {
  await page
    .getByRole("button", { name: t("webClient.phone.install.later") })
    .click({ timeout: 2_000 })
    .catch(() => undefined);
  await page
    .getByRole("button", { name: t("app.rail.marionCode") })
    .first()
    .click();
  try {
    await waitFor(
      async () => {
        try {
          const frame = codeFrame(page, phoneBase);
          return (await frame.getByRole("button", { name: "Toggle main sidebar" }).count()) > 0;
        } catch {
          return false;
        }
      },
      90_000,
      "Marion Code opens on the phone",
    );
  } catch (error) {
    await page.screenshot({ path: join(OUT, "open-failed.png") });
    throw error;
  }
  const frame = codeFrame(page, phoneBase);
  await frame
    .getByRole("textbox", { name: /^Message /u })
    .first()
    .waitFor({ timeout: 60_000 });
  await page.waitForTimeout(1_500);
  return frame;
}

async function openThread(page: Page, phoneBase: string, title: string): Promise<Frame> {
  const frame = codeFrame(page, phoneBase);
  const row = frame.getByRole("button", { name: new RegExp(`^${title}`, "u") }).first();
  const groups = frame.getByRole("button", { name: /^(Working|Done) \d+$/u });
  for (let attempt = 0; attempt < 4 && !(await row.isVisible().catch(() => false)); attempt += 1) {
    if (
      (await groups.count()) === 0 ||
      !(await groups
        .first()
        .isVisible()
        .catch(() => false))
    )
      await frame.getByRole("button", { name: "Toggle main sidebar" }).first().click();
    await groups
      .first()
      .waitFor({ state: "visible", timeout: 5_000 })
      .catch(() => undefined);
    for (const group of await groups.all())
      if ((await group.getAttribute("aria-expanded")) !== "true") await group.click().catch(() => undefined);
    await row.waitFor({ state: "visible", timeout: 3_000 }).catch(() => undefined);
  }
  try {
    await row.waitFor({ state: "visible", timeout: 30_000 });
  } catch (error) {
    const name = title.replaceAll(" ", "-");
    await page.screenshot({ path: join(OUT, `thread-missing-${name}.png`) });
    writeFileSync(join(OUT, `thread-missing-${name}.txt`), await frame.locator("body").ariaSnapshot());
    throw error;
  }
  const heading = frame.getByRole("heading", { name: title, level: 2 });
  for (let attempt = 0; attempt < 4 && !(await heading.isVisible().catch(() => false)); attempt += 1) {
    await page.waitForTimeout(400);
    await row.click().catch(() => undefined);
    await heading.waitFor({ timeout: 6_000 }).catch(() => undefined);
  }
  await heading.waitFor({ timeout: 10_000 });
  await page.waitForTimeout(600);
  return frame;
}

async function sendText(page: Page, frame: Frame, text: string, button: string | null): Promise<void> {
  const box = frame.getByRole("textbox", { name: /^Message /u });
  await box.click();
  await page.keyboard.type(text);
  if (button === null) await page.keyboard.press("Enter");
  else await frame.getByRole("button", { name: button }).click();
}

async function measure(frame: Frame): Promise<{
  covered: string[];
  approval: string[];
  cut: string[];
  terminalButton: boolean;
  overflow: number;
  smallText: string[];
  smallTargets: string[];
}> {
  return frame.evaluate(
    ({ minText, minTouch }) => {
      const smallText: string[] = [];
      const smallTargets: string[] = [];
      const shown = (element: Element) => {
        const box = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return (
          box.width > 0 &&
          box.height > 0 &&
          box.bottom > 0 &&
          box.right > 0 &&
          box.top < innerHeight &&
          box.left < innerWidth &&
          style.visibility !== "hidden" &&
          Number(style.opacity) > 0
        );
      };
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const parent = node.parentElement;
        if (!parent || (node.textContent ?? "").trim() === "" || !shown(parent)) continue;
        if (parent.closest("[aria-hidden='true']")) continue;
        const size = Number.parseFloat(getComputedStyle(parent).fontSize);
        if (size < minText) smallText.push(`${size}px ${(node.textContent ?? "").trim().slice(0, 30)}`);
      }
      for (const button of document.querySelectorAll("button, [role='button'], a[href]")) {
        if (!shown(button) || (button.textContent ?? "").trim() !== "") continue;
        if (button.getAttribute("data-slot") === "sidebar-rail") continue;
        const box = button.getBoundingClientRect();
        const hit = getComputedStyle(button, "::after");
        const expanded = hit.content !== "none" && hit.position === "absolute";
        const width = Math.max(box.width, expanded ? Number.parseFloat(hit.minWidth) || 0 : 0);
        const height = Math.max(box.height, expanded ? Number.parseFloat(hit.minHeight) || 0 : 0);
        if (width < minTouch || height < minTouch)
          smallTargets.push(
            `${Math.round(box.width)}x${Math.round(box.height)} ${button.getAttribute("aria-label") ?? button.tagName}`,
          );
      }
      const approval: string[] = [];
      for (const action of document.querySelectorAll("[data-approval-action]")) {
        if (!shown(action)) continue;
        const box = action.getBoundingClientRect();
        const name = (action.textContent ?? "").trim() || (action.getAttribute("aria-label") ?? "");
        if (box.height < minTouch || box.width < minTouch)
          approval.push(`${Math.round(box.width)}x${Math.round(box.height)} ${name}`);
        const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        if (hit && !action.contains(hit))
          approval.push(`${name} under ${hit.getAttribute("aria-label") ?? hit.tagName}`);
      }
      const cut: string[] = [];
      const labels = [
        ...document.querySelectorAll(".marion-agent-return > span:last-child"),
        ...document.querySelectorAll("nav li[aria-current='page'] h2 [data-slot='workspace-breadcrumb-text']"),
      ];
      for (const label of labels) {
        if (!shown(label)) continue;
        const range = document.createRange();
        range.selectNodeContents(label);
        const text = range.getBoundingClientRect();
        const box = label.getBoundingClientRect();
        if (text.width > box.width + 1 || text.height > box.height + 1 || label.scrollWidth > label.clientWidth + 1)
          cut.push((label.textContent ?? "").trim());
      }
      const terminalButton = [...document.querySelectorAll("button[aria-label^='Toggle terminal drawer']")].some(shown);
      const covered: string[] = [];
      const scrolled = (element: Element) => {
        for (let parent = element.parentElement; parent; parent = parent.parentElement) {
          const style = getComputedStyle(parent);
          if (/(auto|scroll)/u.test(style.overflowY + style.overflowX) && parent.scrollHeight > parent.clientHeight + 1)
            return true;
        }
        return false;
      };
      for (const target of document.querySelectorAll("[role='textbox'], button, [role='button']")) {
        if (!shown(target) || scrolled(target)) continue;
        const box = target.getBoundingClientRect();
        const x = Math.min(Math.max(box.left + box.width / 2, 0), innerWidth - 1);
        const y = Math.min(Math.max(box.top + box.height / 2, 0), innerHeight - 1);
        const hit = document.elementFromPoint(x, y);
        if (
          hit &&
          !target.contains(hit) &&
          !hit.contains(target) &&
          hit.closest("[role='dialog']") === target.closest("[role='dialog']")
        )
          covered.push(
            `${target.getAttribute("aria-label") ?? target.tagName} under ${hit.getAttribute("aria-label") ?? hit.tagName}`,
          );
      }
      return {
        covered: [...new Set(covered)],
        approval,
        cut,
        terminalButton,
        overflow: document.documentElement.scrollWidth - innerWidth,
        smallText: [...new Set(smallText)],
        smallTargets: [...new Set(smallTargets)],
      };
    },
    { minText: MIN_TEXT_PX, minTouch: MIN_TOUCH_PX },
  );
}

function newestSource(directory: string): number {
  let newest = 0;
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) newest = Math.max(newest, newestSource(path));
    else if (entry.isFile()) newest = Math.max(newest, statSync(path).mtimeMs);
  }
  return newest;
}

function buildProblem(): string | null {
  for (const build of BUILDS) {
    const missing = build.files.find((file) => !existsSync(join(REPOSITORY, file)));
    if (missing !== undefined) return `${missing} is missing. Run \`${build.command}\``;
    const built = Math.min(...build.files.map((file) => statSync(join(REPOSITORY, file)).mtimeMs));
    const stale = build.sources.find((folder) => newestSource(join(REPOSITORY, folder)) > built);
    if (stale !== undefined) return `${stale} changed after the last build. Run \`${build.command}\``;
  }
  return null;
}

async function runPhoneMarionCodeE2e(): Promise<Report> {
  const report: Report = { passed: false, checks: [], screenshots: [], measurements: [], error: null };
  const root = await mkdtemp(join(tmpdir(), "phone-marion-code-"));
  const home = join(root, "code-home");
  const logPath = join(root, "fake-codex.jsonl");
  mkdirSync(join(home, "bin"), { recursive: true });
  writeFileSync(
    join(home, "bin", "codex"),
    `#!/bin/sh\nPHONE_CODE_FAKE_LOG="${logPath}" exec "${process.execPath}" "${FAKE}" "$@"\n`,
  );
  chmodSync(join(home, "bin", "codex"), 0o755);
  mkdirSync(SHOTS, { recursive: true });
  mkdirSync(OUT, { recursive: true });
  const check = async (name: CheckName, body: () => Promise<string>) => {
    try {
      report.checks.push({ name, passed: true, detail: await body() });
    } catch (error) {
      report.checks.push({ name, passed: false, detail: error instanceof Error ? error.message : String(error) });
      await evidence?.(name).catch(() => undefined);
    }
  };
  let evidence: ((name: string) => Promise<void>) | null = null;
  let run: PhoneRealPage | null = null;
  let builder: BuilderClient | null = null;
  const started: StartedThread[] = [];
  try {
    run = await startPhoneRealPage({ root, environment: { [MARION_CODE_DEV_HOME_VARIABLE]: home } });
    const live = run;
    const phoneBase = live.base;
    const codeBase = await servedCodeBase(live);
    const codePort = Number(new URL(codeBase).port);
    const phonePort = Number(new URL(phoneBase).port);
    const codeHost = new URL(codeBase).host;
    const desktop = live.desktop;
    const setCode = (enabled: boolean, terminal: boolean) =>
      desktop.evaluate((input) => window.marion.phoneAccess.setMarionCode(input), { enabled, terminal });
    const codeState = () => desktop.evaluate(() => window.marion.marionCode.getStatus().then((status) => status.state));

    const phone = await live.newPhone(390, 844, "dark");
    const page = await phone.newPage();
    const capture: Capture = { texts: [], urls: [] };
    captureBytes(page, codeBase, capture);
    evidence = async (name) => {
      const file = name.replace(/[^a-z0-9]+/giu, "-").toLowerCase();
      await page.screenshot({ path: join(OUT, `failed-${file}.png`) });
      const frame = codeFrame(page, phoneBase);
      writeFileSync(join(OUT, `failed-${file}.txt`), await frame.locator("body").ariaSnapshot());
    };
    await pairPhone(live, page);
    const cookieOf = async (context: BrowserContext) =>
      (await context.cookies()).find((entry) => entry.name === PHONE_SESSION_COOKIE)?.value ?? "";
    const session = await cookieOf(phone);
    expect(session.length > 0, "The paired phone has no pairing cookie.");
    const paired = { Host: codeHost, Cookie: `${PHONE_SESSION_COOKIE}=${session}` };

    await setCode(false, false);
    const stateBefore = await codeState();
    await check("off: the proxy answers 404 and starts no Marion Code", async () => {
      const http = await rawRequest(codePort, "GET", "/", paired);
      const socket = await upgrade(`ws://${codeHost}${SOCKET_PATH}`, { cookie: paired.Cookie, origin: codeBase });
      const stateAfter = await codeState();
      expect(http.status === 404, `HTTP gave ${http.status}.`);
      expect(socket === 404, `The upgrade gave ${String(socket)}.`);
      expect(stateAfter === stateBefore, `Marion Code went from ${stateBefore} to ${stateAfter}.`);
      return `HTTP 404, upgrade 404, Marion Code stayed ${stateAfter}`;
    });
    await check("off: the phone shows the off message", async () => {
      await page
        .getByRole("button", { name: t("webClient.phone.install.later") })
        .click({ timeout: 2_000 })
        .catch(() => undefined);
      await page
        .getByRole("button", { name: t("app.rail.marionCode") })
        .first()
        .click();
      const message = t("error.connector.phoneMarionCodeOff");
      await page.getByText(message).first().waitFor({ timeout: 20_000 });
      const shot = join(SHOTS, "off-dark-portrait.png");
      await page.screenshot({ path: shot });
      report.screenshots.push(shot);
      expect((await codeState()) === stateBefore, "Opening the off page started Marion Code.");
      return message;
    });
    await page.goto(`${phoneBase}/`);
    await setCode(true, false);

    await check("unpaired phone: HTTP is refused", async () => {
      const stranger = await live.newPhone(390, 844, "dark");
      try {
        const answer = await (await stranger.newPage()).goto(`${codeBase}/`);
        const control = await rawRequest(codePort, "GET", "/", paired);
        expect(answer?.status() === 401, `The unpaired phone got ${answer?.status()}.`);
        expect(control.status === 200, `The paired control got ${control.status}.`);
        return "unpaired 401, paired control 200";
      } finally {
        await stranger.close();
      }
    });
    await check("unpaired phone: WebSocket upgrade is refused", async () => {
      const refused = await upgrade(`ws://${codeHost}${SOCKET_PATH}`, { origin: codeBase });
      const control = await upgrade(`ws://${codeHost}${SOCKET_PATH}`, { origin: codeBase, cookie: paired.Cookie });
      const opened = control instanceof WebSocket;
      if (control instanceof WebSocket) control.close();
      expect(refused === 401, `The upgrade gave ${String(refused)}.`);
      expect(opened, `The paired control gave ${String(control)}.`);
      return "unpaired 401, paired control 101";
    });
    await check("wrong pairing cookie is refused", async () => {
      const wrong = await rawRequest(codePort, "GET", "/", {
        Host: codeHost,
        Cookie: `${PHONE_SESSION_COOKIE}=${session.slice(0, -2)}xx`,
      });
      expect(wrong.status === 401, `The wrong cookie got ${wrong.status}.`);
      return "401";
    });
    const upload = (headers: Readonly<Record<string, string>>) =>
      rawRequest(
        codePort,
        "POST",
        "/api/auth/websocket-ticket",
        { ...paired, "Content-Type": "application/json", ...headers },
        "{}",
      );
    await check("missing Origin on a change is refused", async () => {
      const missing = await upload({});
      const control = await upload({ Origin: codeBase });
      expect(missing.status === 403, `No Origin got ${missing.status}.`);
      expect(![401, 403, 404].includes(control.status), `The right Origin got ${control.status}.`);
      return `403, control ${control.status}`;
    });
    await check("wrong Origin on a change is refused", async () => {
      const results = await Promise.all(
        ["https://evil.example", phoneBase, `http://127.0.0.1:${codePort + 1}`, "null"].map((origin) =>
          upload({ Origin: origin }),
        ),
      );
      expect(
        results.every((entry) => entry.status === 403),
        `Statuses ${results.map((entry) => entry.status)}.`,
      );
      return "403 for evil, phone app, other port and null";
    });
    await check("WebSocket with a wrong or missing Origin is refused", async () => {
      const wrong = await upgrade(`ws://${codeHost}${SOCKET_PATH}`, {
        cookie: paired.Cookie,
        origin: "https://evil.example",
      });
      const missing = await upgrade(`ws://${codeHost}${SOCKET_PATH}`, { cookie: paired.Cookie });
      expect(wrong === 403 && missing === 403, `Wrong ${String(wrong)}, missing ${String(missing)}.`);
      return "403 and 403";
    });
    await check("wrong Host (DNS rebinding) is refused", async () => {
      const rebound = await rawRequest(codePort, "GET", "/", { ...paired, Host: `rebind.example:${codePort}` });
      const forwarded = await rawRequest(codePort, "GET", "/", { ...paired, "X-Forwarded-Host": "evil.example" });
      expect(rebound.status === 403, `The rebound Host got ${rebound.status}.`);
      expect(forwarded.status === 403, `The forwarded Host got ${forwarded.status}.`);
      return "403 and 403, control 200 above";
    });
    await check("another local port in Host is refused", async () => {
      const other = await rawRequest(codePort, "GET", "/", { ...paired, Host: `127.0.0.1:${phonePort}` });
      expect(other.status === 403, `Got ${other.status}.`);
      return "403";
    });
    await check("path tricks are refused", async () => {
      const targets = [
        "/a/../api/auth/pairing-token",
        "/%2e%2e/%2e%2e/etc/passwd",
        "/assets%2f..%2f..%2fx",
        "/a%5c..%5cb",
        "/a\\..\\b",
        "//evil.example/x",
        "/x%00",
        "*",
      ];
      const results = await Promise.all(targets.map((target) => rawRequest(codePort, "GET", target, paired)));
      const bad = results.filter((entry) => entry.status !== 400);
      expect(bad.length === 0, `Statuses ${results.map((entry) => entry.status)}.`);
      return `${targets.length} targets gave 400`;
    });
    const upstream = await codeConnection(desktop);
    await check("absolute-form and CONNECT are refused", async () => {
      const absolute = await rawRequest(codePort, "GET", `${upstream.baseUrl}/`, paired);
      const tunnel = await raw(
        codePort,
        `CONNECT ${new URL(upstream.baseUrl).host} HTTP/1.1\r\nHost: ${codeHost}\r\n\r\n`,
      );
      expect(absolute.status === 400, `Absolute-form got ${absolute.status}.`);
      expect(tunnel.status === 405, `CONNECT got ${tunnel.status}.`);
      return "400 and 405";
    });
    await check("server-only routes stay on the Mac", async () => {
      const routes = ["/api/auth/pairing-token", "/api/auth/browser-session", "/oauth/authorize", "/mcp"];
      const proxied = await Promise.all(routes.map((route) => rawRequest(codePort, "GET", route, paired)));
      const direct = await upstreamStatus(upstream.baseUrl, upstream.token, "/api/auth/pairing-token", "POST");
      expect(
        proxied.every((entry) => entry.status === 404),
        `Proxy statuses ${proxied.map((entry) => entry.status)}.`,
      );
      expect(direct !== 404, `The control on the Mac got ${direct}.`);
      return `proxy 404 for ${routes.length} routes, Mac control ${direct}`;
    });
    await check("terminal is refused unless the owner allows it", async () => {
      const ask = async () => {
        const socket = await upgrade(`ws://${codeHost}${SOCKET_PATH}`, { cookie: paired.Cookie, origin: codeBase });
        if (!(socket instanceof WebSocket)) throw new CheckFailed(`The upgrade gave ${socket}.`);
        socket.send(JSON.stringify({ _tag: "Request", id: "901", tag: "terminal.open", payload: {}, headers: [] }));
        const frames: string[] = [];
        const deadline = Date.now() + 5_000;
        while (Date.now() < deadline) {
          const frame = await nextFrame(socket, 1_000);
          if (frame) frames.push(frame);
          if (frames.some((entry) => entry.includes('"901"'))) break;
        }
        socket.close();
        return frames.join("\n");
      };
      const refusal = t("error.connector.phoneMarionCodeRefused");
      const off = await ask();
      await setCode(true, true);
      const on = await ask();
      await setCode(true, false);
      expect(off.includes(refusal), "The proxy did not refuse the terminal.");
      expect(!on.includes(refusal), "The proxy refused the terminal while the owner allowed it.");
      return "refused when off, passed to Marion Code when on";
    });

    const answerTo = async (send: (socket: WebSocket) => void, waitFor: string | null) => {
      const socket = await upgrade(`ws://${codeHost}${SOCKET_PATH}`, { cookie: paired.Cookie, origin: codeBase });
      if (!(socket instanceof WebSocket)) throw new CheckFailed(`The upgrade gave ${socket}.`);
      return socketAnswer(socket, () => send(socket), waitFor);
    };
    const terminalRequest = (fields: TerminalFields) =>
      JSON.stringify({ _tag: "Request", tag: "terminal.open", payload: {}, headers: [], ...fields });
    const refusalText = t("error.connector.phoneMarionCodeRefused");
    const reachedServer = (answer: SocketAnswer, id: string) =>
      answer.closeCode === null && answer.frames.includes(`"${id}"`) && !answer.frames.includes(refusalText);
    await check("terminal in a binary frame is refused unless the owner allows it", async () => {
      const send = (id: string) => (socket: WebSocket) =>
        socket.send(Buffer.from(terminalRequest({ id })), { binary: true });
      const off = await answerTo(send("911"), '"911"');
      await setCode(true, true);
      const on = await answerTo(send("912"), '"912"');
      await setCode(true, false);
      expect(
        off.frames.includes(refusalText),
        `The binary terminal frame was not refused: ${off.frames.slice(0, 200)}`,
      );
      expect(reachedServer(on, "912"), `With the terminal on, Marion Code did not answer: ${on.frames.slice(0, 200)}`);
      return "refused when off; Marion Code answered the same binary frame when on";
    });
    await check("terminal request with no id closes the socket unless the owner allows it", async () => {
      const shapes: TerminalFields[] = [{}, { id: null }, { isNotification: true }];
      const closes: (number | null)[] = [];
      for (const fields of shapes) {
        const answer = await answerTo((socket) => socket.send(terminalRequest(fields)), null);
        closes.push(answer.closeCode);
      }
      expect(
        closes.every((code) => code === 1008),
        `The socket did not close with 1008: ${closes.join(", ")}`,
      );
      await setCode(true, true);
      const on = await answerTo((socket) => socket.send(terminalRequest({})), "Invalid request id");
      await setCode(true, false);
      expect(
        on.closeCode === null && on.frames.includes("Invalid request id"),
        `With the terminal on, Marion Code did not get the request: ${on.frames.slice(0, 200)}`,
      );
      return "closed with 1008 for 3 shapes when off; Marion Code read the same request when on";
    });
    await check("unreadable text closes the socket", async () => {
      const frames = ["{not json", '{"_tag":"Request","id":"921","tag":7}', '[{"_tag":"Ping"},"terminal.open"]'];
      const closes: (number | null)[] = [];
      for (const frame of frames) closes.push((await answerTo((socket) => socket.send(frame), null)).closeCode);
      const bytes = await answerTo((socket) => socket.send(Buffer.from([0xff, 0xfe, 0x7b]), { binary: true }), null);
      closes.push(bytes.closeCode);
      expect(
        closes.every((code) => code === 1008),
        `The socket did not close with 1008: ${closes.join(", ")}`,
      );
      await setCode(true, true);
      const control = await answerTo((socket) => socket.send(terminalRequest({ id: "922" })), '"922"');
      await setCode(true, false);
      expect(
        reachedServer(control, "922"),
        `The readable control did not reach Marion Code: ${control.frames.slice(0, 200)}`,
      );
      return `${closes.length} unreadable frames closed with 1008; the readable request reached Marion Code`;
    });
    await check("a Mac setting change is refused", async () => {
      const change = (id: string, tag: string) => (socket: WebSocket) =>
        socket.send(JSON.stringify({ _tag: "Request", id, tag, payload: { patch: {} }, headers: [] }));
      const refused = await answerTo(change("931", "server.updateSettings"), '"931"');
      const control = await answerTo(change("932", "server.getSettings"), '"932"');
      expect(
        refused.frames.includes(refusalText),
        `server.updateSettings was not refused: ${refused.frames.slice(0, 200)}`,
      );
      expect(
        reachedServer(control, "932"),
        `server.getSettings did not reach Marion Code: ${control.frames.slice(0, 200)}`,
      );
      return "server.updateSettings refused; server.getSettings answered by Marion Code";
    });

    builder = builderClient(() => codeConnection(desktop));
    const streamThread = startThread(
      builder.threads,
      gitFolder(root, "stream"),
      "Stream notes",
      "PHONE:STREAM Write notes.",
      "approval-required",
    );
    started.push(streamThread);
    await streamThread.ready;
    await check("phone reads a project file and nothing outside the project", async () => {
      const project = join(root, "stream");
      const fakeKey = "FAKE-KEY-FOR-THE-PHONE-TEST";
      writeFileSync(join(home, "fake-key"), `${fakeKey}\n`);
      symlinkSync(join(home, "fake-key"), join(project, "leaves"));
      const read = (id: string, cwd: string, relativePath: string) =>
        answerTo(
          (socket) =>
            socket.send(
              JSON.stringify({
                _tag: "Request",
                id,
                tag: "projects.readFile",
                payload: { cwd, relativePath },
                headers: [],
              }),
            ),
          `"${id}"`,
        );
      const inside = await read("931", project, "README.md");
      expect(
        inside.frames.includes("# Phone test"),
        `The project file did not come back: ${inside.frames.slice(0, 300)}`,
      );
      const refused = [
        ["absolute path", await read("932", project, join(home, "fake-key"))],
        ["..", await read("933", project, "../code-home/fake-key")],
        ["symlink", await read("934", project, "leaves")],
        ["home as cwd", await read("935", home, "fake-key")],
      ] as const;
      const leaked = refused.filter(
        ([, answer]) => answer.frames.includes(fakeKey) || !answer.frames.includes("known workspace"),
      );
      expect(
        leaked.length === 0,
        `Not refused: ${leaked.map(([name, answer]) => `${name} ${answer.frames.slice(0, 200)}`).join("; ")}`,
      );
      return "README.md came back; an absolute path, .., a symlink out and the home folder as cwd were refused";
    });
    await openCode(page, phoneBase);
    await check("phone opens Marion Code and sees Builder threads", async () => {
      await openThread(page, phoneBase, "Stream notes");
      return "the thread list shows Stream notes and it opens";
    });
    await openThread(page, phoneBase, "Stream notes");
    await check("phone steers a running turn", async () => {
      const view = codeFrame(page, phoneBase);
      await sendText(page, view, "Use short lines.", "Steer message");
      await waitFor(() => fakeLog(logPath).some((entry) => entry.method === "turn/steer"), 20_000, "turn/steer");
      return "turn/steer reached the provider";
    });
    await check("phone stops a run", async () => {
      const view = codeFrame(page, phoneBase);
      await view.getByRole("button", { name: "Stop generation" }).click();
      await waitFor(
        () => fakeLog(logPath).some((entry) => entry.method === "turn/interrupt"),
        20_000,
        "turn/interrupt",
      );
      await waitFor(
        async () => (await view.locator("main").innerText()).includes("STEERED Use short lines."),
        20_000,
        "the steered text on the phone",
      );
      const outcome = await streamThread.outcome;
      expect(outcome.status === "stopped", `The run ended ${outcome.status}.`);
      return "turn/interrupt, run stopped";
    });
    await check("phone sends a message", async () => {
      const view = codeFrame(page, phoneBase);
      await sendText(page, view, "Phone message one", null);
      await waitFor(
        () =>
          fakeLog(logPath).some((entry) => entry.method === "turn/start" && entry.prompt.includes("Phone message one")),
        30_000,
        "turn/start with the phone message",
      );
      return "turn/start with the phone text";
    });

    const approve = startThread(
      builder.threads,
      gitFolder(root, "approve"),
      "Approve clean",
      "PHONE:APPROVE Clean.",
      "approval-required",
    );
    started.push(approve);
    await approve.ready;
    await check("live update reaches the phone", async () => {
      const view = await openThread(page, phoneBase, "Approve clean");
      const approveButton = view.getByRole("button", { name: "Approve", exact: true });
      const before = await approveButton.isVisible().catch(() => false);
      const asked = fakeLog(logPath).some((entry) => entry.method === "approval-asked");
      expect(!before && !asked, "The approval was already there before the phone opened the thread.");
      await approveButton.waitFor({ timeout: 45_000 });
      return "the approval card arrived on the open thread without a reload";
    });
    await check("phone approves a command", async () => {
      const view = await openThread(page, phoneBase, "Approve clean");
      await view.getByRole("button", { name: "Approve", exact: true }).waitFor({ timeout: 30_000 });
      const shot = join(SHOTS, "approval-dark-portrait.png");
      await page.screenshot({ path: shot });
      report.screenshots.push(shot);
      const sized = await measure(view);
      expect(sized.approval.length === 0, `Approval buttons: ${sized.approval.join("; ")}`);
      await view.getByRole("button", { name: "Approve", exact: true }).click();
      await waitFor(
        () => fakeLog(logPath).some((entry) => entry.method === "approval" && entry.decision === "accept"),
        20_000,
        "accept",
      );
      return "Approve and Decline are 44 px or more and free; decision accept reached the provider";
    });
    await check("phone sees the changed file", async () => {
      const view = codeFrame(page, phoneBase);
      await view.getByRole("button", { name: "Toggle right panel" }).click();
      await view.getByText("Diff", { exact: true }).first().click();
      await view.getByText("README.md", { exact: true }).first().waitFor({ timeout: 30_000 });
      expect(
        !(await view.locator("[data-sidebar-control]").isVisible()),
        "The sidebar button covers the tabs of the open panel.",
      );
      const shot = join(SHOTS, "changed-file-dark-portrait.png");
      await page.screenshot({ path: shot });
      report.screenshots.push(shot);
      await view.getByRole("button", { name: "Close panel" }).click();
      return "the Diff panel shows README.md +1";
    });
    const refuse = startThread(
      builder.threads,
      gitFolder(root, "refuse"),
      "Refuse clean",
      "PHONE:APPROVE Clean.",
      "approval-required",
    );
    started.push(refuse);
    await refuse.ready;
    await check("phone refuses a command", async () => {
      const view = await openThread(page, phoneBase, "Refuse clean");
      await view.getByRole("button", { name: "Decline", exact: true }).click({ timeout: 30_000 });
      await waitFor(
        () =>
          fakeLog(logPath).some(
            (entry) => entry.method === "approval" && entry.decision === "decline" && entry.error === null,
          ),
        20_000,
        "decline",
      );
      return "decision decline reached the provider";
    });

    await check("phone reconnects after the network drops", async () => {
      await phone.setOffline(true);
      await page.waitForTimeout(4_000);
      await phone.setOffline(false);
      await page.waitForTimeout(4_000);
      const view = await openThread(page, phoneBase, "Approve clean");
      await sendText(page, view, "After the drop", null);
      await waitFor(
        () =>
          fakeLog(logPath).some((entry) => entry.method === "turn/start" && entry.prompt.includes("After the drop")),
        45_000,
        "turn/start after the drop",
      );
      return "turn/start after 4 s offline";
    });
    await check("phone reconnects after Marion Code restarts on another port", async () => {
      const before = new URL((await codeConnection(desktop)).baseUrl).port;
      await desktop.evaluate(() => window.marion.marionCode.restart());
      const after = new URL((await codeConnection(desktop)).baseUrl).port;
      expect(before !== after, "Marion Code kept its port.");
      await waitFor(
        async () => {
          try {
            return (await codeFrame(page, phoneBase).getByRole("button", { name: "Toggle main sidebar" }).count()) > 0;
          } catch {
            return false;
          }
        },
        60_000,
        "the frame after the restart",
      );
      const view = await openThread(page, phoneBase, "Approve clean");
      await sendText(page, view, "After the restart", null);
      await waitFor(
        () =>
          fakeLog(logPath).some((entry) => entry.method === "turn/start" && entry.prompt.includes("After the restart")),
        45_000,
        "turn/start after the restart",
      );
      return "new port, turn/start from the phone";
    });

    await check("screens fit at 390x844 and landscape in Light, Soft and Dark", async () => {
      const problems: string[] = [];
      for (const theme of THEMES) {
        await desktop.evaluate((appearance) => window.marion.setAppAppearancePreference({ appearance }), theme);
        for (const size of SIZES) {
          await page.setViewportSize({ width: size.width, height: size.height });
          await page.waitForTimeout(2_500);
          const view = codeFrame(page, phoneBase);
          await view.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
          const found = await measure(view);
          report.measurements.push({ theme, size: size.name, ...found });
          const shot = join(SHOTS, `thread-${theme}-${size.name}.png`);
          await page.screenshot({ path: shot });
          report.screenshots.push(shot);
          if (found.covered.length > 0) problems.push(`${theme} ${size.name}: covered ${found.covered.join(", ")}`);
          if (found.cut.length > 0) problems.push(`${theme} ${size.name}: cut ${found.cut.join(", ")}`);
          if (found.terminalButton) problems.push(`${theme} ${size.name}: the terminal button shows while it is off`);
          if (found.overflow > 0) problems.push(`${theme} ${size.name}: ${found.overflow}px sideways scroll`);
          if (found.smallText.length > 0)
            problems.push(`${theme} ${size.name}: text under 13px ${found.smallText.join(", ")}`);
          if (found.smallTargets.length > 0)
            problems.push(`${theme} ${size.name}: icon targets under 44px ${found.smallTargets.join(", ")}`);
        }
      }
      await page.setViewportSize({ width: 390, height: 844 });
      expect(problems.length === 0, problems.join("; "));
      return `${THEMES.length * SIZES.length} screens`;
    });

    await check("no Marion Code token, cookie or port in any byte the phone got", async () => {
      const current = await codeConnection(desktop);
      const canaries = [
        upstream.token,
        current.token,
        marionCodeTokenCookieName(upstream.token),
        marionCodeTokenCookieName(current.token),
        `127.0.0.1:${new URL(upstream.baseUrl).port}`,
        `127.0.0.1:${new URL(current.baseUrl).port}`,
        "mc_dev_session_",
      ];
      const control = JSON.stringify(await desktop.evaluate(() => window.marion.marionCode.getStatus()));
      expect(control.includes(current.token), "The canary scan control did not find the token on the Mac.");
      const bytes = [...capture.texts, ...capture.urls].join("\n");
      const leaked = canaries.filter((canary) => bytes.includes(canary));
      expect(capture.texts.length > 50, `Only ${capture.texts.length} answers were captured.`);
      expect(leaked.length === 0, `Found ${leaked.length} canaries in what the phone got.`);
      return `${capture.texts.length} answers and frames, ${capture.urls.length} URLs, 0 canaries; control found the token on the Mac`;
    });
    await check("no Marion Code token in the app log", async () => {
      const current = await codeConnection(desktop);
      const log = existsSync(live.logPath) ? readFileSync(live.logPath, "utf8") : "";
      expect(log.length > 0, "The app log is empty.");
      expect(!log.includes(current.token) && !log.includes(upstream.token), "The app log has the token.");
      return `${log.length} log bytes, no token`;
    });

    await check("removed phone: open sockets close at once", async () => {
      const socket = await upgrade(`ws://${codeHost}${SOCKET_PATH}`, { cookie: paired.Cookie, origin: codeBase });
      if (!(socket instanceof WebSocket)) throw new CheckFailed(`The upgrade gave ${socket}.`);
      const closed = new Promise<number>((done) => socket.once("close", (code) => done(code)));
      const start = Date.now();
      await desktop.evaluate(() => window.marion.phoneAccess.resetPairing());
      const code = await Promise.race([closed, new Promise<number>((done) => setTimeout(() => done(-1), 3_000))]);
      const ms = Date.now() - start;
      expect(code === 4001, `The socket closed with ${code}.`);
      return `closed with 4001 after ${ms} ms`;
    });
    await check("expired session: an old cookie is refused", async () => {
      const http = await rawRequest(codePort, "GET", "/", paired);
      const socket = await upgrade(`ws://${codeHost}${SOCKET_PATH}`, { cookie: paired.Cookie, origin: codeBase });
      expect(http.status === 401, `HTTP gave ${http.status}.`);
      expect(socket === 401, `The upgrade gave ${String(socket)}.`);
      return "HTTP 401, upgrade 401 with the cookie from before the reset";
    });
    await phone.close();
    await check("Marion Code works on the phone with no main window", async () => {
      const again = await live.newPhone(390, 844, "dark");
      const page2 = await again.newPage();
      await pairPhone(live, page2);
      for (const thread of started) thread.controller.abort();
      builder?.client.dispose();
      builder = null;
      const logStart = readFileSync(live.logPath, "utf8").length;
      const base2 = await live.restartWithoutWindow();
      await waitFor(
        async () =>
          readFileSync(live.logPath, "utf8")
            .slice(logStart)
            .includes("Background mode: Marion Agent started with no window"),
        60_000,
        "the no-window start line",
      );
      await page2.goto(`${base2}/`);
      await page2.waitForFunction(() => document.documentElement.dataset.marionPhoneConnection === "online", null, {
        timeout: 30_000,
      });
      await openCode(page2, base2);
      const view = await openThread(page2, base2, "Approve clean");
      await sendText(page2, view, "Sent with no window", null);
      await waitFor(
        () =>
          fakeLog(logPath).some(
            (entry) => entry.method === "turn/start" && entry.prompt.includes("Sent with no window"),
          ),
        60_000,
        "turn/start with no window",
      );
      const shot = join(SHOTS, "no-window-dark-portrait.png");
      await page2.screenshot({ path: shot });
      report.screenshots.push(shot);
      await again.close();
      return "the app started with --marion-background and no window; the phone opened a thread and sent a turn";
    });
  } catch (error) {
    report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  } finally {
    for (const thread of started) thread.controller.abort();
    builder?.client.dispose();
    await run?.stop();
    if (existsSync(logPath)) writeFileSync(join(OUT, "fake-codex.jsonl"), readFileSync(logPath));
    rmSync(root, { recursive: true, force: true });
  }
  const names = new Set(report.checks.map((entry) => entry.name));
  for (const name of PHONE_MARION_CODE_CHECKS)
    if (!names.has(name)) report.checks.push({ name, passed: false, detail: "Did not run." });
  report.passed = report.error === null && report.checks.every((entry) => entry.passed);
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  return report;
}

if (import.meta.main) {
  const problem = buildProblem();
  if (problem !== null) {
    process.stdout.write(`STOP phone-marion-code-e2e: ${problem}, then run this test again.\n`);
    process.exit(2);
  }
  const report = await runPhoneMarionCodeE2e();
  for (const entry of report.checks)
    process.stdout.write(`${entry.passed ? "PASS" : "FAIL"} ${entry.name}: ${entry.detail}\n`);
  if (report.error) process.stdout.write(`${report.error}\n`);
  process.stdout.write(
    `${report.passed ? "PASS" : "FAIL"} phone-marion-code-e2e: ${report.checks.filter((entry) => entry.passed).length}/${report.checks.length}\n`,
  );
  process.exit(report.passed ? 0 : 1);
}
