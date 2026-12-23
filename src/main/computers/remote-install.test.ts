import checksums from "electron/checksums.json" with { type: "json" };
import electron from "electron/package.json" with { type: "json" };
import { expect, it } from "vitest";
import { ENGINE_CHECKSUMS, ENGINE_VERSION, filesOfBundle } from "./remote-install";

it("puts the same Electron on another computer that this app has", () => {
  const published = new Map(Object.entries(checksums));
  expect(ENGINE_VERSION).toBe(electron.version);
  for (const [arch, checksum] of Object.entries(ENGINE_CHECKSUMS))
    expect(checksum).toBe(published.get(`electron-v${ENGINE_VERSION}-linux-${arch}.zip`));
});

it("sends only files that are in its own list, whatever the other computer asks for", () => {
  const checksums = ["a.txt", "resources/app.asar"].map((name) => `${"0".repeat(64)}  ${name}\n`).join("");
  const asked = ["a.txt", "/Users/owner/.ssh/id_ed25519", "../secret", "-C", "/", "a.txt", "", "a.txt ", "resources"];
  expect(filesOfBundle(checksums, `${asked.join("\n")}\n`)).toBe("a.txt\n");
  expect(filesOfBundle(checksums, "resources/app.asar\n")).toBe("resources/app.asar\n");
});
