import {
  LINUX_COMPUTER_KEYS_LIMIT,
  LINUX_COMPUTER_MOUSE_BUTTONS,
  LINUX_COMPUTER_SCROLL_DIRECTIONS,
  LINUX_COMPUTER_TEXT_LIMIT,
  type LinuxComputerAgentInput,
  type LinuxComputerControl,
  type LinuxComputerControlInput,
  type SetLinuxComputerSettingsInput,
} from "@openbot/contracts/ipc";
import { isBoolean, isNumber, isOneOf, isString } from "@openbot/contracts/runtime-values";
import { isComputerAgentId } from "../../backend/linux-computer/computer-rules";
import { isObject, optionalBoolean } from "./validation";

const COORDINATE_LIMIT = 10_000;
const SCROLL_LIMIT = 25;

function agentId(value: unknown): string {
  if (!isString(value) || !isComputerAgentId(value)) throw new Error("A valid agent id is required.");
  return value;
}

function coordinate(value: unknown, field: string): number {
  if (!isNumber(value) || !Number.isInteger(value) || value < 0 || value > COORDINATE_LIMIT)
    throw new Error(`${field} must be a screen coordinate.`);
  return value;
}

export function parseLinuxComputerAgent(value: unknown): LinuxComputerAgentInput {
  if (!isObject(value)) throw new Error("Linux computer agent is required.");
  return { agentId: agentId(value.agentId) };
}

export function parseSetLinuxComputerSettings(value: unknown): SetLinuxComputerSettingsInput {
  if (!isObject(value)) throw new Error("Linux computer settings are required.");
  const enabled = optionalBoolean(value.enabled, "enabled");
  const alwaysOn = optionalBoolean(value.alwaysOn, "alwaysOn");
  if (enabled === undefined && alwaysOn === undefined) throw new Error("Pass at least one Linux computer setting.");
  return {
    agentId: agentId(value.agentId),
    ...(enabled === undefined ? {} : { enabled }),
    ...(alwaysOn === undefined ? {} : { alwaysOn }),
  };
}

function parseControl(value: unknown): LinuxComputerControl {
  if (!isObject(value)) throw new Error("Linux computer control is required.");
  switch (value.kind) {
    case "click":
      if (!isOneOf(LINUX_COMPUTER_MOUSE_BUTTONS, value.button) || !isBoolean(value.double))
        throw new Error("Linux computer click is not valid.");
      return {
        kind: "click",
        x: coordinate(value.x, "x"),
        y: coordinate(value.y, "y"),
        button: value.button,
        double: value.double,
      };
    case "type":
      if (!isString(value.text) || value.text.length === 0 || value.text.length > LINUX_COMPUTER_TEXT_LIMIT)
        throw new Error("Linux computer text is not valid.");
      return { kind: "type", text: value.text };
    case "key":
      if (!isString(value.keys) || value.keys.length === 0 || value.keys.length > LINUX_COMPUTER_KEYS_LIMIT)
        throw new Error("Linux computer keys are not valid.");
      return { kind: "key", keys: value.keys };
    case "scroll":
      if (
        !isOneOf(LINUX_COMPUTER_SCROLL_DIRECTIONS, value.direction) ||
        !isNumber(value.amount) ||
        !Number.isInteger(value.amount) ||
        value.amount < 1 ||
        value.amount > SCROLL_LIMIT
      )
        throw new Error("Linux computer scroll is not valid.");
      return {
        kind: "scroll",
        x: coordinate(value.x, "x"),
        y: coordinate(value.y, "y"),
        direction: value.direction,
        amount: value.amount,
      };
    default:
      throw new Error("Linux computer control is not valid.");
  }
}

export function parseLinuxComputerControl(value: unknown): LinuxComputerControlInput {
  if (!isObject(value)) throw new Error("Linux computer control is required.");
  return { agentId: agentId(value.agentId), control: parseControl(value.control) };
}
