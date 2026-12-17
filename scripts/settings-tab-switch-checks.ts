import type { Page } from "playwright-core";

export interface FrameBox {
  top: number;
  left: number;
  width: number;
  height: number;
}

export interface FrameHighlight extends FrameBox {
  key: string;
  strength: number;
}

export interface SettingsFrame {
  at: number;
  selected: string | null;
  highlights: FrameHighlight[];
  glider: (FrameBox & { opacity: number }) | null;
  panel: { key: string | null; text: number; height: number; opacity: number } | null;
  mountedPanels: string[];
  addedPanels: string[];
  viewTransition: boolean;
  tabNodes: number[];
}

export interface SwitchVerdict {
  from: string;
  to: string;
  frames: number;
  problems: string[];
  flashFrames: number;
  doubleFrames: number;
  noneFrames: number;
  dimFrames: number;
  emptyFrames: number;
  holdFrames: number;
  viewTransitionFrames: number;
  lateContentFrames: number;
  gliderFrames: number;
  gliderJumps: number;
  timeline: string[];
}

export function describeFrame(frame: SettingsFrame): string {
  const marks = frame.highlights.map(
    (highlight) => `${highlight.key}@${Math.round(highlight.top)}:${highlight.strength.toFixed(2)}`,
  );
  const glider = frame.glider ? ` glider@${Math.round(frame.glider.top)}:${frame.glider.opacity.toFixed(2)}` : "";
  const panel = frame.panel
    ? ` panel=${frame.panel.key}:${frame.panel.text}:${frame.panel.opacity.toFixed(2)}`
    : " panel=none";
  return `${Math.round(frame.at)} sel=${frame.selected} [${marks.join(" ")}]${glider}${panel}${frame.viewTransition ? " VT" : ""}`;
}

declare global {
  interface Window {
    __escapeTrace?: string[];
    __settingsTabIds?: { map: WeakMap<Element, number>; next: number };
    __settingsProbe?: {
      frames: SettingsFrame[];
      running: boolean;
      reference: string | null;
      added: string[];
      observer?: MutationObserver;
    };
  }
}

const NAV = '.settings-modal-nav[role="tablist"]';
const SETTLE_CAP_MS = 1_600;
const STABLE_FRAMES = 8;
const HOLD_LIMIT_FRAMES = 24;
const KEY_REPEAT_FRAMES = 3;

