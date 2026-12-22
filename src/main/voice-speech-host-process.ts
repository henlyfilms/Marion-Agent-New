import { join } from "node:path";
import { utilityProcess } from "electron";
import { logHelperProcessErrors } from "./helper-process-errors";
import type { VoiceSpeechHostProcess, VoiceSpeechResponse } from "./voice-speech-protocol";

export function spawnVoiceSpeechHost(): VoiceSpeechHostProcess {
  const child = utilityProcess.fork(join(__dirname, "voice-speech-host.js"), [], {
    serviceName: "Marion Agent speech",
    stdio: "ignore",
  });
  logHelperProcessErrors(child, "Marion Agent speech");
  return {
    send: (request) => child.postMessage(request),
    onResponse: (listener) => {
      child.on("message", (message: VoiceSpeechResponse) => listener(message));
    },
    onExit: (listener) => {
      child.once("exit", () => listener());
    },
    kill: () => {
      child.kill();
    },
  };
}
