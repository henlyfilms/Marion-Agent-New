import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { CHAT_COLOR_PRESETS } from "@marion/brand/chat-colors";
import { translateFor } from "@marion/i18n";
import { chromium, type Locator, type Page } from "playwright-core";
import { contrast } from "./ui-contrast";

const OUT = resolve(import.meta.dirname, "../.marion-build/reply-quote-markdown-e2e");
const storybook = process.argv.find((arg) => arg.startsWith("--storybook="))?.slice("--storybook=".length);
const browserExecutable = process.argv
  .find((arg) => arg.startsWith("--browser-executable="))
  ?.slice("--browser-executable=".length);
assert.ok(storybook, "Pass --storybook=<url> with the URL that `bun run storybook` reports.");

interface QuoteResult {
  text: string;
  heading: string;
  links: string[];
  listItems: string[];
}

interface Report {
  selectionWidths?: number[];
  minimumContrast?: { alternate: number; sent: number; presets: number };
  sent?: QuoteResult;
  composer?: QuoteResult;
  conversationSent?: QuoteResult;
  openFence?: { text: string; replyText: string; replyReachable: boolean };
  error?: string;
  passed: boolean;
}

const report: Report = { passed: false };

async function openStory(page: Page, id: string): Promise<void> {
  await page.goto(`${storybook}/iframe.html?id=${id}&viewMode=story`);
}

async function readQuote(quote: Locator): Promise<QuoteResult> {
  await quote.waitFor({ timeout: 60_000 });
  return {
    text: (await quote.textContent()) ?? "",
    heading: (await quote.getByRole("heading", { level: 2, includeHidden: true }).textContent()) ?? "",
    links: await quote.getByRole("link", { includeHidden: true }).allTextContents(),
    listItems: await quote.getByRole("listitem", { includeHidden: true }).allTextContents(),
  };
}

function assertMarkdownQuote(quote: QuoteResult, where: string): void {
  assert.equal(quote.heading, "Launch plan", `${where}: the heading must render as a heading.`);
  assert.ok(
    quote.links.some((link) => link.includes("the release guide")),
    `${where}: the link must render as a link.`,
  );
  assert.equal(quote.listItems.length, 2, `${where}: the list must render as list items.`);
  assert.ok(quote.text.includes("bun run check"), `${where}: the code must show.`);
  for (const mark of ["##", "`", "**"]) {
    assert.ok(!quote.text.includes(mark), `${where}: the Markdown mark ${mark} must not show.`);
  }
  assert.ok(quote.text.includes("<b>the notes</b>"), `${where}: raw HTML must show as text.`);
}

async function bubbleContrast(bubbles: Locator): Promise<number> {
  await bubbles.first().waitFor({ timeout: 60_000 });
  const samples = await bubbles.evaluateAll(async (elements) => {
    await document.fonts.ready;
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    await Promise.all(
      elements.flatMap((bubble) =>
        bubble
          .getAnimations({ subtree: true })
          .filter((animation) => animation.playState === "running" && animation instanceof CSSTransition)
          .map((animation) => animation.finished.catch(() => undefined)),
      ),
    );
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error("Cannot measure the chat colors.");
    const paint = (color: string) => {
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 1, 1);
    };
    const pixel = () => Array.from(ctx.getImageData(0, 0, 1, 1).data).slice(0, 3);
    return elements.flatMap((bubble) => {
      const text = [bubble, ...bubble.querySelectorAll("*")].filter(
        (node) =>
          node.getClientRects().length > 0 &&
          Array.from(node.childNodes).some((child) => child.nodeType === Node.TEXT_NODE && child.textContent?.trim()),
      );
      return text.flatMap((node) => {
        const layers: string[] = [];
        for (let item: Element | null = node; item && bubble.contains(item); item = item.parentElement) {
          layers.unshift(getComputedStyle(item).backgroundColor);
        }
        return ["white", "black"].map((background) => {
          paint(background);
          for (const layer of layers) paint(layer);
          const ground = pixel();
          paint(getComputedStyle(node).color);
          return { ground, ink: pixel(), element: node.tagName };
        });
      });
    });
  });
  assert.ok(samples.length > 0, "The test needs visible chat text.");
  let lowest = Infinity;
  for (const { ground, ink, element } of samples) {
    const ratio = contrast(ground, ink);
    assert.ok(ratio >= 4.5, `${element} has ${ratio.toFixed(2)}:1 contrast with ${ink} on ${ground}.`);
    lowest = Math.min(lowest, ratio);
  }
  return lowest;
}

