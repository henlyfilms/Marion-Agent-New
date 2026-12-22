import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { en } from "@marion/i18n";
import { createMarionLogger } from "@marion/logging";
import type { Locator } from "playwright-core";
import { assertMutationAllowed, connectToDevApp } from "./dev-automation/cdp-client";
import { readDevInstanceRecords } from "./dev-automation/instance-registry";
import {
  type CoverVerdict,
  finishLeftoverWatch,
  finishMotionProbe,
  judgeMotion,
  type MotionVerdict,
  pressLikeAPerson,
  startLeftoverWatch,
  startMotionProbe,
  tabStaysOutOfTheChat,
  whatShowsBesideTheMaximizedPanel,
} from "./shell-motion-checks";
import { openWheelSource, rollNotches, type ScrollVerdict, scrollAreas, swipeTrackpad } from "./shell-scroll-checks";

type Mode = "advanced" | "simple";
type Theme = "dark" | "light";

interface TabReport extends CoverVerdict {
  tab: string;
  reachedByTab: string[];
}

interface ViewReport {
  mode: Mode;
  theme: Theme;
  motions: MotionVerdict[];
  tabs: TabReport[];
  scrolls: ScrollVerdict[];
  problems: string[];
}

const SEED = "agents:6,messages:120,channels:2";
const BOTS = ["Scale 5", "Scale 6"] as const;
const CHANNEL = "Scale channel 1";
const TAB_PRESSES = 40;
const NARROW = { width: 760, height: 860 };
const NARROW_PANEL = { simple: NARROW, advanced: { width: 960, height: 860 } } as const;
const WIDE = { width: 1440, height: 900 };
const PAGES: Record<Mode, readonly string[]> = {
  simple: [en["app.rail.tasks"], en["app.rail.settings"]],
  advanced: [
    en["app.rail.usage"],
    en["app.rail.stats"],
    en["app.rail.marketplace"],
    en["app.rail.tasks"],
    en["app.rail.settings"],
  ],
};
const PARTS = ["chat", "bot", "channel", "narrow", "calm", "scroll"] as const;
const option = (name: string) =>
  process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(`--${name}=`.length) || undefined;
const LABEL = option("label") ?? "run";
const VIEW = option("view");
const CHOSEN = option("part")?.split(",") ?? PARTS;
const runs = (part: (typeof PARTS)[number]) => CHOSEN.includes(part);
const OUT = resolve(import.meta.dirname, "../.marion-build/shell-motion");

const instances = readDevInstanceRecords().filter(
  (record) => record.service === "app" && resolve(record.projectRoot) === resolve(process.cwd()),
);
assert.equal(instances.length, 1, "Start one dev app for this worktree first with `bun run dev`.");
const instance = instances[0];
assert.ok(instance);
assertMutationAllowed({
  command: "shell-motion-e2e",
  allowMutations: process.argv.includes("--allow-mutations"),
  instanceNamed: true,
  target: instance.instanceId,
});
const logger = createMarionLogger("shell-motion-e2e");
const session = await connectToDevApp(instance.remoteDebuggingPort, logger, {
  expectedRendererPort: instance.rendererPort,
  ownerPid: instance.pid,
});
const page = session.page;
page.setDefaultTimeout(15_000);
const input = await page.context().newCDPSession(page);

async function setSize(size: { width: number; height: number }): Promise<void> {
  await input.send("Emulation.setDeviceMetricsOverride", { ...size, deviceScaleFactor: 1, mobile: false });
  await stillness();
}

async function stillness(): Promise<void> {
  await startMotionProbe(page);
  await finishMotionProbe(page, 40);
}

function shown(target: Locator): Locator {
  return target.filter({ visible: true }).first();
}

function named(name: string, scope = "body"): Locator {
  return shown(page.locator(scope).getByRole("button", { name, exact: true }));
}

function chatRow(name: string): Locator {
  return shown(page.locator(".simple-sidebar, .sidebar").getByRole("button", { name: new RegExp(`^${name}\\b`) }));
}

async function currentMode(): Promise<Mode> {
  return (await page.evaluate(() => document.querySelector(".app-window-simple") !== null)) ? "simple" : "advanced";
}

