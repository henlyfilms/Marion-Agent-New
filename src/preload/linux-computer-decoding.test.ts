// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
  decodeLinuxComputerAgentView,
  decodeLinuxComputerFrame,
  decodeLinuxComputerOverview,
} from "./linux-computer-decoding";

const OVERVIEW = {
  docker: "found",
  image: "building",
  imageName: "marion-agent-desktop:1",
  progress: "#5 [2/3] RUN apt-get update",
  error: null,
  leftovers: [
    { agentId: "agent-1", volume: "marion-agent-agent-1", agentName: "Research", deletedAt: 2, createdAt: 1 },
    { agentId: "agent-2", volume: "marion-agent-agent-2", agentName: null, deletedAt: null, createdAt: null },
  ],
};

const VIEW = {
  agentId: "agent-1",
  settings: { enabled: true, alwaysOn: false },
  state: "running",
  error: null,
  shareFolder: "/Users/me/Agents/A/Linux computer share",
};

const FRAME = {
  agentId: "agent-1",
  imageUrl: "data:image/jpeg;base64,/9j/2Q==",
  width: 1280,
  height: 800,
  capturedAt: 10,
};

describe("decodeLinuxComputerOverview", () => {
  it("keeps a valid overview and drops fields that main does not send", () => {
    expect(decodeLinuxComputerOverview({ ...OVERVIEW, token: "secret" })).toEqual(OVERVIEW);
  });

  it.each([
    ["an unknown Docker state", { ...OVERVIEW, docker: "maybe" }],
    ["an unknown image state", { ...OVERVIEW, image: "half" }],
    ["a long progress line", { ...OVERVIEW, progress: "x".repeat(601) }],
    ["a disk without a name", { ...OVERVIEW, leftovers: [{ agentId: "a" }] }],
    ["a disk with a wrong agent name", { ...OVERVIEW, leftovers: [{ ...OVERVIEW.leftovers[0], agentName: 7 }] }],
    ["a disk with a wrong time", { ...OVERVIEW, leftovers: [{ ...OVERVIEW.leftovers[0], createdAt: -1 }] }],
    ["too many disks", { ...OVERVIEW, leftovers: Array.from({ length: 501 }, () => OVERVIEW.leftovers[0]) }],
  ])("refuses %s", (_name, value) => {
    expect(() => decodeLinuxComputerOverview(value)).toThrow();
  });
});

describe("decodeLinuxComputerAgentView", () => {
  it("keeps a valid view", () => {
    expect(decodeLinuxComputerAgentView(VIEW)).toEqual(VIEW);
  });

  it.each([
    ["an unknown state", { ...VIEW, state: "flying" }],
    ["a settings flag that is not a boolean", { ...VIEW, settings: { enabled: "yes", alwaysOn: false } }],
    ["missing settings", { ...VIEW, settings: null }],
  ])("refuses %s", (_name, value) => {
    expect(() => decodeLinuxComputerAgentView(value)).toThrow();
  });
});

describe("decodeLinuxComputerFrame", () => {
  it("keeps a JPEG frame and a null frame", () => {
    expect(decodeLinuxComputerFrame(FRAME)).toEqual(FRAME);
    expect(decodeLinuxComputerFrame(null)).toBeNull();
  });

  it.each([
    ["another image scheme", { ...FRAME, imageUrl: "https://example.com/a.jpg" }],
    ["an SVG data address", { ...FRAME, imageUrl: "data:image/svg+xml;base64,PHN2Zz4=" }],
    ["text after the base64 data", { ...FRAME, imageUrl: 'data:image/jpeg;base64,/9j/"><script>' }],
    ["a zero width", { ...FRAME, width: 0 }],
    ["a fraction height", { ...FRAME, height: 1.5 }],
    ["a negative time", { ...FRAME, capturedAt: -1 }],
  ])("refuses %s", (_name, value) => {
    expect(() => decodeLinuxComputerFrame(value)).toThrow();
  });
});
