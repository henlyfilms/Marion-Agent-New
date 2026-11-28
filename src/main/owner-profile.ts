import { EventEmitter } from "node:events";
import {
  type AvatarColor,
  type AvatarImageInput,
  isAvatarColor,
  LOCAL_OWNER_ID,
  type OwnerProfile,
} from "@openbot/contracts/ipc";
import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { Effect } from "effect";
import { PreferenceStore } from "./preference-file";

interface StoredOwnerProfile {
  name: string | null;
  avatarUrl: string | null;
  chatColor: AvatarColor | null;
}

const EMPTY_PROFILE: StoredOwnerProfile = { name: null, avatarUrl: null, chatColor: null };

function decodeOwnerProfile(value: unknown): StoredOwnerProfile | null {
  if (!isDynamicRecord(value) || value.version !== 1) return null;
  const { name, avatarUrl, chatColor } = value;
  return {
    name: isString(name) ? name : null,
    avatarUrl: isString(avatarUrl) && avatarUrl.startsWith("data:image/") ? avatarUrl : null,
    chatColor: isAvatarColor(chatColor) ? chatColor : null,
  };
}

export class OwnerProfileStore extends EventEmitter<{ changed: [profile: OwnerProfile] }> {
  readonly #store: PreferenceStore<StoredOwnerProfile>;

  constructor(path: string) {
    super();
    this.#store = new PreferenceStore({ path, defaultValue: EMPTY_PROFILE, decode: decodeOwnerProfile });
  }

  load() {
    return this.#store.load();
  }

  get(): OwnerProfile {
    return { id: LOCAL_OWNER_ID, ...this.#store.get() };
  }

  updateName(name: string) {
    const trimmed = name.trim();
    return this.#change((current) => ({ ...current, name: trimmed || null }));
  }

  updateAvatar(image: AvatarImageInput | null) {
    const avatarUrl = image ? `data:${image.mimeType};base64,${Buffer.from(image.bytes).toString("base64")}` : null;
    return this.#change((current) => ({ ...current, avatarUrl }));
  }

  updateChatColor(chatColor: AvatarColor | null) {
    return this.#change((current) => ({ ...current, chatColor }));
  }

  #change(change: (current: StoredOwnerProfile) => StoredOwnerProfile) {
    return this.#store.update(change).pipe(
      Effect.map(() => {
        const profile = this.get();
        this.emit("changed", profile);
        return profile;
      }),
    );
  }
}