async function closeWhatsNew(): Promise<void> {
  await page.locator(".app-loading").waitFor({ state: "hidden" });
  const whatsNew = page.getByRole("dialog", { name: en["update.whatsNew.title"] });
  if (!(await whatsNew.isVisible())) return;
  await whatsNew.getByRole("button", { name: en["update.whatsNew.done"] }).click();
  await whatsNew.waitFor({ state: "detached" });
}

async function switchMode(mode: Mode): Promise<void> {
  if ((await currentMode()) === mode) return;
  await pressLikeAPerson(page, named(en[mode === "simple" ? "app.rail.switchToSimple" : "app.rail.switchToAdvanced"]));
  await page.waitForFunction(
    (simple) => (document.querySelector(".app-window-simple") !== null) === simple,
    mode === "simple",
  );
  await stillness();
}

async function currentTheme(): Promise<Theme> {
  return (await named(en["app.theme.switchToLight"]).count()) > 0 ? "dark" : "light";
}

async function switchTheme(theme: Theme): Promise<void> {
  if ((await currentTheme()) === theme) return;
  const [now, next] = theme === "dark" ? (["Dark", "Light"] as const) : (["Light", "Dark"] as const);
  await pressLikeAPerson(page, named(en[`app.theme.switchTo${now}`]));
  await named(en[`app.theme.switchTo${next}`]).waitFor();
  await stillness();
}

async function measure(
  name: string,
  target: Locator,
  options: { still?: boolean; swap?: boolean } = {},
): Promise<MotionVerdict> {
  await startMotionProbe(page);
  await startLeftoverWatch(page);
  await pressLikeAPerson(page, target);
  const verdict = judgeMotion(name, await finishMotionProbe(page), options);
  verdict.problems.push(...(await finishLeftoverWatch(page)).map((part) => `${part} showed through the panel header.`));
  measured.push(verdict);
  logger.info(
    `${verdict.problems.length === 0 ? "ok" : "FAULT"} ${name}: ${verdict.frames} frames, ${verdict.slowFrames} slow, longest ${verdict.longestFrame} ms, still after ${verdict.settledAt} ms`,
  );
  return verdict;
}

async function openChat(name: string): Promise<void> {
  await pressLikeAPerson(page, chatRow(name));
  await stillness();
}

const panelButton = (key: "open" | "close" | "maximize" | "restore") =>
  named(en[`conversation.sidePanel.${key}`], ".conversation-panel");

async function closePanel(): Promise<void> {
  if ((await shown(page.locator(".side-panel-docked")).count()) === 0) return;
  await pressLikeAPerson(page, panelButton("close"));
  await stillness();
}

async function openPanelSettings(): Promise<void> {
  const launcher = shown(page.locator(".side-panel-launcher"));
  if ((await launcher.count()) === 0) return;
  await pressLikeAPerson(page, shown(launcher.getByRole("button", { name: /settings/i })));
  await shown(page.locator(".conversation-panel > .settings-panel")).waitFor();
  await stillness();
}

async function keepOnlySettings(): Promise<void> {
  const tabs = page.locator(".side-panel-docked > .side-panel-header [role=tab]").filter({ visible: true });
  const others = tabs.filter({ hasNotText: en["conversation.sidePanel.pane.settings"] });
  for (let left = await others.count(); left > 0; left -= 1) {
    await others.first().press("Delete");
    await page.waitForFunction(
      (count) =>
        [...document.querySelectorAll<HTMLElement>(".side-panel-docked > .side-panel-header [role=tab]")].filter(
          (tab) => tab.offsetParent !== null,
        ).length <= count,
      left,
    );
    await stillness();
  }
}

async function checkTab(tab: string, view: string): Promise<TabReport> {
  const cover = await whatShowsBesideTheMaximizedPanel(page);
  const reachedByTab = await tabStaysOutOfTheChat(page, TAB_PRESSES);
  await page.screenshot({ path: resolve(OUT, `${LABEL}-${view}-${tab.replaceAll(/\W+/g, "-")}.png`), scale: "css" });
  return { tab, ...cover, reachedByTab };
}

async function checkEveryTab(view: string): Promise<TabReport[]> {
  const reports = [await checkTab(en["conversation.sidePanel.pane.settings"], view)];
  for (const key of ["computer", "files", "threads", "builders"] as const) {
    const name = en[`conversation.sidePanel.pane.${key}`];
    const add = named(en["conversation.sidePanel.add"], ".side-panel-header");
    if ((await add.count()) === 0) break;
    await pressLikeAPerson(page, add);
    await page.getByRole("menu").waitFor();
    const item = page.getByRole("menuitem", { name, exact: true });
    if ((await item.count()) === 0) {
      await page.getByRole("menu").press("Escape");
      await page.getByRole("menu").waitFor({ state: "detached" });
      continue;
    }
    await item.click();
    await stillness();
    reports.push(await checkTab(name, view));
  }
  return reports;
}

