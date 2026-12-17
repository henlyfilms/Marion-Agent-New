import { PAGE_BUSY_GLOBAL } from "@marion/contracts/ipc";

const capturedTracks = new Set<MediaStreamTrack>();

export function pageBusyReasons(): string[] {
  for (const track of capturedTracks) if (track.readyState === "ended") capturedTracks.delete(track);
  return capturedTracks.size > 0 ? ["microphone"] : [];
}

export function installPageBusy(devices: MediaDevices | undefined = navigator.mediaDevices): void {
  Reflect.set(globalThis, PAGE_BUSY_GLOBAL, pageBusyReasons);
  if (!devices || typeof devices.getUserMedia !== "function") return;
  Object.defineProperty(devices, "getUserMedia", {
    configurable: true,
    writable: true,
    value: async (constraints?: MediaStreamConstraints) => {
      const stream = await MediaDevices.prototype.getUserMedia.call(devices, constraints);
      for (const track of stream.getTracks()) capturedTracks.add(track);
      return stream;
    },
  });
}