export async function startSettingsFrameProbe(page: Page): Promise<void> {
  await page.evaluate((nav) => {
    const host = window;
    host.__settingsTabIds ??= { map: new WeakMap<Element, number>(), next: 1 };
    const ids = host.__settingsTabIds;
    const idOf = (element: Element) => {
      const known = ids.map.get(element);
      if (known) return known;
      ids.map.set(element, ids.next);
      ids.next += 1;
      return ids.next - 1;
    };
    const channels = (color: string) => {
      const parts = color.match(/[\d.]+/gu)?.map(Number) ?? [];
      return { r: parts[0] ?? 0, g: parts[1] ?? 0, b: parts[2] ?? 0, a: parts.length > 3 ? (parts[3] ?? 0) : 1 };
    };
    const list = () => document.querySelector<HTMLElement>(nav);
    const tabsOf = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>(':scope > [role="tab"]')];
    const restingReference = () => {
      const root = list();
      if (!root) return null;
      const selected = tabsOf(root).find((tab) => tab.getAttribute("aria-selected") === "true");
      return selected ? getComputedStyle(selected).backgroundColor : null;
    };
    const strengthOf = (color: string, reference: string | null) => {
      if (!reference) return 0;
      const seen = channels(color);
      const wanted = channels(reference);
      if (seen.a === 0 || wanted.a === 0) return 0;
      const distance = Math.max(Math.abs(seen.r - wanted.r), Math.abs(seen.g - wanted.g), Math.abs(seen.b - wanted.b));
      return distance <= 6 ? Math.min(1, seen.a / wanted.a) : 0;
    };
    const opacityChain = (element: Element | null) => {
      let value = 1;
      for (let node = element; node && node !== document.body; node = node.parentElement) {
        value *= Number(getComputedStyle(node).opacity);
      }
      return value;
    };
    const viewTransitionActive = () => {
      try {
        return document.querySelector(":active-view-transition") !== null;
      } catch {
        return false;
      }
    };
    const sample = (reference: string | null): SettingsFrame => {
      const root = list();
      const tabs = root ? tabsOf(root) : [];
      const highlights = tabs.flatMap((tab) => {
        const strength = strengthOf(getComputedStyle(tab).backgroundColor, reference);
        if (strength <= 0.05) return [];
        const box = tab.getBoundingClientRect();
        return [
          {
            key: tab.dataset.key ?? "",
            strength,
            top: box.top,
            left: box.left,
            width: box.width,
            height: box.height,
          },
        ];
      });
      const gliderElement = root?.querySelector<HTMLElement>(":scope > .sidebar-selection-glider") ?? null;
      const gliderBox = gliderElement?.getBoundingClientRect();
      const panels = [...document.querySelectorAll<HTMLElement>('.settings-modal-content > [role="tabpanel"]')];
      const shownPanel = panels.find((panel) => panel.getClientRects().length > 0) ?? null;
      const panelBox = shownPanel?.getBoundingClientRect();
      return {
        at: performance.now(),
        selected: tabs.find((tab) => tab.getAttribute("aria-selected") === "true")?.dataset.key ?? null,
        highlights,
        glider:
          gliderElement && gliderBox
            ? {
                top: gliderBox.top,
                left: gliderBox.left,
                width: gliderBox.width,
                height: gliderBox.height,
                opacity: Number(getComputedStyle(gliderElement).opacity),
              }
            : null,
        panel: shownPanel
          ? {
              key: shownPanel.dataset.tab ?? null,
              text: shownPanel.innerText.trim().length,
              height: panelBox?.height ?? 0,
              opacity: opacityChain(shownPanel),
            }
          : null,
        mountedPanels: panels.map((panel) => panel.dataset.tab ?? ""),
        addedPanels: [...added],
        viewTransition: viewTransitionActive(),
        tabNodes: tabs.map(idOf),
      };
    };
    const added: string[] = [];
    const observer = new MutationObserver((records) => {
      for (const record of records)
        for (const node of record.addedNodes) {
          if (!(node instanceof HTMLElement)) continue;
          const panels = node.matches('[role="tabpanel"]')
            ? [node]
            : [...node.querySelectorAll<HTMLElement>('[role="tabpanel"]')];
          for (const panel of panels) added.push(panel.dataset.tab ?? "");
        }
    });
    host.__settingsProbe?.observer?.disconnect();
    observer.observe(document.body, { childList: true, subtree: true });
    const frames: SettingsFrame[] = [];
    const probe = { frames, running: true, reference: restingReference(), added, observer };
    host.__settingsProbe = probe;
    const tick = () => {
      if (!probe.running) return;
      probe.frames.push(sample(probe.reference));
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, NAV);
}

export async function stopSettingsFrameProbe(page: Page, wantedTab?: string): Promise<SettingsFrame[]> {
  return page.evaluate(
    async ({ cap, stable, wanted }) => {
      const probe = window.__settingsProbe;
      if (!probe) return [];
      const started = performance.now();
      const quiet = (frame: SettingsFrame | undefined) =>
        !!frame && !frame.glider && !frame.viewTransition && (wanted === null || frame.panel?.key === wanted);
      await new Promise<void>((resolve) => {
        const wait = () => {
          const recent = probe.frames.slice(-stable);
          const animating = document.getAnimations().some((animation) => {
            const target = animation.effect instanceof KeyframeEffect ? animation.effect.target : null;
            return (
              animation.playState === "running" &&
              target instanceof Element &&
              target.closest(".settings-modal-nav, .settings-modal-content") !== null
            );
          });
          const settled = recent.length === stable && recent.every(quiet) && !animating;
          if (settled || performance.now() - started > cap) resolve();
          else requestAnimationFrame(wait);
        };
        requestAnimationFrame(wait);
      });
      probe.running = false;
      probe.observer?.disconnect();
      probe.frames.at(-1)?.addedPanels.splice(0, Infinity, ...probe.added);
      return probe.frames;
    },
    { cap: SETTLE_CAP_MS, stable: STABLE_FRAMES, wanted: wantedTab ?? null },
  );
}

function overlap(a: FrameBox, b: FrameBox): number {
  const width = Math.max(0, Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left));
  const height = Math.max(0, Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top));
  const shared = width * height;
  const union = a.width * a.height + b.width * b.height - shared;
  return union > 0 ? shared / union : 0;
}

