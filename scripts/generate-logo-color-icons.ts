import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  APP_LOGO_EYES,
  APP_LOGO_LOBES,
  APP_LOGO_SIZE,
  APP_LOGO_STEM_LEAF,
  APP_LOGO_STEM_STALK,
  APP_LOGO_STEM_TRANSFORM,
  appLogoSvg,
} from "@marion/brand/app-logo-shape";
import {
  APP_LOGO_COLOR_HEX,
  APP_LOGO_COLORS,
  APP_LOGO_EYE_HEX,
  type AppLogoColor,
} from "@marion/contracts/app-logo-color";
import { createMarionLogger } from "@marion/logging";
import { chromium, type Page } from "playwright-core";

const BUILD = resolve(import.meta.dirname, "../build");
const LOGO_COLORS = join(BUILD, "logo-colors");
const ICONSET = join(BUILD, "macos", "icon-production.iconset");
const TRAY = join(BUILD, "macos", "tray");
const ICON_SIZE = 1600;
const SAFE_AREA_TILE = 1288;
const SAFE_AREA_TOP = 150;
const LIGHT_EYE = "#040007";
const logger = createMarionLogger("generate-logo-color-icons");

const VARIANT_COLORS = {
  production: { berry: APP_LOGO_COLOR_HEX.marionberry, eye: APP_LOGO_EYE_HEX.marionberry },
  dev: { berry: "#5eead4", eye: LIGHT_EYE },
  preview: { berry: "#fbbf24", eye: LIGHT_EYE },
} as const;

const ICNS_ENTRIES = [
  { type: "icp4", size: 16 },
  { type: "icp5", size: 32 },
  { type: "ic11", size: 32 },
  { type: "ic12", size: 64 },
  { type: "ic07", size: 128 },
  { type: "ic13", size: 256 },
  { type: "ic08", size: 256 },
  { type: "ic14", size: 512 },
  { type: "ic09", size: 512 },
  { type: "ic10", size: 1024 },
] as const;

const ICONSET_ENTRIES = [
  { name: "icon_16x16.png", size: 16 },
  { name: "icon_16x16@2x.png", size: 32 },
  { name: "icon_32x32.png", size: 32 },
  { name: "icon_32x32@2x.png", size: 64 },
  { name: "icon_128x128.png", size: 128 },
  { name: "icon_128x128@2x.png", size: 256 },
  { name: "icon_256x256.png", size: 256 },
  { name: "icon_256x256@2x.png", size: 512 },
  { name: "icon_512x512.png", size: 512 },
  { name: "icon_512x512@2x.png", size: 1024 },
] as const;

function fullBleedPage(svg: string, size: number): string {
  return `<!doctype html><html><body style="margin:0;background:transparent"><div style="width:${size}px;height:${size}px">${svg.replace("<svg ", `<svg style="display:block;width:${size}px;height:${size}px" `)}</div></body></html>`;
}

function safeAreaPage(svg: string, size: number): string {
  const tile = Math.round((SAFE_AREA_TILE / ICON_SIZE) * size);
  const left = Math.round((size - tile) / 2);
  const top = Math.round((SAFE_AREA_TOP / ICON_SIZE) * size);
  const shadow = Math.round(size * 0.012);
  return `<!doctype html><html><body style="margin:0;background:transparent"><div style="position:relative;width:${size}px;height:${size}px"><div style="position:absolute;left:${left}px;top:${top}px;width:${tile}px;height:${tile}px;filter:drop-shadow(0 ${shadow}px ${shadow * 2}px rgba(0,0,0,.35))">${svg.replace("<svg ", `<svg style="display:block;width:${tile}px;height:${tile}px" `)}</div></div></body></html>`;
}

