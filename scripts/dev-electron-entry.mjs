import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { app, dialog } from "electron";

const START_FILE = resolve(dirname(fileURLToPath(import.meta.url)), "..", "out-dev-app", "main", "start.js");
const BUILD_WAIT_MS = 15_000;
const POLL_MS = 50;

const inBackground = process.platform === "darwin" && process.env.MARION_DEV_WINDOW_FOCUS !== "foreground";

function pause(milliseconds) {
  return new Promise((done) => setTimeout(done, milliseconds));
}

function report(title, detail) {
  process.stderr.write(`${title}\n${detail}\n`);
}

if (inBackground) {
  app.setActivationPolicy("accessory");
  dialog.showErrorBox = report;
}

const deadline = Date.now() + BUILD_WAIT_MS;
while (!existsSync(START_FILE) && Date.now() < deadline) await pause(POLL_MS);
app.setAppPath(dirname(START_FILE));
try {
  await import(pathToFileURL(START_FILE).href);
} catch (error) {
  report("The development app did not load. A new build restarts it.", error instanceof Error ? error.stack : error);
  await pause(BUILD_WAIT_MS);
  app.exit(1);
}
