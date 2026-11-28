import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import type { AvatarImageInput, OwnerProfile } from "@openbot/contracts/ipc";
import { normalizeAccountName, validateProfileName } from "@openbot/contracts/validation";
import { createEffect, createMemo, createStore, untrack } from "solid-js";
import { normalizeAvatarFile } from "../../../avatar-image";
import { currentText } from "../../../text";

interface ProfileStoreProps {
  open: boolean;
  account: OwnerProfile;
  onUpdateAccountName: (name: string) => Promise<void>;
  onUpdateAccountAvatar: (image: AvatarImageInput | null) => Promise<void>;
  processAvatarFile?: (file: File) => Promise<AvatarImageInput>;
}

interface ProfileNameEdit {
  busy: boolean;
  name: string;
  saveError: string | null;
  savedName: string;
  touched: boolean;
}

interface AvatarUpload {
  busy: boolean;
  error: string | null;
}

interface SettingsProfilePanels {
  avatar: AvatarUpload;
  profile: ProfileNameEdit;
}

export function createSettingsProfileStore(props: ProfileStoreProps) {
  const [panels, setPanels] = createStore<SettingsProfilePanels>({
    avatar: { busy: false, error: null },
    profile: { busy: false, name: "", saveError: null, savedName: "", touched: false },
  });
  let nameInput: HTMLInputElement | undefined;

  const accountName = () => props.account.name?.trim() || "";

  createEffect(
    () => props.account.name,
    () => {
      const name = untrack(accountName);
      setPanels((state) => {
        state.profile.savedName = normalizeAccountName(name);
        state.profile.name = name;
        state.profile.touched = false;
        state.profile.saveError = null;
      });
    },
  );

  const nameValidation = createMemo(() => validateProfileName(panels.profile.name));
  const normalizedName = () => nameValidation().name;
  const nameError = () => {
    const { t } = currentText();
    switch (nameValidation().error) {
      case "unsafe":
        return t("settings.profile.name.unsafe");
      case "required":
        return t("settings.profile.name.required");
      case "too-short":
        return t("settings.profile.name.tooShort", { limit: INPUT_LIMITS.profileNameMin });
      case "too-long":
        return t("settings.profile.name.tooLong", { limit: INPUT_LIMITS.profileName });
      case null:
        return null;
    }
  };
  const visibleNameError = () => panels.profile.saveError ?? (panels.profile.touched ? nameError() : null);
  const nameDirty = () => normalizedName() !== panels.profile.savedName;

  async function updateAvatar(image: AvatarImageInput | null): Promise<void> {
    if (panels.avatar.busy) return;
    setPanels((state) => {
      state.avatar.busy = true;
      state.avatar.error = null;
    });
    try {
      await props.onUpdateAccountAvatar(image);
    } catch (error) {
      setPanels((state) => {
        const text = currentText();
        state.avatar.error = text.errorMessage(error, text.t("settings.profile.photo.updateFailed"));
      });
    } finally {
      setPanels((state) => {
        state.avatar.busy = false;
      });
    }
  }

  function updateName(value: string): void {
    setPanels((state) => {
      state.profile.name = value;
      state.profile.saveError = null;
      if (!validateProfileName(value).error) state.profile.touched = false;
    });
  }

  function markTouchedIfDirty(): void {
    if (!nameDirty()) return;
    setPanels((state) => {
      state.profile.touched = true;
    });
  }

  function resetName(): void {
    setPanels((state) => {
      state.profile.name = state.profile.savedName;
      state.profile.touched = false;
      state.profile.saveError = null;
    });
  }

  async function saveName(): Promise<void> {
    if (panels.profile.busy) return;
    setPanels((state) => {
      state.profile.touched = true;
      state.profile.saveError = null;
    });
    if (nameError()) {
      queueMicrotask(() => nameInput?.focus({ preventScroll: true }));
      return;
    }
    if (!nameDirty()) return;
    const name = normalizedName();
    setPanels((state) => {
      state.profile.busy = true;
    });
    try {
      await props.onUpdateAccountName(name);
      setPanels((state) => {
        state.profile.savedName = name;
        state.profile.name = name;
        state.profile.touched = false;
      });
    } catch (error) {
      setPanels((state) => {
        const text = currentText();
        state.profile.saveError = text.errorMessage(error, text.t("settings.profile.name.saveFailed"));
      });
      queueMicrotask(() => nameInput?.focus({ preventScroll: true }));
    } finally {
      setPanels((state) => {
        state.profile.busy = false;
      });
    }
  }

  function processAvatarFile(file: File): Promise<AvatarImageInput> {
    return (props.processAvatarFile ?? normalizeAvatarFile)(file);
  }

  function clearAvatarError(): void {
    setPanels((state) => {
      state.avatar.error = null;
    });
  }

  function registerNameInput(element: HTMLInputElement): void {
    nameInput = element;
  }

  return {
    clearAvatarError,
    markTouchedIfDirty,
    nameDirty,
    processAvatarFile,
    registerNameInput,
    resetName,
    saveName,
    state: panels,
    updateAvatar,
    updateName,
    visibleNameError,
  };
}

export type SettingsProfileStore = ReturnType<typeof createSettingsProfileStore>;