async function measurePanel(chat: string, view: string, everyTab: boolean) {
  await openChat(chat);
  await closePanel();
  const motions = [await measure(`${chat} panel opens`, panelButton("open"))];
  await keepOnlySettings();
  await openPanelSettings();
  motions.push(await measure(`${chat} panel maximizes`, panelButton("maximize")));
  const tabs = everyTab
    ? await checkEveryTab(`${view}-${chat.replaceAll(" ", "-")}`)
    : [await checkTab(en["conversation.sidePanel.pane.settings"], `${view}-${chat.replaceAll(" ", "-")}`)];
  motions.push(await measure(`${chat} panel restores`, panelButton("restore")));
  await keepOnlySettings();
  motions.push(await measure(`${chat} panel closes`, panelButton("close")));
  return { motions, tabs };
}

async function sidebarToggle(): Promise<Locator> {
  const collapse = named(en["app.simple.collapseSidebar"]);
  return (await collapse.count()) > 0 ? collapse : named(en["app.simple.expandSidebar"]);
}

async function measureReducedMotion(): Promise<MotionVerdict[]> {
  await openChat(BOTS[0]);
  await closePanel();
  await input.send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value: "reduce" }],
  });
  const calm = { swap: true };
  const motions = [
    await measure("calm sidebar toggles", await sidebarToggle(), calm),
    await measure("calm sidebar toggles back", await sidebarToggle(), calm),
    await measure("calm panel opens", panelButton("open"), calm),
  ];
  await openPanelSettings();
  for (const key of ["maximize", "restore", "close"] as const)
    motions.push(await measure(`calm panel ${key}`, panelButton(key), calm));
  await input.send("Emulation.setEmulatedMedia", { features: [] });
  return motions;
}

async function measureScrolling(mode: Mode): Promise<ScrollVerdict[]> {
  assert.ok(instance);
  const wheel = await openWheelSource(instance.pid, `http://localhost:${instance.rendererPort}`);
  const verdicts: ScrollVerdict[] = [];
  const measureHere = async (where: string) => {
    for (const area of await scrollAreas(page)) {
      const named = { ...area, name: `${where} ${area.name}` };
      for (const roll of [() => rollNotches(page, named, wheel), () => swipeTrackpad(page, named, input)]) {
        const verdict = await roll();
        verdicts.push(verdict);
        logger.info(
          `${verdict.problems.length === 0 ? "ok" : "FAULT"} ${verdict.area} ${verdict.input}: ${verdict.moved}px in ${verdict.frames} frames, biggest step ${verdict.biggestStep}px, ${verdict.slowFrames} slow`,
        );
      }
    }
  };
  try {
    await openChat(BOTS[0]);
    await measureHere(BOTS[0]);
    for (const name of PAGES[mode]) {
      const button = shown(page.getByRole("button", { name: new RegExp(`^${name}\\b`) }));
      if ((await button.count()) === 0) continue;
      await pressLikeAPerson(page, button);
      await stillness();
      await measureHere(name);
      const done = shown(page.locator(".simple-settings-done-btn, .settings-page-close"));
      if ((await done.count()) > 0) await pressLikeAPerson(page, done);
      await stillness();
    }
    const agents = named(en["app.rail.agents"]);
    if ((await agents.count()) > 0) await pressLikeAPerson(page, agents);
    await stillness();
  } finally {
    await wheel.close();
  }
  return verdicts;
}

