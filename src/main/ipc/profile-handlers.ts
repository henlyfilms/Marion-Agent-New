import { runCauseEffect } from "../../backend/effect-boundary";
import type { OwnerProfileStore } from "../owner-profile";
import { parseChatColor, parseProfileName } from "./app-inputs";
import { parseAvatarImage } from "./avatar-inputs";
import { handler, type IpcGroupHandlers, payloadHandler } from "./define-ipc-group";

export interface ProfileIpcDependencies {
  profile: OwnerProfileStore;
}

export function profileIpcHandlers({ profile }: ProfileIpcDependencies): Pick<IpcGroupHandlers, "profile"> {
  return {
    profile: {
      get: handler(() => profile.get()),
      updateName: payloadHandler(parseProfileName, (name) => runCauseEffect(profile.updateName(name))),
      updateAvatar: payloadHandler(parseAvatarImage, (image) => runCauseEffect(profile.updateAvatar(image))),
      updateChatColor: payloadHandler(parseChatColor, (chatColor) =>
        runCauseEffect(profile.updateChatColor(chatColor)),
      ),
    },
  };
}
