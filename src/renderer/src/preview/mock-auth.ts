import { LOCAL_OWNER_ID, type OpenBotDesktopApi, type OwnerProfile } from "@openbot/contracts/ipc";
import { clone, type Listener, type MockRuntime } from "./mock-support";

export interface MockAuthOptions {
  owner?: OwnerProfile;
}

export function createMockAuth(options: MockAuthOptions, { emit }: MockRuntime) {
  let owner = clone<OwnerProfile>(
    options.owner ?? { id: LOCAL_OWNER_ID, name: "Norbert", avatarUrl: null, chatColor: null },
  );
  const listeners = new Set<Listener<OwnerProfile>>();
  function update(next: OwnerProfile): OwnerProfile {
    owner = clone(next);
    emit(listeners, owner);
    return clone(owner);
  }

  const profile: OpenBotDesktopApi["profile"] = {
    get: async () => clone(owner),
    updateName: async (name) => update({ ...owner, name }),
    updateAvatar: async (image) =>
      update({
        ...owner,
        avatarUrl: image
          ? `data:${image.mimeType};base64,${btoa(Array.from(image.bytes, (byte) => String.fromCharCode(byte)).join(""))}`
          : null,
      }),
    updateChatColor: async (chatColor) => update({ ...owner, chatColor }),
    onChanged: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };

  return {
    profile,
    dispose: () => listeners.clear(),
  };
}
