import { decodeTeamProtocolV2Json, type TeamProtocolV2Json } from "./webrtc-framing";

export function teamWebRtcRemoteViewerResponse(value: unknown): TeamProtocolV2Json {
  return wireJson(value === undefined ? null : value);
}

export function isTeamWebRtcRemoteViewerRoute(path: string): boolean {
  return /^\/v1\/remote-screen\/sessions\/[A-Za-z0-9-]+\/(?:viewer|authorize|viewer-state|moonlight(?:\/.*)?)$/u.test(
    new URL(path, "http://openbot.invalid").pathname,
  );
}

function wireJson(value: unknown): TeamProtocolV2Json {
  const encoded = JSON.stringify(value);
  if (encoded === undefined) throw new Error("The Team protocol value is not serializable.");
  return decodeTeamProtocolV2Json(JSON.parse(encoded));
}
