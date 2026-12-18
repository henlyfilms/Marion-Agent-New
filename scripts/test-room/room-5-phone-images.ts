import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { extname, join, normalize } from "node:path";
import { deflateSync } from "node:zlib";
import { isDynamicRecord } from "@marion/contracts/runtime-values";
import { translateFor } from "@marion/i18n";
import { Effect, Result } from "effect";
import type { Page } from "playwright-core";
import { imageFitter, sipsImageCodec } from "../../src/backend/agent/image-fit";
import { IMAGE_LIMITS, IMAGE_TARGETS } from "../../src/backend/agent/image-limits";
import { pairPhone } from "../phone-real-page-harness";
import {
  codexLog,
  LIVE_COMMAND,
  LIVE_DONE,
  LIVE_OPTIONS,
  LIVE_PLAN,
  LIVE_PROMPT,
  LIVE_QUESTION,
  LIVE_SUBAGENT_PROMPT,
} from "./fake-codex";
import {
  booleanAt,
  expect,
  numberAt,
  OUT,
  ProofFailed,
  REPOSITORY,
  type Room,
  type RoomContext,
  recordAt,
  requireChecks,
  requireReport,
  type TestApp,
} from "./harness";

const t = translateFor("en");

const phoneReconnect = (room: RoomContext) =>
  room.script("phone-reconnect-e2e", { report: ".marion-build/phone-reconnect-e2e/report.json" });
const phonePush = (room: RoomContext) =>
  room.script("phone-push-e2e", { report: ".marion-build/phone-push-e2e/report.json" });
const imagePipeline = (room: RoomContext) =>
  room.script("image-pipeline-e2e", { report: ".marion-build/image-pipeline-e2e/report.json" });
const providerImageMime = (room: RoomContext) =>
  room.script("provider-image-mime-e2e", { report: ".marion-build/provider-image-mime-e2e/report.json" });
const liveToolProgress = (room: RoomContext) =>
  room.script("live-tool-progress-e2e", { report: ".marion-build/live-tool-progress-e2e/report.json" });
const phoneRealPage = (room: RoomContext) =>
  room.script("phone-real-page-e2e", { report: ".marion-build/phone-real-page-e2e/report.json" });

const STORYBOOK = join(OUT, "storybook");
const PHONE_EVIDENCE = join(OUT, "phone-closed-window");
const BENIGN_PAGE_ERRORS = [/^ResizeObserver loop completed with undelivered notifications\.$/u];
const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
};

function headlessChromium(): string {
  const cache = join(homedir(), "Library/Caches/ms-playwright");
  const builds = existsSync(cache)
    ? readdirSync(cache)
        .filter((name) => name.startsWith("chromium_headless_shell-"))
        .sort((a, b) => Number(b.split("-")[1]) - Number(a.split("-")[1]))
    : [];
  for (const build of builds) {
    const executable = join(cache, build, "chrome-headless-shell-mac-arm64", "chrome-headless-shell");
    if (existsSync(executable)) return executable;
  }
  throw new ProofFailed(`No Playwright headless Chromium in ${cache}.`);
}

async function liveWork(room: RoomContext) {
  const browser = headlessChromium();
  const build = await room.command("storybook-build", join(REPOSITORY, "node_modules/.bin/storybook"), [
    "build",
    "--quiet",
    "-o",
    STORYBOOK,
  ]);
  expect(
    build.exitCode === 0 && existsSync(join(STORYBOOK, "iframe.html")),
    `The Storybook build failed: ${build.log}`,
  );
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) => {
      const path = normalize(decodeURIComponent(new URL(request.url).pathname)).replace(/^\/+/u, "");
      const file = join(STORYBOOK, path === "" ? "index.html" : path);
      if (!file.startsWith(STORYBOOK) || !existsSync(file) || !statSync(file).isFile())
        return new Response("Not found", { status: 404 });
      return new Response(readFileSync(file), {
        headers: { "content-type": CONTENT_TYPES[extname(file)] ?? "application/octet-stream" },
      });
    },
  });
  try {
    return await room.script("live-work-e2e", {
      report: ".marion-build/live-work-e2e/report.json",
      args: [`--storybook=http://127.0.0.1:${server.port}`, `--browser-executable=${browser}`],
    });
  } finally {
    await server.stop(true);
  }
}

