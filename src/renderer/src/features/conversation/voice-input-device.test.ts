import { describe, expect, it, vi } from "vitest";
import {
  buildAudioInputConstraints,
  listAudioInputDevices,
  requestVoiceInputStreamWith,
  SYSTEM_DEFAULT_MICROPHONE_ID,
} from "./voice-input-device";

describe("voice-input-device", () => {
  it("builds exact deviceId constraints only when a non-default device is selected", () => {
    expect(buildAudioInputConstraints("")).toBe(true);
    expect(buildAudioInputConstraints("mic-usb-1")).toEqual({ deviceId: { exact: "mic-usb-1" } });
  });

  it("enumerates audioinput devices with System Default first and deduplicates default alias", async () => {
    const devices = await listAudioInputDevices({
      enumerateDevices: async () => [
        {
          kind: "audioinput",
          deviceId: "default",
          label: "Default - MacBook Pro Mic",
          groupId: "g1",
          toJSON: () => ({}),
        },
        { kind: "audioinput", deviceId: "mic-1", label: "MacBook Pro Microphone", groupId: "g1", toJSON: () => ({}) },
        { kind: "audiooutput", deviceId: "spk-1", label: "Speakers", groupId: "g2", toJSON: () => ({}) },
        { kind: "audioinput", deviceId: "mic-2", label: "AirPods Pro", groupId: "g3", toJSON: () => ({}) },
      ],
    });
    expect(devices).toEqual([
      { id: SYSTEM_DEFAULT_MICROPHONE_ID, name: "System Default" },
      { id: "mic-1", name: "MacBook Pro Microphone" },
      { id: "mic-2", name: "AirPods Pro" },
    ]);
  });

  it("falls back to default audio stream when saved device is disconnected", async () => {
    const fallbackStream = { id: "default-stream" };
    const missing = new Error("Device not found");
    missing.name = "OverconstrainedError";
    const getUserMedia = vi
      .fn<(constraints: MediaStreamConstraints) => Promise<{ id: string }>>()
      .mockRejectedValueOnce(missing)
      .mockResolvedValueOnce(fallbackStream);

    const stream = await requestVoiceInputStreamWith("disconnected-mic", { getUserMedia });
    expect(stream).toBe(fallbackStream);
    expect(getUserMedia).toHaveBeenNthCalledWith(1, {
      audio: { deviceId: { exact: "disconnected-mic" } },
      video: false,
    });
    expect(getUserMedia).toHaveBeenNthCalledWith(2, {
      audio: true,
      video: false,
    });
  });
});