async function measureView(mode: Mode, theme: Theme): Promise<ViewReport> {
  await switchMode(mode);
  await switchTheme(theme);
  const expand = named(en["app.simple.expandSidebar"]);
  if ((await expand.count()) > 0) await pressLikeAPerson(page, expand);
  await stillness();
  const view = `${mode}-${theme}`;
  logger.info(`Measuring ${view}.`);
  const motions: MotionVerdict[] = [];
  const tabs: TabReport[] = [];
  const addPanel = (panel: { motions: MotionVerdict[]; tabs: TabReport[] }) => {
    motions.push(...panel.motions);
    tabs.push(...panel.tabs);
  };
  if (runs("chat")) {
    for (const chat of [CHANNEL, BOTS[1], BOTS[0]]) {
      await openChat(chat);
      await closePanel();
    }
    for (const round of ["first", "second"] as const)
      for (const chat of [BOTS[1], CHANNEL, BOTS[0]])
        motions.push(
          await measure(
            `${round} switch to ${chat}`,
            chatRow(chat),
            chat === BOTS[1] ? { still: true } : { swap: true },
          ),
        );
    motions.push(await measure("sidebar toggles", await sidebarToggle()));
    motions.push(await measure("sidebar toggles back", await sidebarToggle()));
  }
  if (runs("bot")) addPanel(await measurePanel(BOTS[0], view, true));
  if (runs("channel")) addPanel(await measurePanel(CHANNEL, view, true));
  if (runs("narrow")) {
    await openChat(BOTS[1]);
    await closePanel();
    await setSize(NARROW);
    motions.push(await measure("narrow sidebar toggles", await sidebarToggle()));
    motions.push(await measure("narrow sidebar toggles back", await sidebarToggle()));
    await setSize(NARROW_PANEL[mode]);
    addPanel(await measurePanel(BOTS[1], `${view}-narrow`, false));
    addPanel(await measurePanel(CHANNEL, `${view}-narrow`, false));
    await setSize(WIDE);
  }
  if (runs("calm")) motions.push(...(await measureReducedMotion()));
  const scrolls = runs("scroll") ? await measureScrolling(mode) : [];
  const problems = [
    ...motions.flatMap((motion) => motion.problems.map((problem) => `${motion.name}: ${problem}`)),
    ...tabs.flatMap((tab) => [
      ...tab.shown.map((part) => `${tab.tab}: ${part} shows beside the maximized panel.`),
      ...tab.clickable.map((part) => `${tab.tab}: ${part} takes a click.`),
      ...[...tab.focusable, ...tab.reachedByTab].map((part) => `${tab.tab}: ${part} takes focus.`),
    ]),
    ...scrolls.flatMap((scroll) => scroll.problems),
  ];
  return { mode, theme, motions, tabs, scrolls, problems };
}

mkdirSync(OUT, { recursive: true });
await page.locator(".app-window").first().waitFor({ timeout: 60_000 });
await closeWhatsNew();
const startMode = await currentMode();
const reports: ViewReport[] = [];
const measured: MotionVerdict[] = [];
let failure: string | null = null;
try {
  await setSize(WIDE);
  assert.ok(
    (await chatRow(CHANNEL).count()) > 0 && (await chatRow(BOTS[1]).count()) > 0,
    `Fill this dev profile first: set MARION_DEV_INSTANCE_ID=${instance.instanceId} and run \`bun run dev:seed --scale ${SEED}\`.`,
  );
  await page.addStyleTag({ content: ".local-memory-strip { display: none !important; }" });
  for (const mode of ["simple", "advanced"] as const)
    for (const theme of ["dark", "light"] as const)
      if (VIEW === undefined || VIEW === `${mode}-${theme}`) reports.push(await measureView(mode, theme));
  assert.ok(reports.length > 0, "Use --view=simple-dark, simple-light, advanced-dark or advanced-light.");
} catch (error) {
  failure = error instanceof Error ? (error.stack ?? error.message) : String(error);
  await page.screenshot({ path: resolve(OUT, `failure-${LABEL}.png`) }).catch(() => undefined);
} finally {
  await switchTheme("dark").catch(() => undefined);
  await switchMode(startMode).catch(() => undefined);
  await input.send("Emulation.clearDeviceMetricsOverride").catch(() => undefined);
}
const problems = reports.flatMap((report) =>
  report.problems.map((problem) => `${report.mode} ${report.theme}: ${problem}`),
);
const summary = {
  label: LABEL,
  passed: failure === null && problems.length === 0,
  failure,
  problems,
  reports,
  measured,
};
const reportPath = resolve(OUT, `report-${LABEL}.json`);
writeFileSync(reportPath, `${JSON.stringify(summary, null, 2)}\n`);
await session.close();
logger.info(`Wrote ${reportPath}. ${problems.length} problems.`);
if (!summary.passed) {
  for (const problem of problems.slice(0, 60)) logger.error(problem);
  if (failure) logger.error(failure);
  process.exitCode = 1;
}
