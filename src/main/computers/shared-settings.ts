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

type SeenSetting = string | string[] | undefined;

interface SharedValue {
  key: string;
  read: (call: SettingsCall) => Promise<PhoneValue>;
  write: (call: SettingsCall, value: PhoneValue) => Promise<unknown>;
  wanted?: (here: PhoneValue, there: PhoneValue, seen: SeenSetting) => PhoneValue;
}

interface SharedItem {
  id: string;
  locked: boolean;
  storedId: string;
}

interface SharedList {
  changed: string;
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
    wanted: (here, there, seen) => {
      const turnedOffThere = seen === markOf({ enabled: true }) && record(there).enabled !== true;
      return { enabled: record(here).enabled === true && !turnedOffThere };
    },
  },
];

const LISTS: readonly SharedList[] = [
  {
    key: "universal-memories",
    changed: app.universalMemories.channel,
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
    changed: app.universalSkills.channel,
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

const MAC_DECIDES: ReadonlySet<string> = new Set([
  app.fullAccessPreference.channel,
  app.universalMemories.channel,
  app.universalSkills.channel,
]);

export function sharedFromTheMac(channel: string): boolean {
  return MAC_DECIDES.has(channel);
}

const CHANGE_EVENTS: ReadonlySet<string> = new Set([
  profile.changed.channel,
  app.appLanguagePreference.channel,
  app.appLogoColorPreference.channel,
  app.appAppearancePreference.channel,
  app.modelDefaults.channel,
  ...MAC_DECIDES,
]);

export function changesSharedSettings(channel: string): boolean {
  return CHANGE_EVENTS.has(channel);
}

type SeenSettings = Record<string, string | string[]>;

interface StoredSharedSettings {
  version: 1;
  computers: Record<string, SeenSettings>;
  emptied: string[];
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
    emptied: Array.isArray(value.emptied) ? value.emptied.filter(isString) : [],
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

function lastChanged(here: PhoneValue, there: PhoneValue, seen: SeenSetting): PhoneValue {
  return seen !== undefined && markOf(here) === seen ? there : here;
}

async function shareValue(
  shared: SharedValue,
  here: SettingsCall,
  there: SettingsCall,
  seen: SeenSetting,
): Promise<string> {
  const [mine, theirs] = await Promise.all([shared.read(here), shared.read(there)]);
  const wanted = (shared.wanted ?? lastChanged)(mine, theirs, seen);
  const wantedMark = markOf(wanted);
  if (wantedMark !== markOf(theirs)) await shared.write(there, wanted);
  if (wantedMark !== markOf(mine)) await shared.write(here, wanted);
  return wantedMark;
}

async function shareList(
  shared: SharedList,
  here: SettingsCall,
  there: SettingsCall,
  seen: SeenSetting,
  emptied: boolean,
): Promise<string[]> {
  const [mine, theirs] = await Promise.all([shared.read(here), shared.read(there)]);
  const known = new Set(Array.isArray(seen) ? seen : []);
  const lostHere = mine.length === 0 && known.size > 1 && !emptied;
  const inBoth = new Set<string>();
  const change = async (item: SharedItem, work: () => Promise<unknown>, done: boolean) => {
    try {
      await work();
      if (done) inBoth.add(item.id);
    } catch (error) {
      logger.warn("An entry of a shared list could not be shared.", { key: shared.key, error: toLogValue(error) });
      if (known.has(item.id)) inBoth.add(item.id);
    }
  };
  for (const item of mine) {
    if (theirs.some(({ id }) => id === item.id)) inBoth.add(item.id);
    else await change(item, () => shared.add(there, item), true);
  }
  for (const item of theirs) {
    if (inBoth.has(item.id) || !known.has(item.id)) continue;
    if (lostHere) await change(item, () => shared.add(here, item), true);
    else await change(item, () => shared.remove(there, item), false);
  }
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
    this.#store = new PreferenceStore({
      path,
      defaultValue: { version: 1, computers: {}, emptied: [] },
      decode: decodeStored,
    });
  }

  load(): Promise<void> {
    return runCauseEffect(this.#store.load());
  }

  async changedHere(channel: string): Promise<void> {
    const list = LISTS.find(({ changed }) => changed === channel);
    if (!list || Object.keys(this.#store.get().computers).length === 0) return;
    const { key } = list;
    const empty = (await list.read(this.#here)).length === 0;
    if (empty === this.#store.get().emptied.includes(key)) return;
    await runCauseEffect(
      this.#store.update((stored) => ({
        ...stored,
        emptied: [...stored.emptied.filter((other) => other !== key), ...(empty ? [key] : [])],
      })),
    );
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
      await attempt(shared.key, () =>
        shareList(shared, this.#here, there, before[shared.key], this.#store.get().emptied.includes(shared.key)),
      );
    if (!setUp) await finishSetup(this.#here, there);
    if (JSON.stringify(seen) !== JSON.stringify(before))
      await this.#save((computers) => ({ ...computers, [computerId]: seen }));
  }

  async #save(change: (computers: StoredSharedSettings["computers"]) => StoredSharedSettings["computers"]) {
    await runCauseEffect(this.#store.update((stored) => ({ ...stored, computers: change(stored.computers) })));
  }
}