const ELECTRON = `(process.mainModule ? process.mainModule.require("electron") : require("electron"))`;
const MAIN_WINDOW = `${ELECTRON}.BrowserWindow.getAllWindows().find((window) => { const url = window.webContents.getURL(); return url.startsWith("marion-app://app/index.html") && !url.includes("surface="); })`;
const CLOSE_ITEM = `(() => {
  const found = [];
  const walk = (menu) => { for (const item of menu.items) { if (item.submenu) walk(item.submenu); if (item.role === "close" || /^(CommandOrControl|CmdOrCtrl|Command|Cmd)\\+W$/iu.test(item.accelerator ?? "")) found.push(item); } };
  const menu = ${ELECTRON}.Menu.getApplicationMenu();
  if (menu) walk(menu);
  return found[0] ?? null;
})()`;

interface ClosedWindowSession {
  readonly menuItem: string | null;
  readonly hidden: boolean;
  readonly online: boolean;
  readonly streamSteps: number;
  readonly sameDocument: boolean;
  readonly errors: readonly string[];
  readonly seen: readonly string[];
  readonly answer: string;
  readonly reply: string;
  readonly codexTurns: number;
  readonly turns: string;
  readonly pairingRetries: readonly string[];
}

const sessions = new WeakMap<RoomContext, Promise<ClosedWindowSession>>();

function closedWindowSession(room: RoomContext): Promise<ClosedWindowSession> {
  const known = sessions.get(room);
  if (known) return known;
  const made = runClosedWindowSession(room);
  sessions.set(room, made);
  return made;
}

async function mainWindowState(app: TestApp): Promise<{ exists: boolean; visible: boolean }> {
  const state = await app.inspector.evaluate(
    `(() => { const window = ${MAIN_WINDOW}; return { exists: Boolean(window) && !window.isDestroyed(), visible: Boolean(window) && !window.isDestroyed() && window.isVisible() }; })()`,
  );
  const record = isDynamicRecord(state) ? state : null;
  return { exists: booleanAt(record, "exists") === true, visible: booleanAt(record, "visible") === true };
}

async function closeMainWindowFromMenu(app: TestApp): Promise<string | null> {
  const label = await app.inspector.evaluate(`(() => {
    const item = ${CLOSE_ITEM};
    const window = ${MAIN_WINDOW};
    if (!item || !window) return null;
    if (process.platform === "darwin" && item.role === "close") window.close();
    else item.click(undefined, window, window.webContents);
    return item.label || item.role || "close";
  })()`);
  if (typeof label === "string") return label;
  await app.inspector.evaluate(`(() => { ${MAIN_WINDOW}.close(); return true; })()`);
  return null;
}

async function recordTexts(page: Page, texts: readonly string[]): Promise<void> {
  await page.evaluate((wanted) => {
    const seen = new Set<string>();
    const look = () => {
      const shown = document.body.textContent ?? "";
      for (const text of wanted) if (shown.includes(text)) seen.add(text);
      document.documentElement.dataset.testRoomSeen = [...seen].join("\n");
    };
    look();
    new MutationObserver(look).observe(document.body, { childList: true, characterData: true, subtree: true });
  }, texts);
}

