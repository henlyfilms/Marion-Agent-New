import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { extname, join, normalize } from "node:path";
import { deflateSync } from "node:zlib";
import { translateFor } from "@marion/i18n";
import { Effect, Result } from "effect";
import { imageFitter, sipsImageCodec } from "../../src/backend/agent/image-fit";
import { IMAGE_LIMITS, IMAGE_TARGETS } from "../../src/backend/agent/image-limits";
import { pairPhone } from "../phone-real-page-harness";
import {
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

async function phoneWithMainWindowClosed(room: RoomContext): Promise<string> {
  const app = await room.app();
  const context = await app.newPhone(390, 844);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => {
    if (!BENIGN_PAGE_ERRORS.some((pattern) => pattern.test(error.message))) errors.push(error.message);
  });
  try {
    await pairPhone(app, page);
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

    const desktop = app.desktop;
    const closed = new Promise<"closed">((done) => desktop.once("close", () => done("closed")));
    await desktop.evaluate("window.close()").catch(() => undefined);
    const outcome = await Promise.race([
      closed,
      desktop
        .waitForFunction(() => document.visibilityState === "hidden", null, { timeout: 15_000 })
        .then(() => "hidden" as const),
    ]);
    process.kill(app.appPid, 0);
    expect(
      await page.evaluate(() => document.documentElement.dataset.marionPhoneConnection === "online"),
      "The phone page went offline when the main window closed.",
    );

    const text = `Background check ${marker}`;
    await composer.click();
    await page.keyboard.type(text);
    const before = await page.getByText("Request flow").count();
    const lengths = new Set<number>();
    let sampling = true;
    const sample = (async () => {
      while (sampling) {
        lengths.add(await page.evaluate(() => document.body.innerText.length));
        await page.waitForTimeout(60);
      }
    })();
    try {
      await page.keyboard.press("Enter");
      await page.getByText(text).first().waitFor({ timeout: 15_000 });
      const deadline = Date.now() + 45_000;
      while ((await page.getByText("Request flow").count()) <= before) {
        expect(Date.now() < deadline, "The answer did not reach the phone while the main window was closed.");
        await page.waitForTimeout(100);
      }
    } finally {
      sampling = false;
      await sample;
    }
    expect(lengths.size >= 4, `The answer arrived in ${lengths.size} steps, not as a live stream.`);
    const sameDocument = await page.evaluate("window.__testRoomMarker");
    expect(sameDocument === marker, "The phone page reloaded.");
    expect(errors.length === 0, `The phone page had errors: ${errors.join("; ")}`);
    return `main window ${outcome}; the app process lives; the phone stayed online, streamed the answer in ${lengths.size} steps and did not reload`;
  } finally {
    await context.close();
  }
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
        return `live-tool-progress-e2e: ACP, Codex and Claude steps; live-work-e2e: plan, workers, Builder plan, phone card; ${phone}; ${push}`;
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
