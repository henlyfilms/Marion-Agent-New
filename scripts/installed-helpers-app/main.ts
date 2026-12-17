import { readFileSync } from "node:fs";
import { Schema } from "effect";
import { app, utilityProcess } from "electron";
import { keepInBackground } from "../../src/main/background-windows";
import { spawnElectronMarionCodeServer } from "../../src/main/marion-code/marion-code-electron-spawner";

keepInBackground();

const ServerRequest = Schema.Struct({
  mode: Schema.Literal("server"),
  userData: Schema.String,
  entryPath: Schema.String,
  args: Schema.Array(Schema.String),
  cwd: Schema.String,
});
type ServerRequest = typeof ServerRequest.Type;
const ProbeRequest = Schema.Struct({
  mode: Schema.Literal("probe"),
  userData: Schema.String,
  probePath: Schema.String,
  inputPath: Schema.String,
});
type ProbeRequest = typeof ProbeRequest.Type;
const decodeRequest = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Union([ServerRequest, ProbeRequest])));

const REQUEST_VARIABLE = "MARION_INSTALLED_HELPERS_REQUEST";
const requestPath = process.env[REQUEST_VARIABLE];
if (!requestPath) {
  process.stderr.write(`${REQUEST_VARIABLE} is not set.\n`);
  app.exit(2);
}
const request = decodeRequest(readFileSync(requestPath ?? "", "utf8"));
const environment: NodeJS.ProcessEnv = { ...process.env };
delete environment[REQUEST_VARIABLE];
app.setPath("userData", request.userData);

app.on("window-all-closed", () => undefined);

function runServer(server: ServerRequest): void {
  const handle = spawnElectronMarionCodeServer(server.entryPath, server.args, environment, server.cwd);
  handle.onOutput((chunk) => process.stdout.write(chunk));
  handle.onExit((code) => app.exit(code ?? 1));
  process.on("SIGTERM", () => handle.kill());
}

function runProbe(probe: ProbeRequest): void {
  const child = utilityProcess.fork(probe.probePath, [probe.inputPath], {
    env: environment,
    serviceName: "Marion helpers probe",
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout?.on("data", (chunk: Buffer) => process.stdout.write(chunk));
  child.stderr?.on("data", (chunk: Buffer) => process.stderr.write(chunk));
  child.once("exit", (code) => app.exit(code));
  process.on("SIGTERM", () => child.kill());
}

void app.whenReady().then(() => {
  app.dock?.hide();
  if (request.mode === "server") runServer(request);
  else runProbe(request);
});
