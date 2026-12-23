import checksums from "electron/checksums.json" with { type: "json" };
import electron from "electron/package.json" with { type: "json" };
import { expect, it } from "vitest";
import { ENGINE_CHECKSUMS, ENGINE_VERSION } from "./remote-install";

it("puts the same Electron on another computer that this app has", () => {
  const published = new Map(Object.entries(checksums));
  expect(ENGINE_VERSION).toBe(electron.version);
  for (const [arch, checksum] of Object.entries(ENGINE_CHECKSUMS))
    expect(checksum).toBe(published.get(`electron-v${ENGINE_VERSION}-linux-${arch}.zip`));
});