interface VisibleHighlight {
  top: number;
  cover: number;
}

export function visibleHighlights(frame: SettingsFrame): VisibleHighlight[] {
  const regions: (FrameBox & { cover: number })[] = frame.highlights.map((highlight) => ({ ...highlight, cover: 0 }));
  for (const region of regions) {
    const source = frame.highlights.find((highlight) => highlight.top === region.top);
    region.cover = source?.strength ?? 0;
  }
  if (frame.glider) {
    const glider = frame.glider;
    const under = regions.find((region) => overlap(region, glider) > 0.6);
    if (under) under.cover = 1 - (1 - under.cover) * (1 - glider.opacity);
    else regions.push({ ...glider, cover: glider.opacity });
  }
  return regions.filter((region) => region.cover > 0.35).map((region) => ({ top: region.top, cover: region.cover }));
}

export function checkTabSwitch(
  frames: readonly SettingsFrame[],
  options: { from: string; to: string; reducedMotion: boolean },
): SwitchVerdict {
  const problems: string[] = [];
  const start = frames.findIndex((frame) => frame.selected === options.to);
  const switched = start < 0 ? [] : frames.slice(start);
  const before = start < 0 ? frames : frames.slice(0, start);
  const lastBefore = before.at(-1);
  const fromBox = lastBefore?.highlights.find((highlight) => highlight.key === options.from) ?? null;
  const verdict: SwitchVerdict = {
    from: options.from,
    to: options.to,
    frames: frames.length,
    problems,
    flashFrames: 0,
    doubleFrames: 0,
    noneFrames: 0,
    dimFrames: 0,
    emptyFrames: 0,
    holdFrames: 0,
    viewTransitionFrames: 0,
    lateContentFrames: 0,
    gliderFrames: 0,
    gliderJumps: 0,
    timeline: frames.map(describeFrame),
  };
  if (start < 0) {
    problems.push(`The selection never moved from ${options.from} to ${options.to}.`);
    return verdict;
  }
  const gliderLater = switched.some((frame) => frame.glider !== null);
  let gliderSeen = false;
  const pageBefore = lastBefore?.panel?.key ?? options.from;
  for (const frame of switched) {
    if (frame.glider) gliderSeen = true;
    const target = frame.highlights.find((highlight) => highlight.key === options.to);
    if (!gliderSeen && gliderLater && target && target.strength > 0.35) verdict.flashFrames += 1;
    const shown = visibleHighlights(frame);
    if (shown.length > 1) verdict.doubleFrames += 1;
    if (shown.length === 0) verdict.noneFrames += 1;
    if (shown.length === 1 && (shown[0]?.cover ?? 0) < 0.9) verdict.dimFrames += 1;
    if (!frame.panel || frame.panel.text === 0 || frame.panel.opacity < 0.5) verdict.emptyFrames += 1;
    else if (frame.panel.key === options.from || frame.panel.key === pageBefore) verdict.holdFrames += 1;
    else if (frame.panel.key !== options.to) verdict.emptyFrames += 1;
    if (frame.viewTransition) verdict.viewTransitionFrames += 1;
  }
  if (switched.at(-1)?.panel?.key !== options.to) problems.push(`The page of ${options.to} never showed.`);
  const settledText = switched.at(-1)?.panel?.text ?? 0;
  const firstText = switched.find((frame) => frame.panel?.key === options.to)?.panel?.text ?? 0;
  if (settledText > 0 && firstText < settledText * 0.5) {
    verdict.lateContentFrames = switched.findIndex((frame) => (frame.panel?.text ?? 0) >= settledText * 0.5);
  }
  const gliderTops = switched.flatMap((frame) => (frame.glider ? [frame.glider.top] : []));
  verdict.gliderFrames = gliderTops.length;
  const toBox = switched.at(-1)?.highlights.find((highlight) => highlight.key === options.to) ?? null;
  if (!options.reducedMotion && fromBox && toBox && Math.abs(fromBox.top - toBox.top) > 1) {
    if (gliderTops.length === 0) problems.push("No glider moved the highlight.");
    const distance = toBox.top - fromBox.top;
    const direction = Math.sign(distance);
    const firstTop = gliderTops[0];
    if (firstTop !== undefined && Math.abs(firstTop - fromBox.top) > Math.abs(distance) * 0.35) {
      verdict.gliderJumps += 1;
      problems.push(
        `The glider started ${Math.round(firstTop - fromBox.top)}px away from the old tab instead of at it.`,
      );
    }
    for (let index = 1; index < gliderTops.length; index += 1) {
      const step = (gliderTops[index] ?? 0) - (gliderTops[index - 1] ?? 0);
      const overshootRoom = Math.abs(distance) * 0.05 + 1;
      const pastTarget = direction * ((gliderTops[index] ?? 0) - toBox.top);
      if (direction * step < -overshootRoom && pastTarget < 0) verdict.gliderJumps += 1;
    }
    if (verdict.gliderJumps > 0 && !problems.some((problem) => problem.startsWith("The glider started"))) {
      problems.push(`The glider jumped back ${verdict.gliderJumps} times.`);
    }
  }
  if (options.reducedMotion && gliderTops.length > 0) problems.push("A glider moved while Reduce Motion is on.");
  if (verdict.flashFrames > 0)
    problems.push(`The new tab showed its highlight for ${verdict.flashFrames} frames before the glider.`);
  if (verdict.doubleFrames > 0) problems.push(`${verdict.doubleFrames} frames showed two highlights.`);
  if (verdict.noneFrames > 0) problems.push(`${verdict.noneFrames} frames showed no highlight.`);
  if (verdict.dimFrames > 0) problems.push(`${verdict.dimFrames} frames showed a dimmed highlight.`);
  if (verdict.emptyFrames > 0) problems.push(`${verdict.emptyFrames} frames showed an empty or faded page.`);
  if (verdict.holdFrames > HOLD_LIMIT_FRAMES)
    problems.push(`The old page stayed ${verdict.holdFrames} frames before the new page showed.`);
  if (verdict.viewTransitionFrames > 0)
    problems.push(`${verdict.viewTransitionFrames} frames crossfaded the old page over the new one.`);
  if (verdict.lateContentFrames > 0)
    problems.push(`The page content came in ${verdict.lateContentFrames} frames after the switch.`);
  return verdict;
}

