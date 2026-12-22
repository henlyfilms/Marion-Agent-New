import type { Locator, Page } from "playwright-core";

interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface MotionFrame {
  at: number;
  title: string;
  transcript: number | null;
  covered: boolean;
  boxes: Record<string, Box>;
  scrollTop: number;
  scrollHeight: number;
}

interface MotionProbe {
  frames: MotionFrame[];
  stop: () => void;
  stable: () => number;
}

declare global {
  interface Window {
    __shellMotion?: MotionProbe;
    __shellLeftovers?: { running: boolean; seen: Set<string> };
    __shellMotionIds?: { ids: WeakMap<Element, number>; next: number };
  }
}

const PARTS: Record<string, string> = {
  transcript: ".conversation-panel > .conversation-scroll",
  composer: ".composer-wrap .composer",
  sidebar: ".simple-sidebar, .sidebar",
  panel: ".conversation-panel > :is(.browser-panel, .settings-panel)",
  panelHeader: ".conversation-panel > .side-panel-header",
  pill: ".simple-chat-pill",
};

const STABLE_FRAMES = 90;
const RECORD_CAP_MS = 4_000;
const NOISE_PX = 0.5;
const REST_PX = 1;
const LONGEST_MOVE_MS = 2_500;
const JUMP_PX = 60;
const FEWEST_MOVES = 3;

export async function startMotionProbe(page: Page, cap = RECORD_CAP_MS): Promise<void> {
  await page.evaluate(
    ({ parts, limit, noise }) => {
      window.__shellMotion?.stop();
      window.__shellMotionIds ??= { ids: new WeakMap<Element, number>(), next: 1 };
      const identity = window.__shellMotionIds;
      const idOf = (element: Element) => {
        const known = identity.ids.get(element);
        if (known !== undefined) return known;
        const next = identity.next++;
        identity.ids.set(element, next);
        return next;
      };
      const frames: MotionFrame[] = [];
      const startedAt = performance.now();
      const shown = (selector: string) =>
        [...document.querySelectorAll<HTMLElement>(selector)].find((element) => element.offsetParent !== null);
      const swapIsPending = () =>
        document.querySelector(":active-view-transition") !== null &&
        !document
          .getAnimations()
          .some(
            (animation) =>
              animation.effect instanceof KeyframeEffect &&
              animation.effect.pseudoElement?.startsWith("::view-transition") === true,
          );
      let running = true;
      let still = 0;
      let last = "";
      const sample = () => {
        if (!running) return;
        const at = performance.now() - startedAt;
        const seen = new Map<Element, string>();
        for (const [name, selector] of Object.entries(parts)) {
          const element = shown(selector);
          if (element) seen.set(element, name);
        }
        const transcript = shown(parts.transcript ?? "");
        for (const row of transcript?.querySelectorAll<HTMLElement>("[data-index]") ?? []) {
          seen.set(row, `row:${row.dataset.index}`);
          const bubble = row.querySelector(".ui-bubble");
          if (bubble) seen.set(bubble, `bubble:${row.dataset.index}`);
        }
        const title = document.querySelector(".simple-chat-pill-name, .conversation-header h1, .conversation-header");
        const frame: MotionFrame = {
          at,
          title: title?.textContent?.trim() ?? "",
          transcript: transcript ? idOf(transcript) : null,
          covered: swapIsPending(),
          boxes: {},
          scrollTop: 0,
          scrollHeight: 0,
        };
        frames.push(frame);
        const observer = new IntersectionObserver((entries) => {
          observer.disconnect();
          for (const entry of entries) {
            const name = seen.get(entry.target);
            if (!name) continue;
            const { left, top, width, height, bottom } = entry.boundingClientRect;
            if (width === 0 || (name.includes(":") && (bottom < 0 || top > innerHeight))) continue;
            frame.boxes[name] = { left, top, width, height };
          }
          frame.scrollTop = transcript?.scrollTop ?? 0;
          frame.scrollHeight = transcript?.scrollHeight ?? 0;
          const key = Object.entries(frame.boxes)
            .map(([name, box]) =>
              [name, box.left, box.top, box.width, box.height]
                .map((value) => (typeof value === "number" ? Math.round(value / noise) : value))
                .join(","),
            )
            .join(";");
          still = key === last ? still + 1 : 0;
          last = key;
        });
        for (const element of seen.keys()) observer.observe(element);
        if (at < limit) requestAnimationFrame(sample);
        else running = false;
      };
      window.__shellMotion = {
        frames,
        stop: () => {
          running = false;
        },
        stable: () => (running ? still : Number.POSITIVE_INFINITY),
      };
      requestAnimationFrame(sample);
    },
    { parts: PARTS, limit: cap, noise: NOISE_PX },
  );
}