async function checkSolidColors(page: Page): Promise<number> {
  await openStory(page, "conversation-chatcolors--solid-replies");
  const bubbles = page.locator(".ui-bubble-content");
  await bubbles.nth(CHAT_COLOR_PRESETS.length).waitFor({ timeout: 60_000 });
  assert.equal(await bubbles.count(), CHAT_COLOR_PRESETS.length + 1);
  assert.equal(await bubbles.locator(".message-selection-quote").count(), CHAT_COLOR_PRESETS.length + 1);
  const normal = await bubbleContrast(bubbles);
  await page.evaluate(() => {
    document.documentElement.setAttribute("data-marion-window-glass", "");
    document.body.classList.add("app-window");
  });
  return Math.min(normal, await bubbleContrast(bubbles));
}

async function checkSelectionActions(page: Page, width: number): Promise<void> {
  await page.setViewportSize({ width, height: 600 });
  await openStory(page, "conversation-selectionactions--chat");
  const t = translateFor("en");
  const toolbar = page.getByRole("toolbar", { name: t("chat.selection.label") });
  const prompt = toolbar.getByRole("textbox", { name: t("chat.selection.describe") });
  const more = toolbar.getByRole("button", { name: t("chat.selection.showMore") });
  const fewer = toolbar.getByRole("button", { name: t("chat.selection.showFewer") });
  await prompt.click({ trial: true });
  await page.evaluate(() => document.fonts.ready.then(() => undefined));

  const checkBounds = async () => {
    const geometry = await toolbar.evaluate((element) => {
      const bar = element.getBoundingClientRect();
      const controls = Array.from(element.querySelectorAll("button, input"));
      const reachable = controls.every((control) => {
        const rect = control.getBoundingClientRect();
        return (
          rect.left >= bar.left &&
          rect.right <= bar.right &&
          control.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2))
        );
      });
      const offset = (value: number) => Math.abs(value * devicePixelRatio - Math.round(value * devicePixelRatio));
      return {
        reachable,
        fits: bar.left >= 11 && bar.right <= innerWidth - 11,
        aligned: offset(bar.x) < 0.05 && offset(bar.y) < 0.05,
        width: bar.width,
      };
    });
    assert.ok(geometry.fits && geometry.reachable, `All actions must fit and be reachable at ${width}px.`);
    assert.ok(geometry.aligned, "The toolbar must sit on whole device pixels.");
    return geometry.width;
  };

  const initialWidth = await checkBounds();
  assert.equal(await prompt.evaluate((field) => getComputedStyle(field, "::placeholder").textAlign), "center");
  await toolbar.screenshot({ path: resolve(OUT, `selection-${width}.png`) });
  await more.click();
  await fewer.click({ trial: true });
  await checkBounds();
  await toolbar.getByRole("button", { name: t("chat.selection.grammar") }).click({ trial: true });
  await fewer.click();
  await prompt.fill("Simplify");
  await prompt.press("Tab");
  const send = toolbar.getByRole("button", { name: t("chat.selection.send") });
  assert.ok(await send.evaluate((button) => button === document.activeElement), "Tab must reach the send action.");
  assert.ok(Math.abs((await checkBounds()) - initialWidth) < 1, "Typing must keep the toolbar width.");
  await prompt.fill("");
  await toolbar.getByRole("button", { name: t("chat.selection.quote"), exact: true }).click();
  await toolbar.waitFor({ state: "hidden" });

  await openStory(page, "conversation-selectionactions--retry");
  await prompt.fill("Simplify");
  await prompt.press("Enter");
  await toolbar.getByRole("alert").waitFor();
  await toolbar.getByRole("button", { name: t("common.retry") }).click();
  await toolbar.waitFor({ state: "hidden" });
}

mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch(
  browserExecutable ? { executablePath: resolve(browserExecutable), args: ["--no-sandbox"] } : { channel: "chrome" },
);
try {
  const page = await browser.newPage({ viewport: { width: 900, height: 600 } });

  await openStory(page, "conversation-messagebody--reply-markdown-original");
  report.sent = await readQuote(page.locator(".message-reply-context .message-reply-quote"));
  assertMarkdownQuote(report.sent, "Sent message");
  const alternate = await bubbleContrast(page.locator(".ui-bubble-content"));
  await page.locator(".message-reply-context").screenshot({ path: resolve(OUT, "sent-quote.png") });

  await openStory(page, "conversation-messagebody--reply-markdown-open-fence");
  const openFenceQuote = page.locator(".message-reply-context .message-reply-quote");
  await openFenceQuote.waitFor({ timeout: 60_000 });
  const reply = page.getByText("Approved. Renew it today", { exact: false });
  await reply.waitFor();
  const replyReachable = await reply.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const hit = element.ownerDocument.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return hit !== null && element.contains(hit);
  });
  report.openFence = {
    text: (await openFenceQuote.textContent()) ?? "",
    replyText: (await reply.textContent()) ?? "",
    replyReachable,
  };
  assert.ok(report.openFence.text.includes("bun run check"), "An open fence must still show its code.");
  assert.ok(!report.openFence.text.includes("```"), "An open fence must not show its fence mark.");
  assert.ok(replyReachable, "The reply under a quote with an open fence must be visible and reachable.");
  await page.locator('[data-slot="bubble"]').screenshot({ path: resolve(OUT, "open-fence.png") });

  await page.setViewportSize({ width: 1100, height: 820 });
  await openStory(page, "conversation-conversation--markdown-reply-quote");
  report.composer = await readQuote(page.locator(".composer-reply-preview .message-reply-quote"));
  assertMarkdownQuote(report.composer, "Composer preview");
  report.conversationSent = await readQuote(page.locator(".message-reply-context .message-reply-quote"));
  assertMarkdownQuote(report.conversationSent, "Sent message in the chat");
  assert.deepEqual(
    report.composer,
    report.conversationSent,
    "The composer preview and the sent message must render the quote the same way.",
  );
  await page.screenshot({ path: resolve(OUT, "conversation.png") });

  const sent = await bubbleContrast(
    page.locator(".ui-bubble-content").filter({ has: page.locator(".message-reply-context") }),
  );
  report.minimumContrast = { alternate, sent, presets: await checkSolidColors(page) };

  await openStory(page, "conversation-messagebody--delayed-attachment");
  const t = translateFor("en");
  const toggleFile = page.getByRole("button", { name: t("composer.add.files") });
  const file = page.getByRole("button", { name: t("chat.file.openAttached", { name: "start-types.d.ts" }) });
  await page.getByText("draft.d.ts", { exact: true }).waitFor();
  assert.equal(await file.count(), 0);
  await toggleFile.click();
  await file.click({ trial: true });
  await toggleFile.click();
  await page.getByText("draft.d.ts", { exact: true }).waitFor();
  assert.equal(await file.count(), 0);

  await openStory(page, "conversation-messagebody--file-directory");
  const workspaceFile = page.getByRole("button", { name: t("chat.file.openWorkspace", { name: "notes.md" }) });
  const sharedFile = page.getByRole("button", { name: t("chat.file.openShared", { name: "notes.md" }) });
  const opened = page.getByRole("status");
  await workspaceFile.click({ timeout: 5000 });
  assert.equal(await opened.innerText(), "notes.md");
  await toggleFile.click();
  await sharedFile.click({ timeout: 5000 });
  assert.equal(await opened.innerText(), "/data/Marion/Shared/demo/notes.md");
  await toggleFile.click();
  await workspaceFile.click({ timeout: 5000 });
  assert.equal(await opened.innerText(), "notes.md");

  await openStory(page, "conversation-composereditor--quote-across-threads");
  const editor = page.getByRole("textbox");
  const quote = page.getByRole("button", { name: t("chat.selection.quote") });
  await quote.click();
  assert.ok(await editor.isDisabled());
  await page.getByRole("button", { name: t("conversation.threads.new") }).click();
  await editor.press("End");
  assert.equal((await editor.innerText()).trim(), "", "An earlier quote must not enter a new thread.");
  await quote.click();
  await editor.getByText("New proposal", { exact: true }).waitFor();
  assert.equal((await editor.innerText()).trim(), "New proposal");
  assert.ok(await editor.evaluate((element) => element === document.activeElement));

  report.selectionWidths = [];
  for (const width of [320, 504, 900]) {
    await checkSelectionActions(page, width);
    report.selectionWidths.push(width);
  }

  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? error.message : String(error);
  throw error;
} finally {
  writeFileSync(resolve(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  await browser.close();
}
