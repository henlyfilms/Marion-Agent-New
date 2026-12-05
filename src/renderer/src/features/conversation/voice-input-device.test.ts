import { describe, expect, it, vi } from "vitest";
import {
  buildAudioInputConstraints,
  connectedVoiceInputDeviceId,
  listAudioInputDevices,
  requestVoiceInputStreamWith,
  SYSTEM_DEFAULT_MICROPHONE_ID,
} from "./voice-input-device";

const names = { systemDefault: "System default", unnamed: (index: number) => `Microphone ${index}` };

describe("voice-input-device", () => {
  it("builds exact deviceId constraints only when a non-default device is selected", () => {
    expect(buildAudioInputConstraints("")).toBe(true);
    expect(buildAudioInputConstraints("mic-usb-1")).toEqual({ deviceId: { exact: "mic-usb-1" } });
  });

  it("enumerates audioinput devices with System Default first and deduplicates default alias", async () => {
    const devices = await listAudioInputDevices(names, {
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
      { id: SYSTEM_DEFAULT_MICROPHONE_ID, name: "System default" },
      { id: "mic-1", name: "MacBook Pro Microphone" },
      { id: "mic-2", name: "AirPods Pro" },
    ]);
  });

  it("names unlabeled devices in order and survives a failed device list", async () => {
    const unlabeled = await listAudioInputDevices(names, {
      enumerateDevices: async () => [
        { kind: "audioinput", deviceId: "a", label: "", groupId: "g1", toJSON: () => ({}) },
        { kind: "audioinput", deviceId: "b", label: "  ", groupId: "g2", toJSON: () => ({}) },
        { kind: "audioinput", deviceId: "", label: "No id", groupId: "g3", toJSON: () => ({}) },
      ],
    });
    expect(unlabeled.map((device) => device.name)).toEqual(["System default", "Microphone 1", "Microphone 2"]);
    const failed = await listAudioInputDevices(names, {
      enumerateDevices: async () => {
        throw new Error("NotAllowedError");
      },
    });
    expect(failed).toEqual([{ id: SYSTEM_DEFAULT_MICROPHONE_ID, name: "System default" }]);
    expect(await listAudioInputDevices(names, undefined)).toEqual(failed);
  });

  it("shows System default as chosen when the saved microphone is unplugged", () => {
    const options = [
      { id: SYSTEM_DEFAULT_MICROPHONE_ID, name: "System default" },
      { id: "mic-1", name: "USB" },
    ];
    expect(connectedVoiceInputDeviceId("mic-1", options)).toBe("mic-1");
    expect(connectedVoiceInputDeviceId("unplugged", options)).toBe(SYSTEM_DEFAULT_MICROPHONE_ID);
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