export interface RepressVerdict {
  problems: string[];
  viewTransitionFrames: number;
  gliderFrames: number;
  panelReplaced: boolean;
}

export function checkActiveTabRepress(frames: readonly SettingsFrame[], tab: string): RepressVerdict {
  const viewTransitionFrames = frames.filter((frame) => frame.viewTransition).length;
  const gliderFrames = frames.filter((frame) => frame.glider !== null).length;
  const keys = new Set(frames.map((frame) => frame.selected));
  const problems: string[] = [];
  if (viewTransitionFrames > 0)
    problems.push(`A press on the active tab ran a view transition (${viewTransitionFrames} frames).`);
  if (gliderFrames > 0) problems.push("A press on the active tab moved the glider.");
  if (keys.size !== 1 || !keys.has(tab)) problems.push("A press on the active tab changed the selection.");
  return { problems, viewTransitionFrames, gliderFrames, panelReplaced: false };
}

export function mountedOnTheWay(frames: readonly SettingsFrame[], start: string, end: string): string[] {
  const seen = new Set(frames.at(-1)?.addedPanels ?? []);
  seen.delete(start);
  seen.delete(end);
  return [...seen];
}

export function sameTabNodes(before: readonly SettingsFrame[], after: readonly SettingsFrame[]): boolean {
  const left = before.at(-1)?.tabNodes ?? [];
  const right = after.at(-1)?.tabNodes ?? [];
  return left.length > 0 && left.length === right.length && left.every((id, index) => right[index] === id);
}

