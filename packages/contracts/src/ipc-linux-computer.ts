export const LINUX_COMPUTER_IMAGE = "marion-agent-desktop:1";
export const LINUX_COMPUTER_NAME_PREFIX = "marion-agent-";
export const LINUX_COMPUTER_SHARE_FOLDER = "Linux computer share";
export const LINUX_COMPUTER_SHARE_TARGET = "/share";
export const LINUX_COMPUTER_WORKSPACE = "/workspace";
export const LINUX_COMPUTER_TEXT_LIMIT = 4000;
export const LINUX_COMPUTER_KEYS_LIMIT = 100;

export const DOCKER_STATES = ["found", "not-running", "missing"] as const;
export type DockerState = (typeof DOCKER_STATES)[number];

export const LINUX_COMPUTER_IMAGE_STATES = ["unknown", "missing", "ready", "building", "failed"] as const;
export type LinuxComputerImageState = (typeof LINUX_COMPUTER_IMAGE_STATES)[number];

export const LINUX_COMPUTER_STATES = ["absent", "stopped", "starting", "running", "error"] as const;
export type LinuxComputerState = (typeof LINUX_COMPUTER_STATES)[number];

export interface LinuxComputerLeftover {
  agentId: string;
  volume: string;
  agentName: string | null;
  deletedAt: number | null;
  createdAt: number | null;
}

export interface LinuxComputerOverview {
  docker: DockerState;
  image: LinuxComputerImageState;
  imageName: string;
  progress: string | null;
  error: string | null;
  leftovers: LinuxComputerLeftover[];
}

export interface LinuxComputerSettings {
  enabled: boolean;
  alwaysOn: boolean;
}

export const DEFAULT_LINUX_COMPUTER_SETTINGS: LinuxComputerSettings = { enabled: false, alwaysOn: false };

export interface LinuxComputerAgentView {
  agentId: string;
  settings: LinuxComputerSettings;
  state: LinuxComputerState;
  error: string | null;
  shareFolder: string | null;
}

export interface LinuxComputerAgentInput {
  agentId: string;
}

export interface SetLinuxComputerSettingsInput {
  agentId: string;
  enabled?: boolean;
  alwaysOn?: boolean;
}

export interface LinuxComputerFrame {
  agentId: string;
  imageUrl: string;
  width: number;
  height: number;
  capturedAt: number;
}

export const LINUX_COMPUTER_MOUSE_BUTTONS = ["left", "middle", "right"] as const;
export type LinuxComputerMouseButton = (typeof LINUX_COMPUTER_MOUSE_BUTTONS)[number];

export const LINUX_COMPUTER_SCROLL_DIRECTIONS = ["up", "down"] as const;
export type LinuxComputerScrollDirection = (typeof LINUX_COMPUTER_SCROLL_DIRECTIONS)[number];

export type LinuxComputerControl =
  | { kind: "click"; x: number; y: number; button: LinuxComputerMouseButton; double: boolean }
  | { kind: "type"; text: string }
  | { kind: "key"; keys: string }
  | { kind: "scroll"; x: number; y: number; direction: LinuxComputerScrollDirection; amount: number };

export interface LinuxComputerControlInput {
  agentId: string;
  control: LinuxComputerControl;
}

export interface RemoveLinuxComputerLeftoverInput {
  agentId: string;
}
