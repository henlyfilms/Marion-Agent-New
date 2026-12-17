import {
  type GatewayPlace,
  type GatewayTestResult,
  type GatewayView,
  isGatewayPlace,
  isGatewayTestResult,
  isGatewayView,
} from "@marion/contracts/ipc";

export function decodeGatewayViews(value: unknown): GatewayView[] {
  if (!Array.isArray(value) || !value.every(isGatewayView)) throw new Error("Invalid messaging connections.");
  return value;
}

export function decodeGatewayTestResult(value: unknown): GatewayTestResult {
  if (!isGatewayTestResult(value)) throw new Error("Invalid messaging connection test.");
  return value;
}

export function decodeGatewayPlaces(value: unknown): GatewayPlace[] {
  if (!Array.isArray(value) || !value.every(isGatewayPlace)) throw new Error("Invalid messaging places.");
  return value;
}