export async function settingsTabKeys(page: Page): Promise<{ keys: string[]; selected: string | null }> {
  return page.evaluate((nav) => {
    const root = document.querySelector<HTMLElement>(nav);
    const tabs = root ? [...root.querySelectorAll<HTMLElement>(':scope > [role="tab"]')] : [];
    return {
      keys: tabs.map((tab) => tab.dataset.key ?? ""),
      selected: tabs.find((tab) => tab.getAttribute("aria-selected") === "true")?.dataset.key ?? null,
    };
  }, NAV);
}

function settingsTab(page: Page, key: string) {
  return page.locator(`${NAV} > [role="tab"][data-key="${key}"]`);
}

export async function pressSettingsTab(
  page: Page,
  from: string,
  to: string,
  reducedMotion: boolean,
): Promise<SwitchVerdict> {
  const tab = settingsTab(page, to);
  await tab.scrollIntoViewIfNeeded();
  await tab.hover();
  await startSettingsFrameProbe(page);
  await page.waitForFunction(() => (window.__settingsProbe?.frames.length ?? 0) >= 3);
  await page.mouse.down();
  await page.mouse.up();
  const frames = await stopSettingsFrameProbe(page, to);
  return checkTabSwitch(frames, { from, to, reducedMotion });
}

export async function pressActiveSettingsTab(page: Page, tab: string): Promise<RepressVerdict> {
  await settingsTab(page, tab).hover();
  await startSettingsFrameProbe(page);
  await page.mouse.down();
  await page.mouse.up();
  await page.waitForFunction(() => (window.__settingsProbe?.frames.length ?? 0) >= 24);
  return checkActiveTabRepress(await stopSettingsFrameProbe(page), tab);
}

