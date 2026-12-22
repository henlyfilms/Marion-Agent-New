import { EventEmitter } from "node:events";
import { teeLogLines } from "@marion/logging";
import { afterEach, describe, expect, it, vi } from "vitest";

const forked = vi.hoisted(() => {
  const children: EventEmitter[] = [];
  return { children };
});

vi.mock("electron", () => ({
  utilityProcess: {
    fork: () => {
      const child = new EventEmitter();
      forked.children.push(child);
      return child;
    },
  },
}));

const { spawnAgentDatabaseHost } = await import("./agent-database-host-process");
const { spawnElectronMarionCodeServer } = await import("./marion-code/marion-code-electron-spawner");
const { forkProcessLauncherHost } = await import("./process-launcher");
const { spawnVoiceSpeechHost } = await import("./voice-speech-host-process");
const { spawnVoiceTranscriptionHost } = await import("./voice-transcription-host-process");

const HELPERS = [
  { name: "Marion Code", start: () => spawnElectronMarionCodeServer("server.js", [], {}, "/") },
  { name: "Marion Agent databases", start: spawnAgentDatabaseHost },
  { name: "Marion Agent process launcher", start: () => forkProcessLauncherHost("host.js") },
  { name: "Marion Agent speech", start: spawnVoiceSpeechHost },
  { name: "Marion Agent voice transcription", start: spawnVoiceTranscriptionHost },
];

afterEach(() => {
  forked.children.length = 0;
});

describe("a fatal error in a helper process", () => {
  it.each(HELPERS)("does not stop the app and keeps the report of $name out of the log", ({ name, start }) => {
    const lines: string[] = [];
    const stopLines = teeLogLines(["helper-process"], (line) => lines.push(line));
    start();
    const child = forked.children[0];
    child?.emit("error", "FatalError", "v8::ToLocalChecked", '{"environmentVariables":{"API_KEY":"canary-value"}}');
    stopLines();
    const text = lines.join("\n");
    expect(text).toContain(name);
    expect(text).toContain("v8::ToLocalChecked");
    expect(text).not.toContain("canary-value");
    expect(text).not.toContain("environmentVariables");
  });
});
