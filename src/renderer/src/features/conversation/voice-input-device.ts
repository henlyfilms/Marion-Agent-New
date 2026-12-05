import { ensureMicrophoneExplained } from "../permissions/permission-gate";
export const VOICE_INPUT_DEVICE_STORAGE_KEY = "marion:voice-input-device-id";
export const SYSTEM_DEFAULT_MICROPHONE_ID = "";

export interface VoiceInputDeviceOption {
  id: string;
  name: string;
}

export function readVoiceInputDeviceId(storage?: Pick<Storage, "getItem"> | null): string {
  try {
    const store = storage ?? (typeof window !== "undefined" ? window.localStorage : null);
    return store?.getItem(VOICE_INPUT_DEVICE_STORAGE_KEY)?.trim() ?? SYSTEM_DEFAULT_MICROPHONE_ID;
  } catch {
    return SYSTEM_DEFAULT_MICROPHONE_ID;
  }
}

export function writeVoiceInputDeviceId(
  deviceId: string,
  storage?: Pick<Storage, "setItem" | "removeItem"> | null,
): void {
  try {
    const store = storage ?? (typeof window !== "undefined" ? window.localStorage : null);
    const trimmed = deviceId.trim();
    if (trimmed) store?.setItem(VOICE_INPUT_DEVICE_STORAGE_KEY, trimmed);
    else store?.removeItem(VOICE_INPUT_DEVICE_STORAGE_KEY);
  } catch {}
}

export function buildAudioInputConstraints(deviceId: string): boolean | MediaTrackConstraints {
  const trimmed = deviceId.trim();
  return trimmed ? { deviceId: { exact: trimmed } } : true;
}

export interface VoiceInputDeviceNames {
  readonly systemDefault: string;
  readonly unnamed: (index: number) => string;
}

export async function listAudioInputDevices(
  names: VoiceInputDeviceNames,
  mediaDevices: Pick<MediaDevices, "enumerateDevices"> | undefined = typeof navigator !== "undefined"
    ? navigator.mediaDevices
    : undefined,
): Promise<VoiceInputDeviceOption[]> {
  const options: VoiceInputDeviceOption[] = [{ id: SYSTEM_DEFAULT_MICROPHONE_ID, name: names.systemDefault }];
  if (!mediaDevices?.enumerateDevices) return options;
  try {
    const devices = await mediaDevices.enumerateDevices();
    const seen = new Set<string>([SYSTEM_DEFAULT_MICROPHONE_ID, "default", "communications"]);
    let fallbackIndex = 1;
    for (const device of devices) {
      if (device.kind !== "audioinput" || !device.deviceId || seen.has(device.deviceId)) continue;
      seen.add(device.deviceId);
      const label = device.label?.trim() || names.unnamed(fallbackIndex++);
      options.push({ id: device.deviceId, name: label });
    }
  } catch {}
  return options;
}

export function connectedVoiceInputDeviceId(selectedId: string, options: readonly VoiceInputDeviceOption[]): string {
  return options.some((option) => option.id === selectedId) ? selectedId : SYSTEM_DEFAULT_MICROPHONE_ID;
}

function isDisconnectedDeviceError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return error.name === "OverconstrainedError" || error.name === "NotFoundError";
}

export async function requestVoiceInputStream(
  deviceId: string = readVoiceInputDeviceId(),
  mediaDevices: Pick<MediaDevices, "getUserMedia"> = navigator.mediaDevices,
): Promise<MediaStream> {
  await ensureMicrophoneExplained();
  return requestVoiceInputStreamWith(deviceId, mediaDevices);
}

export async function requestVoiceInputStreamWith<TStream>(
  deviceId: string,
  mediaDevices: { getUserMedia: (constraints: MediaStreamConstraints) => Promise<TStream> },
): Promise<TStream> {
  const trimmed = deviceId.trim();
  try {
    return await mediaDevices.getUserMedia({
      audio: buildAudioInputConstraints(trimmed),
      video: false,
    });
  } catch (error) {
    if (trimmed && isDisconnectedDeviceError(error)) {
      writeVoiceInputDeviceId(SYSTEM_DEFAULT_MICROPHONE_ID);
      return await mediaDevices.getUserMedia({ audio: true, video: false });
    }
    throw error;
  }
}