async function waitFrames(page: Page, count: number): Promise<void> {
  await page.evaluate(
    (frames) =>
      new Promise<void>((done) => {
        let left = frames;
        const tick = () => {
          left -= 1;
          if (left <= 0) done();
          else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
    count,
  );
}

export async function arrowThroughSettingsTabs(
  page: Page,
  from: string,
  steps: number,
): Promise<{ landedOn: string | null; mountedOnTheWay: string[]; activated: string | null }> {
  await settingsTab(page, from).focus();
  await startSettingsFrameProbe(page);
  for (let step = 0; step < steps; step += 1) {
    await page.keyboard.press("ArrowDown");
    await waitFrames(page, KEY_REPEAT_FRAMES);
  }
  const focused = await page.evaluate(
    () => (document.activeElement instanceof HTMLElement ? document.activeElement.dataset.key : undefined) ?? null,
  );
  await page.keyboard.press("Enter");
  const frames = await stopSettingsFrameProbe(page);
  const activated = frames.at(-1)?.selected ?? null;
  return { landedOn: focused, mountedOnTheWay: mountedOnTheWay(frames, from, focused ?? ""), activated };
}

export async function navSurvivesUpdate(
  page: Page,
  update: () => Promise<void>,
): Promise<{
  sameNodes: boolean;
  focusKept: boolean;
}> {
  const selected = (await settingsTabKeys(page)).selected;
  if (selected) await settingsTab(page, selected).focus();
  await startSettingsFrameProbe(page);
  const before = await stopSettingsFrameProbe(page);
  await update();
  await startSettingsFrameProbe(page);
  await page.waitForFunction(() => (window.__settingsProbe?.frames.length ?? 0) >= 12);
  const after = await stopSettingsFrameProbe(page);
  const focusKept = await page.evaluate(
    (key) => (document.activeElement instanceof HTMLElement ? document.activeElement.dataset.key : undefined) === key,
    selected,
  );
  return { sameNodes: sameTabNodes(before, after), focusKept };
}

export interface SimpleDialogVerdict {
  problems: string[];
  role: string | null;
  modal: string | null;
  name: string | null;
  sidebarInert: boolean;
  focusTrapped: boolean;
  escapeClosed: boolean;
  focusReturned: boolean;
  menuEscapeKeptSettings: boolean;
  menuAboveDialog: boolean;
  menuUnclipped: boolean;
}

export async function simpleSettingsDialog(page: Page): Promise<{
  role: string | null;
  modal: string | null;
  name: string | null;
  sidebarInert: boolean;
}> {
  return page.evaluate(() => {
    const dialog = document.querySelector<HTMLElement>(".simple-settings-modal");
    const labelled = dialog?.getAttribute("aria-labelledby");
    const name = labelled
      ? (document.getElementById(labelled)?.textContent?.trim() ?? null)
      : (dialog?.getAttribute("aria-label") ?? null);
    const sidebar = document.querySelector<HTMLElement>(".simple-sidebar");
    return {
      role: dialog?.getAttribute("role") ?? null,
      modal: dialog?.getAttribute("aria-modal") ?? null,
      name,
      sidebarInert: sidebar?.closest("[inert]") !== null && sidebar !== null,
    };
  });
}

export async function focusStaysInSimpleSettings(page: Page, presses: number): Promise<boolean> {
  for (let press = 0; press < presses; press += 1) {
    await page.keyboard.press(press % 3 === 2 ? "Shift+Tab" : "Tab");
    const inside = await page.evaluate(
      () => document.querySelector(".simple-settings-modal")?.contains(document.activeElement) ?? false,
    );
    if (!inside) return false;
  }
  return true;
}

export async function openMenuGeometry(page: Page): Promise<{ aboveDialog: boolean; unclipped: boolean }> {
  return page.evaluate(() => {
    const menu = document.querySelector<HTMLElement>('[role="listbox"]');
    const dialog = document.querySelector<HTMLElement>(".simple-settings-modal");
    if (!menu || !dialog) return { aboveDialog: false, unclipped: false };
    const box = menu.getBoundingClientRect();
    const points = [
      [box.left + 4, box.top + 4],
      [box.right - 4, box.top + 4],
      [box.left + 4, box.bottom - 4],
      [box.right - 4, box.bottom - 4],
      [box.left + box.width / 2, box.top + box.height / 2],
    ] as const;
    const aboveDialog = points.every(([x, y]) => {
      const hit = document.elementFromPoint(x, y);
      return hit !== null && menu.contains(hit);
    });
    let unclipped = box.height > 0 && box.width > 0;
    for (let node = menu.parentElement; node && node !== document.body; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.overflow === "visible" && style.overflowX === "visible" && style.overflowY === "visible") continue;
      const clip = node.getBoundingClientRect();
      if (
        box.top < clip.top - 1 ||
        box.bottom > clip.bottom + 1 ||
        box.left < clip.left - 1 ||
        box.right > clip.right + 1
      )
        unclipped = false;
    }
    return { aboveDialog, unclipped };
  });
}
