import { createHash } from "node:crypto";
import { IPC_ENDPOINTS, isModelDefaultProvider } from "@marion/contracts/ipc";
import type { PhoneValue } from "@marion/contracts/phone-wire";
import { isDynamicRecord, isString } from "@marion/contracts/runtime-values";
import { createMarionLogger, toLogValue } from "@marion/logging";
import { runCauseEffect } from "../../backend/effect-boundary";
import { PreferenceStore } from "../preference-file";

const logger = createMarionLogger("shared-settings");

export const SHARED_SETTINGS_FILE = "marion-shared-settings-v1.json";

const { app, profile } = IPC_ENDPOINTS;

export type SettingsCall = (channel: string, payload: PhoneValue) => Promise<PhoneValue>;

interface SharedValue {
  key: string;
  read: (call: SettingsCall) => Promise<PhoneValue>;
  write: (call: SettingsCall, value: PhoneValue) => Promise<unknown>;
  both?: (here: PhoneValue, there: PhoneValue) => PhoneValue;
}

interface SharedItem {
  id: string;
  locked: boolean;
  storedId: string;
}

interface SharedList {
  key: string;
  read: (call: SettingsCall) => Promise<SharedItem[]>;
  add: (call: SettingsCall, item: SharedItem) => Promise<unknown>;
  remove: (call: SettingsCall, item: SharedItem) => Promise<unknown>;
}

function record(value: PhoneValue): Record<string, PhoneValue> {
  if (!isDynamicRecord(value)) throw new Error("A setting has a form that is not known.");
  return value;
}

function fields(channel: string, names: readonly string[]): SharedValue["read"] {
  return async (call) => {
    const value = record(await call(channel, null));
    return Object.fromEntries(names.map((name) => [name, value[name] ?? null]));
  };
}

function preference(key: string, get: string, set: string, names: readonly string[]): SharedValue {
  return { key, read: fields(get, names), write: (call, value) => call(set, value) };
}

function profileField(name: string, set: string, payload: (value: PhoneValue) => PhoneValue): SharedValue {
  return {
    key: `profile-${name}`,
    read: async (call) => record(await call(profile.get.channel, null))[name] ?? null,
    write: (call, value) => call(set, payload(value)),
  };
}

function avatarBytes(value: PhoneValue): PhoneValue {
  const [, mimeType, data] = isString(value) ? (/^data:([^;]+);base64,(.*)$/su.exec(value) ?? []) : [];
  return mimeType && data ? { mimeType, bytes: new Uint8Array(Buffer.from(data, "base64")) } : null;
}

const VALUES: readonly SharedValue[] = [
  profileField("name", profile.updateName.channel, (value) => value ?? ""),
  profileField("avatarUrl", profile.updateAvatar.channel, avatarBytes),
  profileField("chatColor", profile.updateChatColor.channel, (value) => value),
  preference("language", app.getAppLanguagePreference.channel, app.setAppLanguagePreference.channel, ["language"]),
  preference("logo-color", app.getAppLogoColorPreference.channel, app.setAppLogoColorPreference.channel, ["color"]),
  preference("appearance", app.getAppAppearancePreference.channel, app.setAppAppearancePreference.channel, [
    "appearance",
    "palette",
    "chatBackgroundLight",
    "chatBackgroundDark",
    "interfaceFont",
    "codeFont",
  ]),
  preference("model-defaults", app.getModelDefaults.channel, app.setModelDefaults.channel, [
    "provider",
    "providers",
    "quotaFallback",
  ]),
  {
    ...preference("full-access", app.getFullAccessPreference.channel, app.setFullAccessPreference.channel, ["enabled"]),
    both: (here, there) => ({ enabled: record(here).enabled === true && record(there).enabled === true }),
  },
];

