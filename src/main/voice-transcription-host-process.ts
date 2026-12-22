import { join } from "node:path";
import { utilityProcess } from "electron";
import { logHelperProcessErrors } from "./helper-process-errors";
import type { VoiceTranscriptionHostProcess, VoiceTranscriptionResponse } from "./voice-transcription-protocol";

export function spawnVoiceTranscriptionHost(): VoiceTranscriptionHostProcess {
  const child = utilityProcess.fork(join(__dirname, "voice-transcription-host.js"), [], {
    serviceName: "Marion Agent voice transcription",
    stdio: "ignore",
  });
  logHelperProcessErrors(child, "Marion Agent voice transcription");
  return {
    send: (request) => child.postMessage(request),
    onResponse: (listener) => {
      child.on("message", (message: VoiceTranscriptionResponse) => listener(message));
    },
    onExit: (listener) => {
      child.once("exit", () => listener());
    },
    kill: () => {
      child.kill();
    },
  };
}
