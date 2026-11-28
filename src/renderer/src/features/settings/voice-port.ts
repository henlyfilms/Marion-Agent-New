import type { MarionDesktopApi } from "@marion/contracts/ipc";

export interface VoicePort {
  voice: MarionDesktopApi["voice"];
}

export function voicePort(): VoicePort {
  return window.marion;
}