const LISTS: readonly SharedList[] = [
  {
    key: "universal-memories",
    read: async (call) => {
      const { memories } = record(await call(app.getUniversalMemories.channel, null));
      return (Array.isArray(memories) ? memories : []).flatMap((memory) =>
        isDynamicRecord(memory) && isString(memory.id) && isString(memory.text)
          ? [{ id: memory.text, locked: memory.locked === true, storedId: memory.id }]
          : [],
      );
    },
    add: async (call, { id, locked }) => {
      const { memories } = record(await call(app.changeUniversalMemories.channel, { action: "add", text: id }));
      if (!locked || !Array.isArray(memories)) return;
      const added = memories.find((memory) => isDynamicRecord(memory) && memory.text === id);
      if (isDynamicRecord(added) && isString(added.id))
        await call(app.changeUniversalMemories.channel, { action: "update", id: added.id, locked: true });
    },
    remove: (call, { storedId }) => call(app.changeUniversalMemories.channel, { action: "delete", id: storedId }),
  },
  {
    key: "universal-skills",
    read: async (call) => {
      const { skillIds } = record(await call(app.getUniversalSkills.channel, null));
      return (Array.isArray(skillIds) ? skillIds : [])
        .filter(isString)
        .map((id) => ({ id, locked: false, storedId: id }));
    },
    add: (call, { id }) => call(app.setUniversalSkill.channel, { skillId: id, universal: true }),
    remove: (call, { id }) => call(app.setUniversalSkill.channel, { skillId: id, universal: false }),
  },
];

const CHANGE_EVENTS: ReadonlySet<string> = new Set([
  profile.changed.channel,
  app.appLanguagePreference.channel,
  app.appLogoColorPreference.channel,
  app.appAppearancePreference.channel,
  app.modelDefaults.channel,
  app.fullAccessPreference.channel,
  app.universalMemories.channel,
  app.universalSkills.channel,
]);

export function changesSharedSettings(channel: string): boolean {
  return CHANGE_EVENTS.has(channel);
}

type SeenSettings = Record<string, string | string[]>;

interface StoredSharedSettings {
  version: 1;
  computers: Record<string, SeenSettings>;
}

function decodeSeen(value: unknown): SeenSettings {
  if (!isDynamicRecord(value)) return {};
  const seen: SeenSettings = {};
  for (const [key, entry] of Object.entries(value)) {
    if (isString(entry)) seen[key] = entry;
    else if (Array.isArray(entry)) seen[key] = entry.filter(isString);
  }
  return seen;
}

function decodeStored(value: unknown): StoredSharedSettings | null {
  if (!isDynamicRecord(value) || value.version !== 1 || !isDynamicRecord(value.computers)) return null;
  return {
    version: 1,
    computers: Object.fromEntries(Object.entries(value.computers).map(([id, seen]) => [id, decodeSeen(seen)])),
  };
}

function sorted(value: PhoneValue): PhoneValue {
  if (Array.isArray(value)) return value.map(sorted);
  if (!isDynamicRecord(value)) return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, sorted(value[key])]),
  );
}

function markOf(value: PhoneValue): string {
  return createHash("sha256")
    .update(JSON.stringify(sorted(value) ?? null))
    .digest("hex");
}

async function shareValue(
  shared: SharedValue,
  here: SettingsCall,
  there: SettingsCall,
  seen: string | string[] | undefined,
): Promise<string> {
  const [mine, theirs] = await Promise.all([shared.read(here), shared.read(there)]);
  const [mineMark, theirsMark] = [markOf(mine), markOf(theirs)];
  if (mineMark === theirsMark) return mineMark;
  const changedHere = mineMark !== seen;
  const changedThere = theirsMark !== seen;
  const wanted =
    seen === undefined
      ? mine
      : changedHere && changedThere
        ? (shared.both?.(mine, theirs) ?? mine)
        : changedHere
          ? mine
          : theirs;
  const wantedMark = markOf(wanted);
  if (wantedMark !== theirsMark) await shared.write(there, wanted);
  if (wantedMark !== mineMark) await shared.write(here, wanted);
  return wantedMark;
}

