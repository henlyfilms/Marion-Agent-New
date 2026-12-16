import {
  DOCKER_STATES,
  LINUX_COMPUTER_IMAGE_STATES,
  LINUX_COMPUTER_STATES,
  type LinuxComputerAgentView,
  type LinuxComputerFrame,
  type LinuxComputerLeftover,
  type LinuxComputerOverview,
  type LinuxComputerSettings,
} from "@marion/contracts/ipc";
import { isBoolean, isDynamicRecord, isNumber, isOneOf, isString } from "@marion/contracts/runtime-values";

const TEXT_LIMIT = 600;
const ID_LIMIT = 120;
const NAME_LIMIT = 200;
const PATH_LIMIT = 4096;
const LEFTOVER_LIMIT = 500;
const FRAME_URL_LIMIT = 16 * 1024 * 1024;
const SCREEN_LIMIT = 10_000;
const FRAME_PREFIX = "data:image/jpeg;base64,";

function text(value: unknown, limit: number = TEXT_LIMIT): string {
  if (!isString(value) || value.length > limit) throw new Error("Invalid Linux computer text.");
  return value;
}

function nullableText(value: unknown, limit: number = TEXT_LIMIT): string | null {
  return value === null ? null : text(value, limit);
}

function flag(value: unknown): boolean {
  if (!isBoolean(value)) throw new Error("Invalid Linux computer flag.");
  return value;
}

function size(value: unknown): number {
  if (!isNumber(value) || !Number.isInteger(value) || value < 1 || value > SCREEN_LIMIT)
    throw new Error("Invalid Linux computer screen size.");
  return value;
}

function nullableTime(value: unknown): number | null {
  if (value === null) return null;
  if (!isNumber(value) || !Number.isFinite(value) || value < 0) throw new Error("Invalid Linux computer time.");
  return value;
}

function decodeLeftover(value: unknown): LinuxComputerLeftover {
  if (!isDynamicRecord(value)) throw new Error("Invalid Linux computer disk.");
  return {
    agentId: text(value.agentId, ID_LIMIT),
    volume: text(value.volume, ID_LIMIT),
    agentName: nullableText(value.agentName, NAME_LIMIT),
    deletedAt: nullableTime(value.deletedAt),
    createdAt: nullableTime(value.createdAt),
  };
}

export function decodeLinuxComputerOverview(value: unknown): LinuxComputerOverview {
  if (
    !isDynamicRecord(value) ||
    !isOneOf(DOCKER_STATES, value.docker) ||
    !isOneOf(LINUX_COMPUTER_IMAGE_STATES, value.image)
  )
    throw new Error("Invalid Linux computer overview.");
  if (!Array.isArray(value.leftovers) || value.leftovers.length > LEFTOVER_LIMIT)
    throw new Error("Invalid Linux computer disks.");
  return {
    docker: value.docker,
    image: value.image,
    imageName: text(value.imageName, ID_LIMIT),
    progress: nullableText(value.progress),
    error: nullableText(value.error),
    leftovers: value.leftovers.map(decodeLeftover),
  };
}

function decodeSettings(value: unknown): LinuxComputerSettings {
  if (!isDynamicRecord(value)) throw new Error("Invalid Linux computer settings.");
  return { enabled: flag(value.enabled), alwaysOn: flag(value.alwaysOn) };
}

export function decodeLinuxComputerAgentView(value: unknown): LinuxComputerAgentView {
  if (!isDynamicRecord(value) || !isOneOf(LINUX_COMPUTER_STATES, value.state))
    throw new Error("Invalid Linux computer view.");
  return {
    agentId: text(value.agentId, ID_LIMIT),
    settings: decodeSettings(value.settings),
    state: value.state,
    error: nullableText(value.error),
    shareFolder: nullableText(value.shareFolder, PATH_LIMIT),
  };
}

export function decodeLinuxComputerFrame(value: unknown): LinuxComputerFrame | null {
  if (value === null) return null;
  if (!isDynamicRecord(value)) throw new Error("Invalid Linux computer frame.");
  const imageUrl = text(value.imageUrl, FRAME_URL_LIMIT);
  if (!imageUrl.startsWith(FRAME_PREFIX) || !/^[A-Za-z0-9+/]*={0,2}$/u.test(imageUrl.slice(FRAME_PREFIX.length)))
    throw new Error("Invalid Linux computer frame image.");
  if (!isNumber(value.capturedAt) || !Number.isFinite(value.capturedAt) || value.capturedAt < 0)
    throw new Error("Invalid Linux computer frame time.");
  return {
    agentId: text(value.agentId, ID_LIMIT),
    imageUrl,
    width: size(value.width),
    height: size(value.height),
    capturedAt: value.capturedAt,
  };
}
