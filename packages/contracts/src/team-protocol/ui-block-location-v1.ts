import { isDynamicRecord, isNumber, isString } from "../runtime-values";

export type SharedLocation = {
  latitude: number;
  longitude: number;
  accuracyMeters: number | null;
  capturedAt: string;
};

const SHARED_LOCATION_ACCURACY_LIMIT = 100_000;

const CAPTURED_AT_LIMIT = 64;

function isBoundedNumber(value: unknown, min: number, max: number): value is number {
  return isNumber(value) && Number.isFinite(value) && value >= min && value <= max;
}

export function encodeSharedLocationAnswer(location: SharedLocation): string {
  return JSON.stringify({
    latitude: location.latitude,
    longitude: location.longitude,
    accuracyMeters: location.accuracyMeters,
    capturedAt: location.capturedAt,
  });
}

export function decodeSharedLocationAnswer(text: string): SharedLocation | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (
    !isDynamicRecord(value) ||
    !isBoundedNumber(value.latitude, -90, 90) ||
    !isBoundedNumber(value.longitude, -180, 180) ||
    !(value.accuracyMeters === null || isBoundedNumber(value.accuracyMeters, 0, SHARED_LOCATION_ACCURACY_LIMIT)) ||
    !isString(value.capturedAt) ||
    value.capturedAt.length > CAPTURED_AT_LIMIT ||
    Number.isNaN(Date.parse(value.capturedAt))
  )
    return null;
  return {
    latitude: value.latitude,
    longitude: value.longitude,
    accuracyMeters: value.accuracyMeters,
    capturedAt: value.capturedAt,
  };
}
