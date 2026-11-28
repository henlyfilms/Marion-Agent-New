import type { RemoteTeamHost } from "@openbot/team-client/remote-directory";

export const PERSONAL_HOST_ID = "personal-computer";

export function personalHost(name: string): RemoteTeamHost {
  return {
    hostId: PERSONAL_HOST_ID,
    name,
    logoKey: null,
    devicePublicKey: "",
    membershipId: "owner",
    role: "owner",
  };
}