export async function finishMotionProbe(page: Page, stableFrames = STABLE_FRAMES): Promise<MotionFrame[]> {
  await page.waitForFunction((count) => (window.__shellMotion?.stable() ?? count) >= count, stableFrames, {
    timeout: RECORD_CAP_MS * 3,
    polling: "raf",
  });
  return page.evaluate(() => {
    const probe = window.__shellMotion;
    probe?.stop();
    return (probe?.frames ?? []).filter((frame) => !frame.covered && Object.keys(frame.boxes).length > 0);
  });
}

export async function pressLikeAPerson(page: Page, target: Locator): Promise<void> {
  await target.scrollIntoViewIfNeeded();
  const box = await target.boundingBox();
  if (!box) throw new Error("The control to press is not on screen.");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.up();
}

interface Track {
  part: string;
  side: keyof Box;
  from: number;
  to: number;
  travel: number;
  reversals: number;
  overshoot: number;
  biggestStep: number;
  moves: number;
  jumps: number;
  lastMoveAt: number;
}

function track(frames: readonly MotionFrame[], part: string, side: keyof Box): Track | null {
  const points = frames.flatMap((frame) => {
    const box = frame.boxes[part];
    return box ? [{ at: frame.at, value: box[side] }] : [];
  });
  const first = points[0];
  const end = points.at(-1);
  if (!first || !end) return null;
  let anchor = first.value;
  let direction = 0;
  let reversals = 0;
  let travel = 0;
  let biggestStep = 0;
  let moves = 0;
  let jumps = 0;
  let lastMoveAt = 0;
  let previous = first.value;
  for (const point of points) {
    const step = Math.abs(point.value - previous);
    previous = point.value;
    if (step > biggestStep) biggestStep = step;
    if (step >= 0.1) {
      lastMoveAt = point.at;
      moves += 1;
    }
    if (step >= REST_PX) jumps += 1;
    const moved = point.value - anchor;
    if (Math.abs(moved) < NOISE_PX) continue;
    const next = Math.sign(moved);
    if (direction !== 0 && next !== direction) reversals++;
    direction = next;
    travel += Math.abs(moved);
    anchor = point.value;
  }
  const low = Math.min(first.value, end.value);
  const high = Math.max(first.value, end.value);
  const overshoot = Math.max(0, ...points.map((point) => Math.max(low - point.value, point.value - high)));
  const round = (value: number) => Math.round(value * 10) / 10;
  return {
    part,
    side,
    from: round(first.value),
    to: round(end.value),
    travel: round(travel),
    reversals,
    overshoot: round(overshoot),
    biggestStep: round(biggestStep),
    moves,
    jumps,
    lastMoveAt: Math.round(lastMoveAt),
  };
}

function sidesOf(part: string): readonly (keyof Box)[] {
  if (part.startsWith("row:")) return ["top"];
  if (part.startsWith("bubble:")) return ["left"];
  return ["left", "top", "width", "height"];
}

export interface MotionVerdict {
  name: string;
  frames: number;
  slowFrames: number;
  longestFrame: number;
  settledAt: number;
  tracks: Track[];
  problems: string[];
}

export function judgeMotion(
  name: string,
  frames: readonly MotionFrame[],
  options: { still?: boolean; swap?: boolean } = {},
): MotionVerdict {
  const names = new Set(frames.flatMap((frame) => Object.keys(frame.boxes)));
  const tracks = [...names].flatMap((part) =>
    sidesOf(part).flatMap((side) => {
      const found = track(frames, part, side);
      return found && found.travel > 0 ? [found] : [];
    }),
  );
  const problems: string[] = [];
  for (const found of tracks) {
    const label = `${found.part} ${found.side}`;
    const restsElsewhere = found.moves === 1 && found.travel < REST_PX;
    if (options.still && found.travel >= NOISE_PX && !restsElsewhere)
      problems.push(`${label} moved ${found.travel}px in a view that must stand still.`);
    if (found.lastMoveAt > LONGEST_MOVE_MS) problems.push(`${label} still moved after ${found.lastMoveAt} ms.`);
    if (options.swap) {
      if (found.jumps > 1) problems.push(`${label} moved ${found.jumps} times in a view that must change at once.`);
      continue;
    }
    if (found.reversals > 0) problems.push(`${label} changed direction ${found.reversals} times.`);
    if (!options.still && !found.part.includes(":") && found.travel > JUMP_PX && found.moves < FEWEST_MOVES)
      problems.push(`${label} moved ${found.travel}px in ${found.moves} frames.`);
    if (!options.still && found.overshoot > 1) problems.push(`${label} went ${found.overshoot}px past its end.`);
  }
  const gaps = frames.slice(1).map((frame, index) => frame.at - (frames[index]?.at ?? frame.at));
  return {
    name,
    frames: frames.length,
    slowFrames: gaps.filter((gap) => gap > 20).length,
    longestFrame: Math.round(Math.max(0, ...gaps)),
    settledAt: Math.max(0, ...tracks.map((found) => found.lastMoveAt)),
    tracks,
    problems,
  };
}

