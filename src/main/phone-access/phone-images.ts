export const PHONE_BACKGROUND_COLOR = "#101114";

export type PhoneImageRequest =
  | { kind: "icon"; size: number }
  | { kind: "maskable"; size: number }
  | { kind: "splash"; width: number; height: number };

const PHONE_ICON_SIZES = [180, 192, 512] as const;

const PHONE_MASKABLE_SIZES = [192, 512] as const;

interface PhoneSplashScreen {
  width: number;
  height: number;
  ratio: number;
}

const PHONE_SPLASH_SCREENS: readonly PhoneSplashScreen[] = [
  { width: 320, height: 568, ratio: 2 },
  { width: 375, height: 667, ratio: 2 },
  { width: 414, height: 736, ratio: 3 },
  { width: 375, height: 812, ratio: 3 },
  { width: 360, height: 780, ratio: 3 },
  { width: 414, height: 896, ratio: 2 },
  { width: 414, height: 896, ratio: 3 },
  { width: 390, height: 844, ratio: 3 },
  { width: 428, height: 926, ratio: 3 },
  { width: 393, height: 852, ratio: 3 },
  { width: 430, height: 932, ratio: 3 },
  { width: 402, height: 874, ratio: 3 },
  { width: 440, height: 956, ratio: 3 },
];

const IMAGE_PATH = /^\/__marion\/(icon|icon-maskable|splash)-(\d{2,4})(?:x(\d{3,4}))?\.png$/u;

export function phoneImageRequest(pathname: string): PhoneImageRequest | null {
  if (pathname === "/__marion/icon.png") return { kind: "icon", size: 180 };
  const match = IMAGE_PATH.exec(pathname);
  if (!match) return null;
  const [, kind, first, second] = match;
  const a = Number(first);
  if (kind === "icon") return PHONE_ICON_SIZES.some((size) => size === a) && !second ? { kind: "icon", size: a } : null;
  if (kind === "icon-maskable")
    return PHONE_MASKABLE_SIZES.some((size) => size === a) && !second ? { kind: "maskable", size: a } : null;
  const b = Number(second);
  return PHONE_SPLASH_SCREENS.some((screen) => screen.width * screen.ratio === a && screen.height * screen.ratio === b)
    ? { kind: "splash", width: a, height: b }
    : null;
}

export function splashLinks(): string[] {
  return PHONE_SPLASH_SCREENS.map((screen) => {
    const media = `(device-width: ${screen.width}px) and (device-height: ${screen.height}px) and (-webkit-device-pixel-ratio: ${screen.ratio}) and (orientation: portrait)`;
    return `<link rel="apple-touch-startup-image" media="${media}" href="/__marion/splash-${screen.width * screen.ratio}x${screen.height * screen.ratio}.png" />`;
  });
}

function backgroundChannels(): [number, number, number] {
  const value = Number.parseInt(PHONE_BACKGROUND_COLOR.slice(1), 16);
  return [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff];
}

export interface RawImage {
  premultiplied: true;
  width: number;
  height: number;
  bgra: Buffer;
}

export function placeOnBackground(icon: RawImage, width: number, height: number): RawImage {
  const [red, green, blue] = backgroundChannels();
  const output = Buffer.alloc(width * height * 4);
  for (let offset = 0; offset < output.length; offset += 4) {
    output[offset] = blue;
    output[offset + 1] = green;
    output[offset + 2] = red;
    output[offset + 3] = 255;
  }
  const left = Math.floor((width - icon.width) / 2);
  const top = Math.floor((height - icon.height) / 2);
  for (let y = 0; y < icon.height; y += 1) {
    for (let x = 0; x < icon.width; x += 1) {
      const source = (y * icon.width + x) * 4;
      const target = ((top + y) * width + left + x) * 4;
      const alpha = (icon.bgra[source + 3] ?? 0) / 255;
      for (let channel = 0; channel < 3; channel += 1) {
        const under = output[target + channel] ?? 0;
        const over = icon.bgra[source + channel] ?? 0;
        output[target + channel] = Math.min(255, Math.round(over + under * (1 - alpha)));
      }
    }
  }
  return { premultiplied: true, width, height, bgra: output };
}

export function iconSizeFor(request: PhoneImageRequest): number {
  if (request.kind === "icon") return request.size;
  if (request.kind === "maskable") return Math.round(request.size * 0.7);
  return Math.round(Math.min(request.width, request.height) * 0.3);
}
