export const LIVE_VOICE_CAPABILITY = "live-voice-v1";

const LIVE_VOICE_EVENT = "live-voice";

export type LiveVoiceEvent =
  | {
      type: typeof LIVE_VOICE_EVENT;
      kind: "transcript";
      sessionId: string;
      role: "user" | "assistant";
      text: string;
      final: boolean;
    }
  | { type: typeof LIVE_VOICE_EVENT; kind: "ended"; sessionId: string; error: string | null };
