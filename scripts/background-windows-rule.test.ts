import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "..");

function sources(directory: string): string[] {
  return readdirSync(join(root, directory), { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"))
    .map((file) => join(directory, file));
}

const read = (file: string) => readFileSync(join(root, file), "utf8");
const scripts = sources("scripts");
const linuxOnly = (file: string) => file.startsWith("scripts/linux-") || file.startsWith("scripts/cua-driver-");

describe("test windows stay in the background", () => {
  it("starts the app and each Electron test with the guard", () => {
    const entries = scripts.filter(
      (file) => !linuxOnly(file) && /^import (?!type)[^;]*\bapp\b[^;]*from "electron";/mu.test(read(file)),
    );
    expect(entries.length).toBeGreaterThan(15);
    expect([...entries, "src/main/start.ts"].filter((file) => !/^keepInBackground\(\);$/mu.test(read(file)))).toEqual(
      [],
    );
  });

  it("brings no page to the front", () => {
    expect(scripts.filter((file) => read(file).includes("bringToFront"))).toEqual([]);
  });

  it("creates each window hidden", () => {
    const visible = [...scripts.filter((file) => !linuxOnly(file)), ...sources("src")].flatMap((file) =>
      read(file)
        .split(/new (?:BrowserWindow|BaseWindow)\(/u)
        .slice(1)
        .filter((options) => !options.slice(0, 600).includes("show: false"))
        .map(() => file),
    );
    expect(visible).toEqual([]);
  });
});