async function waitForText(page: Page, text: string, what: string): Promise<string> {
  await page
    .waitForFunction((wanted) => document.documentElement.dataset.testRoomSeen?.split("\n").includes(wanted), text, {
      timeout: 45_000,
      polling: 100,
    })
    .catch(async () => {
      mkdirSync(PHONE_EVIDENCE, { recursive: true });
      await page.screenshot({ path: join(PHONE_EVIDENCE, "missing.png"), fullPage: true });
      await writeFile(join(PHONE_EVIDENCE, "missing.txt"), await page.evaluate(() => document.body.innerText));
      throw new ProofFailed(
        `The phone page did not show ${what} ("${text}") while the main window was closed. See ${PHONE_EVIDENCE}.`,
      );
    });
  return what;
}

async function runClosedWindowSession(room: RoomContext): Promise<ClosedWindowSession> {
  const app = await room.app();
  const context = await app.newPhone(390, 844);
  const page = await context.newPage();
  const errors: string[] = [];
  const pairingRetries: string[] = [];
  page.on("pageerror", (error) => {
    if (!BENIGN_PAGE_ERRORS.some((pattern) => pattern.test(error.message))) errors.push(error.message);
  });
  try {
    await pairPhone(app, page).catch((error: unknown) => {
      pairingRetries.push(error instanceof Error ? error.message : String(error));
      return pairPhone(app, page);
    });
    const later = page.getByRole("button", { name: t("webClient.phone.install.later") });
    if (await later.isVisible()) await later.click();
    const marker = `test-room-${Date.now()}`;
    await page.evaluate(`window.__testRoomMarker = ${JSON.stringify(marker)}`);
    await page
      .getByRole("button", { name: /^Chief\./u })
      .first()
      .click();
    const composer = page.getByRole("textbox", { name: "Message Chief" });
    await composer.waitFor({ timeout: 15_000 });

    const before = await mainWindowState(app);
    expect(before.visible, "The main window was not open before the close.");
    const menuItem = await closeMainWindowFromMenu(app);
    const deadline = Date.now() + 15_000;
    let after = await mainWindowState(app);
    while (after.visible && Date.now() < deadline) {
      await page.waitForTimeout(100);
      after = await mainWindowState(app);
    }
    expect(!after.visible, "The main window is still visible after the close.");
    process.kill(app.appPid, 0);
    const online = await page.evaluate(() => document.documentElement.dataset.marionPhoneConnection === "online");

    const prompt = `${LIVE_PROMPT} ${marker}`;
    await composer.click();
    await page.keyboard.type(prompt);
    const lengths = new Set<number>();
    let sampling = true;
    const sample = (async () => {
      while (sampling) {
        lengths.add(await page.evaluate(() => document.body.innerText.length));
        await page.waitForTimeout(60);
      }
    })();
    const seen: string[] = [];
    const reply = `${LIVE_DONE} the ${LIVE_OPTIONS[1].toLowerCase()}.`;
    await recordTexts(page, [...LIVE_PLAN, LIVE_COMMAND, LIVE_SUBAGENT_PROMPT, LIVE_QUESTION, reply]);
    try {
      await page.keyboard.press("Enter");
      await page.getByText(prompt).first().waitFor({ timeout: 15_000 });
      for (const step of LIVE_PLAN) seen.push(await waitForText(page, step, `the plan step "${step}"`));
      seen.push(await waitForText(page, LIVE_COMMAND, "the running command"));
      seen.push(await waitForText(page, LIVE_SUBAGENT_PROMPT, "the subagent row"));
      seen.push(await waitForText(page, LIVE_QUESTION, "the question Action Card"));
      await page.locator(`input[type="radio"][value="${LIVE_OPTIONS[1]}"]`).first().check();
      const submit = page.locator('[data-slot="questionnaire-submit"]:visible').first();
      await submit.waitFor({ timeout: 5_000 }).then(
        () => submit.click(),
        () => undefined,
      );
      await waitForText(page, reply, "the answer after the question");
    } finally {
      sampling = false;
      await sample;
    }
    const log = codexLog(app.codexLogPath);
    const answered = log.find((entry) => entry.questionAnswer !== undefined);
    const answer = JSON.stringify(answered?.questionAnswer ?? null);
    const end = await mainWindowState(app);
    expect(!end.visible, "The main window came back during the phone session.");
    return {
      menuItem,
      hidden: !after.visible && !end.visible,
      online,
      streamSteps: lengths.size,
      sameDocument: (await page.evaluate("window.__testRoomMarker")) === marker,
      errors,
      seen,
      answer,
      reply,
      codexTurns: log.filter((entry) => entry.turnStarted !== undefined && entry.live === true).length,
      turns: JSON.stringify(log.filter((entry) => entry.turnStarted !== undefined)),
      pairingRetries,
    };
  } finally {
    await context.close();
  }
}

