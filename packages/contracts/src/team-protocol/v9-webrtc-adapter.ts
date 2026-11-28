import { TEAM_API_ROUTES } from "../team-api-routes";
import { decodeTeamProtocolV8WebRtcHttpResponse } from "./v8-webrtc-adapter";
import { decodeTeamProtocolSupportV9 } from "./v9";
import { decodeTeamProtocolV2Json } from "./webrtc-framing";

export function decodeTeamProtocolV9WebRtcHttpResponse(method: string, path: string, status: number, value: unknown) {
  if (method === "GET" && path === TEAM_API_ROUTES.compatibility && status === 200)
    return decodeTeamProtocolV2Json({ ...decodeTeamProtocolSupportV9(value) });
  return decodeTeamProtocolV8WebRtcHttpResponse(method, path, status, value);
}