export interface CoverVerdict {
  clickable: string[];
  focusable: string[];
  shown: string[];
}

export async function whatShowsBesideTheMaximizedPanel(page: Page): Promise<CoverVerdict> {
  return page.evaluate(() => {
    const allowed =
      ".conversation-panel > :is(.browser-panel, .settings-panel, .side-panel-header, .side-panel-toggle-slot, .side-splits, .side-panel-drop)";
    const chat = [...document.querySelectorAll<HTMLElement>(".conversation-panel.side-panel-maximized")].find(
      (element) => element.offsetParent !== null,
    );
    if (!chat) return { clickable: ["The side panel is not maximized."], focusable: [], shown: [] };
    const describe = (element: Element) =>
      `${element.tagName.toLowerCase()}.${[...element.classList].slice(0, 2).join(".")}`;
    const isChat = (element: Element) => element !== chat && chat.contains(element) && !element.closest(allowed);
    const box = chat.getBoundingClientRect();
    const clickable = new Set<string>();
    for (let x = box.left + 3; x < box.right; x += 12)
      for (let y = box.top + 3; y < box.bottom; y += 6) {
        const hit = document.elementFromPoint(x, y);
        if (hit && isChat(hit)) clickable.add(describe(hit));
      }
    const visible = (element: Element) =>
      element.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true });
    const inside = [...chat.querySelectorAll<HTMLElement>("*")].filter(
      (element) => isChat(element) && visible(element),
    );
    return {
      clickable: [...clickable],
      focusable: inside
        .filter((element) => element.tabIndex >= 0 && !element.closest("[inert]") && element.matches(":not(:disabled)"))
        .map(describe),
      shown: inside
        .filter((element) => {
          const { width, height } = element.getBoundingClientRect();
          return width > 1 && height > 1;
        })
        .map(describe),
    };
  });
}

export async function tabStaysOutOfTheChat(page: Page, presses: number): Promise<string[]> {
  const reached = new Set<string>();
  for (let index = 0; index < presses; index += 1) {
    await page.keyboard.press("Tab");
    const inChat = await page.evaluate(() => {
      const active = document.activeElement;
      const covered = active?.closest(
        ".side-panel-maximized > :not(.browser-panel, .settings-panel, .side-panel-header, .side-panel-toggle-slot, .side-splits)",
      );
      return covered && active ? `${active.tagName.toLowerCase()}.${active.classList[0] ?? ""}` : null;
    });
    if (inChat) reached.add(inChat);
  }
  return [...reached];
}

export async function startLeftoverWatch(page: Page): Promise<void> {
  await page.evaluate(() => {
    const seen = new Set<string>();
    const watch = { running: true, seen };
    window.__shellLeftovers = watch;
    const opacityOf = (element: Element) => {
      let opacity = 1;
      for (let node: Element | null = element; node; node = node.parentElement)
        opacity *= Number(getComputedStyle(node).opacity);
      return opacity;
    };
    const isSeeThrough = (element: Element) => {
      const color = getComputedStyle(element).backgroundColor;
      const alpha = /(?:,|\/)\s*([\d.]+)\)$/.exec(color.startsWith("rgb(") ? "" : color)?.[1];
      return alpha !== undefined && Number(alpha) < 1;
    };
    const sample = () => {
      if (!watch.running) return;
      const chat = [...document.querySelectorAll<HTMLElement>(".conversation-panel.side-panel-docked")].find(
        (element) => element.offsetParent !== null,
      );
      const header = chat?.querySelector(":scope > .side-panel-header");
      if (chat && header && isSeeThrough(header)) {
        const cover = header.getBoundingClientRect();
        const parts = chat.querySelectorAll(":scope > :is(.simple-chat-header, .conversation-header) :is(button, h1)");
        for (const part of parts) {
          const box = part.getBoundingClientRect();
          const under = Math.min(box.right, cover.right) - Math.max(box.left, cover.left) > 2;
          if (under && part.checkVisibility({ visibilityProperty: true }) && opacityOf(part) > 0.02)
            seen.add(`${part.tagName.toLowerCase()}.${part.classList[part.classList.length - 1] ?? ""}`);
        }
      }
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
}

export async function finishLeftoverWatch(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const watch = window.__shellLeftovers;
    if (!watch) return [];
    watch.running = false;
    return [...watch.seen];
  });
}
