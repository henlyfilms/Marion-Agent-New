import { Effect } from "effect";
import type { ComputerRuntimeShape } from "../linux-computer/computer-runtime";

export interface TeachLinuxProbe {
  window?: string;
  fingerprint?: string;
}

const PROBE_SIZE = 48;
const HASH_SIZE = 8;
const PROBE_TIMEOUT_SECONDS = 5;
const WINDOW_CHARACTERS = 120;

export function teachLinuxProbeCommand(x: number, y: number): string {
  const left = Math.max(0, Math.round(x) - PROBE_SIZE / 2);
  const top = Math.max(0, Math.round(y) - PROBE_SIZE / 2);
  return [
    "id=$(xdotool getactivewindow 2>/dev/null)",
    'name=$(xdotool getwindowclassname "$id" 2>/dev/null || xdotool getwindowname "$id" 2>/dev/null)',
    'echo "window:$name" | head -n 1',
    `echo "pixels:$(import -window root -crop ${PROBE_SIZE}x${PROBE_SIZE}+${left}+${top} -resize ${HASH_SIZE}x${HASH_SIZE}! -colorspace gray -depth 8 gray:- 2>/dev/null | od -An -v -tu1 | tr -s ' \\n' ' ')"`,
  ].join("; ");
}

export function teachFingerprint(pixels: readonly number[]): string | null {
  if (pixels.length !== HASH_SIZE * HASH_SIZE) return null;
  const average = pixels.reduce((sum, value) => sum + value, 0) / pixels.length;
  let hex = "";
  for (let index = 0; index < pixels.length; index += 4) {
    let nibble = 0;
    for (let bit = 0; bit < 4; bit += 1) nibble = (nibble << 1) | ((pixels[index + bit] ?? 0) > average ? 1 : 0);
    hex += nibble.toString(16);
  }
  return hex;
}

export function teachLinuxProbeFrom(output: string): TeachLinuxProbe {
  const probe: TeachLinuxProbe = {};
  for (const line of output.split("\n")) {
    if (line.startsWith("window:")) {
      const value = line.slice("window:".length).trim();
      if (value && value.length <= WINDOW_CHARACTERS) probe.window = value;
    }
    if (line.startsWith("pixels:")) {
      const pixels = line
        .slice("pixels:".length)
        .trim()
        .split(/\s+/u)
        .filter(Boolean)
        .map(Number)
        .filter((value) => Number.isInteger(value) && value >= 0 && value <= 255);
      const fingerprint = teachFingerprint(pixels);
      if (fingerprint) probe.fingerprint = fingerprint;
    }
  }
  return probe;
}

export const teachLinuxProbe = Effect.fn("TaskTeach.linuxProbe")(function* (
  runtime: ComputerRuntimeShape,
  agentId: string,
  x: number,
  y: number,
) {
  const result = yield* runtime
    .shell(agentId, {
      command: teachLinuxProbeCommand(x, y),
      timeoutSeconds: PROBE_TIMEOUT_SECONDS,
      background: false,
    })
    .pipe(Effect.option);
  if (result._tag === "None" || result.value.kind !== "finished") return {};
  return teachLinuxProbeFrom(result.value.output);
});
