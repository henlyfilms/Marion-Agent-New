import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { APP_BUNDLE_ID } from "./development-profile";
import { macShipItDirectory } from "./update-install-guard";

it("looks for the updater of the app id that the package has", () => {
  const config = readFileSync(resolve(import.meta.dirname, "../../electron-builder.yml"), "utf8");
  expect(/^appId: (\S+)$/mu.exec(config)?.[1]).toBe(APP_BUNDLE_ID);
  expect(macShipItDirectory()).toBe(join(homedir(), "Library", "Caches", `${APP_BUNDLE_ID}.ShipIt`));
});