function traySvg(): string {
  const lobes = APP_LOGO_LOBES.map(([cx, cy, r]) => `<circle cx="${cx}" cy="${cy}" r="${r}"/>`).join("");
  const { rx, ry, tilt } = APP_LOGO_EYES;
  const eyes = [APP_LOGO_EYES.left, APP_LOGO_EYES.right]
    .map(
      (eye) =>
        `<ellipse cx="${eye.cx}" cy="${eye.cy}" rx="${rx * 1.15}" ry="${ry * 1.15}" transform="rotate(${tilt} ${eye.cx} ${eye.cy})"/>`,
    )
    .join("");
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="10 0 220 220">`,
    "<title>Marion Agent menu bar icon</title>",
    `<defs><mask id="eyes" maskUnits="userSpaceOnUse" x="0" y="0" width="${APP_LOGO_SIZE}" height="${APP_LOGO_SIZE}"><rect width="${APP_LOGO_SIZE}" height="${APP_LOGO_SIZE}" fill="#fff"/><g fill="#000">${eyes}</g></mask></defs>`,
    `<g mask="url(#eyes)"><g transform="${APP_LOGO_STEM_TRANSFORM}"><path d="${APP_LOGO_STEM_STALK}" fill="none" stroke="#000" stroke-width="4" stroke-linecap="round"/><path d="${APP_LOGO_STEM_LEAF}" fill="#000"/></g><g fill="#000">${lobes}</g></g>`,
    "</svg>",
  ].join("");
}

async function render(page: Page, html: string, size: number): Promise<Buffer> {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(html);
  return page.screenshot({ omitBackground: true, clip: { x: 0, y: 0, width: size, height: size } });
}

function icns(entries: ReadonlyArray<{ type: string; png: Buffer }>): Buffer {
  const chunks = entries.map(({ type, png }) => {
    const header = Buffer.alloc(8);
    header.write(type, 0, "latin1");
    header.writeUInt32BE(png.length + 8, 4);
    return Buffer.concat([header, png]);
  });
  const body = Buffer.concat(chunks);
  const header = Buffer.alloc(8);
  header.write("icns", 0, "latin1");
  header.writeUInt32BE(body.length + 8, 4);
  return Buffer.concat([header, body]);
}

function colorsFor(color: AppLogoColor) {
  return { berry: APP_LOGO_COLOR_HEX[color], eye: APP_LOGO_EYE_HEX[color] };
}

const executablePath = process.env.MARION_ICON_CHROMIUM;
const browser = await chromium.launch(executablePath ? { executablePath } : {});
try {
  const page = await browser.newPage({ deviceScaleFactor: 1 });
  await mkdir(LOGO_COLORS, { recursive: true });
  await mkdir(ICONSET, { recursive: true });
  await mkdir(TRAY, { recursive: true });

  await writeFile(join(BUILD, "icon.svg"), `${appLogoSvg(VARIANT_COLORS.production)}\n`);
  logger.info("Wrote build/icon.svg");

  for (const [variant, colors] of Object.entries(VARIANT_COLORS)) {
    const svg = appLogoSvg(colors);
    await writeFile(join(BUILD, `icon-${variant}.png`), await render(page, fullBleedPage(svg, ICON_SIZE), ICON_SIZE));
    await writeFile(
      join(BUILD, `icon-${variant}-macos-safe-area.png`),
      await render(page, safeAreaPage(svg, ICON_SIZE), ICON_SIZE),
    );
    logger.info(`Wrote build/icon-${variant}.png and its macOS safe-area icon`);
  }

  for (const color of APP_LOGO_COLORS) {
    if (color === "marionberry") continue;
    const svg = appLogoSvg(colorsFor(color));
    await writeFile(
      join(LOGO_COLORS, `icon-${color}.png`),
      await render(page, fullBleedPage(svg, ICON_SIZE), ICON_SIZE),
    );
    await writeFile(
      join(LOGO_COLORS, `icon-${color}-macos-safe-area.png`),
      await render(page, safeAreaPage(svg, ICON_SIZE), ICON_SIZE),
    );
    logger.info(`Wrote build/logo-colors/icon-${color}.png`);
  }

  const productionSvg = appLogoSvg(VARIANT_COLORS.production);
  const pngBySize = new Map<number, Buffer>();
  for (const size of new Set([...ICNS_ENTRIES, ...ICONSET_ENTRIES].map((entry) => entry.size))) {
    pngBySize.set(size, await render(page, safeAreaPage(productionSvg, size), size));
  }
  const pngOf = (size: number): Buffer => {
    const png = pngBySize.get(size);
    if (!png) throw new Error(`No ${size} px icon was drawn.`);
    return png;
  };
  for (const entry of ICONSET_ENTRIES) await writeFile(join(ICONSET, entry.name), pngOf(entry.size));
  await writeFile(
    join(BUILD, "icon-production.icns"),
    icns(ICNS_ENTRIES.map((entry) => ({ type: entry.type, png: pngOf(entry.size) }))),
  );
  logger.info("Wrote build/icon-production.icns and build/macos/icon-production.iconset");

  const tray = traySvg();
  await writeFile(join(TRAY, "tray-template.svg"), `${tray}\n`);
  for (const [name, size] of [
    ["trayTemplate.png", 18],
    ["trayTemplate@2x.png", 36],
  ] as const) {
    await writeFile(join(TRAY, name), await render(page, fullBleedPage(tray, size), size));
  }
  logger.info("Wrote the menu bar templates");
} finally {
  await browser.close();
}