async function phoneWithMainWindowClosed(room: RoomContext): Promise<string> {
  const session = await closedWindowSession(room);
  expect(
    session.menuItem !== null,
    "The application menu has no Close Window item (Cmd+W), so Cmd+W cannot close the main window on macOS.",
  );
  expect(session.hidden, "The main window did not close.");
  expect(session.online, "The phone page went offline when the main window closed.");
  expect(session.streamSteps >= 4, `The phone got the work in ${session.streamSteps} steps, not as a live stream.`);
  expect(session.sameDocument, "The phone page reloaded.");
  expect(session.errors.length === 0, `The phone page had errors: ${session.errors.join("; ")}`);
  const retry =
    session.pairingRetries.length > 0 ? ` (pairing needed a second try: ${session.pairingRetries.join("; ")})` : "";
  return `menu item "${session.menuItem}" is in the app menu, and the close request that macOS sends for it closed the main window; the app lives; the phone stayed online and got the live work in ${session.streamSteps} steps with no reload${retry}`;
}

async function liveWorkOnPhone(room: RoomContext): Promise<string> {
  const session = await closedWindowSession(room);
  expect(session.codexTurns === 1, `The fake Codex ran ${session.codexTurns} live turns, not 1: ${session.turns}`);
  expect(
    session.answer.includes(LIVE_OPTIONS[1]),
    `The bot got the answer ${session.answer}, not "${LIVE_OPTIONS[1]}".`,
  );
  expect(session.errors.length === 0, `The phone page had errors: ${session.errors.join("; ")}`);
  return `with the main window closed the phone showed ${session.seen.join(", ")}; the phone answer ${session.answer} reached the bot and it replied "${session.reply}"`;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

function crc32(bytes: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function noisePng(width: number, height: number): Buffer {
  const rows: Buffer[] = [];
  for (let y = 0; y < height; y++) rows.push(Buffer.concat([Buffer.alloc(1), randomBytes(width * 3)]));
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(Buffer.concat(rows))),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

async function largePng(room: RoomContext): Promise<string> {
  const folder = await room.temporaryFolder("large-png");
  const sips = join(folder, "sips");
  mkdirSync(sips, { recursive: true });
  const png = noisePng(1800, 1000);
  expect(png.length > 4 * 1024 * 1024, `The large PNG has only ${png.length} bytes.`);
  await writeFile(join(folder, "large.png"), png);
  const fitter = imageFitter(sipsImageCodec({ temporaryRoot: sips }));
  const sizes: string[] = [];
  for (const target of IMAGE_TARGETS) {
    const result = await Effect.runPromise(Effect.result(fitter(png, target)));
    expect(Result.isSuccess(result), `${target}: ${Result.isFailure(result) ? result.failure.detail : "no image"}`);
    const image = result.success;
    const limit = IMAGE_LIMITS[target];
    const bytes = Buffer.from(image.base64, "base64").length;
    expect(
      limit.accepts.some((mime) => mime === image.mimeType),
      `${target} got ${image.mimeType}.`,
    );
    expect(bytes <= limit.maxBytes, `${target} got ${bytes} bytes, over ${limit.maxBytes}.`);
    expect(Math.max(image.width, image.height) <= limit.maxEdge, `${target} got ${image.width}x${image.height}.`);
    sizes.push(`${target} ${image.mimeType} ${bytes} B`);
  }
  rmSync(sips, { recursive: true, force: true });
  return `a ${png.length} byte PNG fits every target: ${sizes.join(", ")}`;
}

export const room5: Room = {
  number: 5,
  title: "Phone background mode, push, live UI and the image pipeline",
  requirements: [
    {
      id: "5.1",
      text: "With the main window closed the phone keeps its WebSocket and gets live events (real app)",
      prove: phoneWithMainWindowClosed,
    },
    {
      id: "5.2",
      text: "Live step, plan and subagent updates and Action Cards reach the phone UI",
      prove: async (room) => {
        const phoneSession = await liveWorkOnPhone(room);
        const progress = requireReport(await liveToolProgress(room));
        expect(numberAt(progress, "invalidEvents") === 0, "Live tool progress sent events that do not decode.");
        for (const provider of ["acp", "codex", "claude"])
          expect(recordAt(progress, provider) !== null, `Live tool progress has no ${provider} result.`);
        const work = requireReport(await liveWork(room));
        for (const key of ["livePlan", "workers", "builderPlan", "phoneCard", "toolChat"])
          expect(work[key] !== undefined, `live-work-e2e has no ${key} result.`);
        const phone = requireChecks(await phoneRealPage(room), [/^send-message$/u, /^live-answer$/u], "flows");
        const push = requireChecks(await phonePush(room), [
          /^Tapping an alert opens the Action Card: a new window gets the deep link, an open app gets a message$/u,
        ]);
        return `${phoneSession}; live-tool-progress-e2e: ACP, Codex and Claude steps; live-work-e2e: plan, workers, Builder plan, phone card; ${phone}; ${push}`;
      },
    },
    {
      id: "5.3",
      text: "The phone reconnects and catches up without location.reload()",
      prove: async (room) =>
        requireChecks(await phoneReconnect(room), [
          /^A dropped connection catches up by sequence number with no page reload$/u,
          /^After a Mac app restart the page refreshes its data in place; the draft and the card stay$/u,
          /^Live events flow again after the refresh$/u,
        ]),
    },
    {
      id: "5.4",
      text: "Web Push VAPID subscription and the ntfy and iMessage test alerts work",
      prove: async (room) =>
        requireChecks(await phonePush(room), [
          /^VAPID keys are made once and kept in the secret store$/u,
          /^The local push service decrypts each payload and checks the VAPID signature$/u,
          /^Send test alert works for ntfy and iMessage, and says when no iPhone gets push$/u,
          /^iMessage is sent through the stand-in osascript only when push reaches no iPhone$/u,
        ]),
    },
    {
      id: "5.5",
      text: "HEIC, AVIF, WebP, GIF, EXIF-rotated JPEG, a PNG over 4 MB and a missing file pass every provider with no drop and no crash",
      prove: async (room) => {
        const fixtures = [
          "base.heic",
          "turned.heic",
          "base.avif",
          "plain.webp",
          "base.gif",
          "moving.gif",
          "turned.jpg",
        ];
        const matrix = requireChecks(await imagePipeline(room), [
          ...fixtures.map((name) => new RegExp(`^fit ${name.replace(".", "\\.")} for `, "u")),
          /^a missing file gives a clear message$/u,
          /^(ACP|Pi|Codex|Claude|Ollama) sends an upright, fitted HEIC and reports the missing image inline$/u,
          /^ACP tells the chat about each image that does not fit in one request$/u,
        ]);
        const mime = requireReport(await providerImageMime(room));
        expect(Array.isArray(mime.errors) && mime.errors.length === 0, "provider-image-mime-e2e has errors.");
        const phone = requireChecks(await phoneRealPage(room), [/^photo-upload$/u, /^photo-sent$/u], "flows");
        return `${matrix}; provider-image-mime-e2e passed; ${phone}; ${await largePng(room)}`;
      },
    },
  ],
};