async function shareList(
  shared: SharedList,
  here: SettingsCall,
  there: SettingsCall,
  seen: string | string[] | undefined,
): Promise<string[]> {
  const [mine, theirs] = await Promise.all([shared.read(here), shared.read(there)]);
  const listLost = Array.isArray(seen) && seen.length > 1 && (mine.length === 0 || theirs.length === 0);
  const known = new Set(Array.isArray(seen) && !listLost ? seen : []);
  const inBoth = new Set(mine.filter(({ id }) => theirs.some((other) => other.id === id)).map(({ id }) => id));
  const settle = async (item: SharedItem, own: SettingsCall, other: SettingsCall) => {
    if (inBoth.has(item.id)) return;
    try {
      if (known.has(item.id)) {
        await shared.remove(own, item);
        return;
      }
      await shared.add(other, item);
      inBoth.add(item.id);
    } catch (error) {
      logger.warn("An entry of a shared list could not be shared.", {
        key: shared.key,
        error: toLogValue(error),
      });
      if (known.has(item.id)) inBoth.add(item.id);
    }
  };
  for (const item of mine) await settle(item, here, there);
  for (const item of theirs) await settle(item, there, here);
  return [...inBoth];
}

async function isSetUp(call: SettingsCall): Promise<boolean> {
  return record(await call(app.getSetupState.channel, null)).completed === true;
}

async function finishSetup(here: SettingsCall, there: SettingsCall): Promise<void> {
  const own = record(await here(app.getSetupState.channel, null));
  if (own.completed !== true) return;
  const defaults = record(await here(app.getModelDefaults.channel, null));
  await there(
    app.saveSetup.channel,
    isModelDefaultProvider(own.preferredProvider)
      ? { preferredProvider: own.preferredProvider, preferredModel: own.preferredModel ?? null }
      : { preferredProvider: defaults.provider, preferredModel: null },
  );
}

export class SharedSettings {
  readonly #here: SettingsCall;
  readonly #store: PreferenceStore<StoredSharedSettings>;
  readonly #sharing = new Map<string, { again: boolean }>();

  constructor(path: string, here: SettingsCall) {
    this.#here = here;
    this.#store = new PreferenceStore({ path, defaultValue: { version: 1, computers: {} }, decode: decodeStored });
  }

  load(): Promise<void> {
    return runCauseEffect(this.#store.load());
  }

  async share(computerId: string, there: SettingsCall): Promise<void> {
    const current = this.#sharing.get(computerId);
    if (current) {
      current.again = true;
      return;
    }
    const work = { again: false };
    this.#sharing.set(computerId, work);
    try {
      do {
        work.again = false;
        await this.#share(computerId, there);
      } while (work.again);
    } finally {
      this.#sharing.delete(computerId);
    }
  }

  async forget(computerId: string): Promise<void> {
    await this.#save(({ [computerId]: _gone, ...computers }) => computers);
  }

  async #share(computerId: string, there: SettingsCall): Promise<void> {
    const setUp = await isSetUp(there);
    const before = setUp ? (this.#store.get().computers[computerId] ?? {}) : {};
    const seen: SeenSettings = { ...before };
    const attempt = async (key: string, work: () => Promise<string | string[]>) => {
      try {
        seen[key] = await work();
      } catch (error) {
        logger.warn("A setting could not be shared with another computer.", { key, error: toLogValue(error) });
      }
    };
    for (const shared of VALUES)
      await attempt(shared.key, () => shareValue(shared, this.#here, there, before[shared.key]));
    for (const shared of LISTS)
      await attempt(shared.key, () => shareList(shared, this.#here, there, before[shared.key]));
    if (!setUp) await finishSetup(this.#here, there);
    if (JSON.stringify(seen) !== JSON.stringify(before))
      await this.#save((computers) => ({ ...computers, [computerId]: seen }));
  }

  async #save(change: (computers: StoredSharedSettings["computers"]) => StoredSharedSettings["computers"]) {
    await runCauseEffect(this.#store.update((stored) => ({ ...stored, computers: change(stored.computers) })));
  }
}
