import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";

export function readDevelopmentInstanceId(value: string | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed && /^(?:\d{4,5}|wt-[a-f0-9]{64})$/u.test(trimmed) ? trimmed : null;
}

export function readDevelopmentRemoteDebuggingPort(value: string | undefined): string | null {
  const port = Number(value?.trim());
  return Number.isInteger(port) && port >= 1_024 && port <= 65_535 ? String(port) : null;
}

export function developmentInstanceIdForWorktree(projectRoot: string): string {
  return `wt-${createHash("sha256").update(projectRoot).digest("hex")}`;
}

export function developmentWorktreeColor(projectRoot: string): string {
  const hue = createHash("sha256").update(realProjectRoot(projectRoot)).digest().readUInt16BE(0) % 360;
  return hslToHex(hue, 0.62, 0.64);
}

function realProjectRoot(projectRoot: string): string {
  try {
    return realpathSync(projectRoot);
  } catch {
    return projectRoot;
  }
}

function hslToHex(hue: number, saturation: number, lightness: number): string {
  const amplitude = saturation * Math.min(lightness, 1 - lightness);
  const channel = (offset: number) => {
    const k = (offset + hue / 30) % 12;
    const value = lightness - amplitude * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(value * 255)
      .toString(16)
      .padStart(2, "0");
  };
  return `#${channel(0)}${channel(8)}${channel(4)}`;
}

export function developmentFilesHome(profilePath: string): string {
  return `${profilePath} Files`;
}

export function developmentUserDataName(instanceId: string | null = null): string {
  const base = "Marion Agent Dev";
  return instanceId ? `${base} ${instanceId}` : base;
}

export const APP_DISPLAY_NAME = "Marion Agent";
export const APP_BUNDLE_ID = "app.marion.agent.next";
export const PACKAGED_USER_DATA_NAME = "Marion Agent Next";
