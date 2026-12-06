import { rewriteAttachmentReferences } from "@marion/contracts/attachment-references";
import { type DraftAttachment, isAttachmentSummary } from "@marion/contracts/ipc";
import { isDynamicRecord, isString } from "@marion/contracts/runtime-values";
import { createEffect, onCleanup, untrack } from "solid-js";
import { EMPTY_DRAFT } from "./composer-draft";
import { composerDraftKey } from "./conversation-keys";
import type { ComposerDraft } from "./conversation-types";

const COMPOSER_DRAFTS_STORAGE_KEY = "marion:composer-drafts";
const WRITE_DELAY_MS = 300;

type Drafts = Record<string, ComposerDraft>;

export interface StoredComposerDrafts {
  agents: Drafts;
  channels: Drafts;
  threads: Drafts;
}

interface ComposerDraftOwner {
  drafts: () => Drafts;
  setDrafts: (update: (current: Drafts) => Drafts) => unknown;
  channelDrafts: () => Drafts;
  setChannelDrafts: (update: (current: Drafts) => Drafts) => unknown;
  threadDrafts: () => Drafts;
  setThreadDrafts: (update: (current: Drafts) => Drafts) => unknown;
  editingAgentId: () => string | null;
  editingServerId: () => string | null;
  editingDraftBackup: () => ComposerDraft | null;
  threadQueueEdit: () => { draftKey: string; backup: ComposerDraft } | null;
  unsentTexts: () => Record<string, string[]>;
}

type DraftGroup = keyof StoredComposerDrafts;
type SerializedDrafts = Record<DraftGroup, Record<string, string>>;

const DRAFT_GROUPS: readonly DraftGroup[] = ["agents", "channels", "threads"];
const NO_DRAFTS: StoredComposerDrafts = { agents: {}, channels: {}, threads: {} };

export function readStoredComposerDrafts(): StoredComposerDrafts {
  try {
    return parseStoredDrafts(window.localStorage.getItem(COMPOSER_DRAFTS_STORAGE_KEY));
  } catch {
    return NO_DRAFTS;
  }
}

function parseStoredDrafts(value: string | null): StoredComposerDrafts {
  try {
    return decodeStoredDrafts(JSON.parse(value ?? "null"));
  } catch {
    return NO_DRAFTS;
  }
}

function serializeGroup<Value>(entries: Record<string, Value>): Record<string, string> {
  return Object.fromEntries(Object.entries(entries).map(([key, value]) => [key, JSON.stringify(value)]));
}

function serializeDrafts(drafts: StoredComposerDrafts): SerializedDrafts {
  const encoded = encodeStoredDrafts(drafts, true);
  return {
    agents: serializeGroup(encoded.agents),
    channels: serializeGroup(encoded.channels),
    threads: serializeGroup(encoded.threads),
  };
}

function changedKeys(next: Record<string, string>, previous: Record<string, string>): string[] {
  return [...new Set([...Object.keys(next), ...Object.keys(previous)])].filter((key) => next[key] !== previous[key]);
}

function mergeComposerDraftChanges(
  stored: StoredComposerDrafts,
  local: StoredComposerDrafts,
  synced: SerializedDrafts,
): StoredComposerDrafts {
  const localSerialized = serializeDrafts(local);
  const merged = { agents: { ...stored.agents }, channels: { ...stored.channels }, threads: { ...stored.threads } };
  for (const group of DRAFT_GROUPS)
    for (const key of changedKeys(localSerialized[group], synced[group])) {
      const draft = local[group][key];
      if (localSerialized[group][key] === undefined || !draft) delete merged[group][key];
      else merged[group][key] = draft;
    }
  return merged;
}

export function writeComposerDraftsOnChange(owner: ComposerDraftOwner): void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const localDrafts = (): StoredComposerDrafts => {
    const agents = { ...owner.drafts() };
    const editAgentId = owner.editingAgentId();
    const editServerId = owner.editingServerId();
    if (editAgentId && editServerId)
      agents[composerDraftKey({ agentId: editAgentId, serverId: editServerId })] =
        owner.editingDraftBackup() ?? EMPTY_DRAFT;
    const threads = { ...owner.threadDrafts() };
    const threadEdit = owner.threadQueueEdit();
    if (threadEdit) threads[threadEdit.draftKey] = threadEdit.backup;
    for (const [key, texts] of Object.entries(owner.unsentTexts())) {
      const draft = agents[key] ?? EMPTY_DRAFT;
      agents[key] = { ...draft, text: [...texts, draft.text].filter((text) => text.trim()).join("\n\n") };
    }
    return { agents, channels: owner.channelDrafts(), threads };
  };
  const heldKeys = (): Record<DraftGroup, ReadonlySet<string>> => {
    const editAgentId = owner.editingAgentId();
    const editServerId = owner.editingServerId();
    const agents = new Set(Object.keys(owner.unsentTexts()));
    if (editAgentId && editServerId) agents.add(composerDraftKey({ agentId: editAgentId, serverId: editServerId }));
    const threadEdit = owner.threadQueueEdit();
    return { agents, channels: new Set(), threads: new Set(threadEdit ? [threadEdit.draftKey] : []) };
  };
  const serializeLocal = () => serializeDrafts(untrack(localDrafts));
  let synced = serializeLocal();
  const write = () => {
    clearTimeout(timer);
    timer = undefined;
    const local = untrack(localDrafts);
    const merged = mergeComposerDraftChanges(readStoredComposerDrafts(), local, synced);
    const save = (withAttachments: boolean) =>
      window.localStorage.setItem(
        COMPOSER_DRAFTS_STORAGE_KEY,
        JSON.stringify(encodeStoredDrafts(merged, withAttachments)),
      );
    try {
      save(true);
    } catch {
      try {
        save(false);
      } catch {}
    }
    synced = serializeDrafts(local);
  };
  const setters: Record<DraftGroup, ComposerDraftOwner["setDrafts"]> = {
    agents: owner.setDrafts,
    channels: owner.setChannelDrafts,
    threads: owner.setThreadDrafts,
  };
  const mergeRemote = (event: StorageEvent) => {
    if (event.key !== COMPOSER_DRAFTS_STORAGE_KEY && event.key !== null) return;
    const remote = event.key === null ? readStoredComposerDrafts() : parseStoredDrafts(event.newValue);
    const remoteSerialized = serializeDrafts(remote);
    const local = serializeLocal();
    const held = untrack(heldKeys);
    for (const group of DRAFT_GROUPS) {
      const updates: Record<string, ComposerDraft | null> = {};
      for (const key of changedKeys(remoteSerialized[group], synced[group])) {
        if (held[group].has(key) || local[group][key] !== synced[group][key]) continue;
        updates[key] = remote[group][key] ?? null;
        const value = remoteSerialized[group][key];
        if (value === undefined) delete synced[group][key];
        else synced[group][key] = value;
      }
      if (Object.keys(updates).length === 0) continue;
      setters[group]((current) => {
        const next = { ...current };
        for (const [key, draft] of Object.entries(updates)) {
          const uploading = current[key]?.attachments.filter((attachment) => !isAttachmentSummary(attachment)) ?? [];
          const replyToMessageId = current[key]?.replyToMessageId ?? null;
          if (draft) next[key] = { ...draft, attachments: [...draft.attachments, ...uploading], replyToMessageId };
          else if (uploading.length > 0) next[key] = { text: "", attachments: uploading, replyToMessageId };
          else delete next[key];
        }
        return next;
      });
    }
  };
  createEffect(
    () => serializeDrafts(localDrafts()),
    (local) => {
      const cleared = DRAFT_GROUPS.some((group) =>
        Object.keys(synced[group]).some((key) => local[group][key] === undefined),
      );
      if (cleared) write();
      else timer ??= setTimeout(write, WRITE_DELAY_MS);
    },
    { defer: true },
  );
  const flush = () => {
    if (timer !== undefined) write();
  };
  window.addEventListener("pagehide", flush);
  window.addEventListener("storage", mergeRemote);
  onCleanup(() => {
    window.removeEventListener("pagehide", flush);
    window.removeEventListener("storage", mergeRemote);
    flush();
  });
}

function isAgentDraftKey(key: string, agentKey: string): boolean {
  return key === agentKey || key.startsWith(`${agentKey}\0`);
}

export function withoutAgentDrafts(drafts: Drafts, agentKey: string): Drafts {
  if (!Object.keys(drafts).some((key) => isAgentDraftKey(key, agentKey))) return drafts;
  return Object.fromEntries(Object.entries(drafts).filter(([key]) => !isAgentDraftKey(key, agentKey)));
}

export function forgetStoredAgentDrafts(agentKey: string): void {
  const stored = readStoredComposerDrafts();
  const next = {
    agents: withoutAgentDrafts(stored.agents, agentKey),
    channels: stored.channels,
    threads: withoutAgentDrafts(stored.threads, agentKey),
  };
  if (next.agents === stored.agents && next.threads === stored.threads) return;
  try {
    window.localStorage.setItem(COMPOSER_DRAFTS_STORAGE_KEY, JSON.stringify(encodeStoredDrafts(next, true)));
  } catch {}
}

export function encodeStoredDrafts(drafts: StoredComposerDrafts, withAttachments: boolean) {
  return {
    agents: storableDrafts(drafts.agents, withAttachments),
    channels: storableDrafts(drafts.channels, withAttachments),
    threads: storableThreadDrafts(drafts.threads, withAttachments),
  };
}

interface StorableDraft {
  text: string;
  attachments?: DraftAttachment[];
}

function storableDraft(draft: ComposerDraft, withAttachments: boolean): StorableDraft | null {
  const attachments = withAttachments ? draft.attachments.filter(isAttachmentSummary) : [];
  const kept = new Set(attachments.map((attachment) => attachment.id));
  const text = rewriteAttachmentReferences(draft.text, (reference) =>
    kept.has(reference.attachmentId) ? { attachmentId: reference.attachmentId, name: reference.name } : null,
  );
  if (!text.trim() && attachments.length === 0) return null;
  return attachments.length > 0 ? { text, attachments } : { text };
}

function storableDrafts(drafts: Drafts, withAttachments: boolean): Record<string, StorableDraft> {
  return Object.fromEntries(
    Object.entries(drafts).flatMap(([key, draft]) => {
      const stored = storableDraft(draft, withAttachments);
      return stored ? [[key, stored]] : [];
    }),
  );
}

function storableThreadDrafts(drafts: Drafts, withAttachments: boolean): Record<string, string | StorableDraft> {
  return Object.fromEntries(
    Object.entries(storableDrafts(drafts, withAttachments)).map(([key, draft]) => [
      key,
      draft.attachments ? draft : draft.text,
    ]),
  );
}

export function decodeStoredDrafts(value: unknown): StoredComposerDrafts {
  return isDynamicRecord(value)
    ? {
        agents: decodeDrafts(value.agents),
        channels: decodeDrafts(value.channels),
        threads: decodeDrafts(value.threads),
      }
    : { agents: {}, channels: {}, threads: {} };
}

function decodeDraft(value: unknown): ComposerDraft | null {
  if (isString(value)) return { text: value, attachments: [], replyToMessageId: null };
  if (!isDynamicRecord(value) || !isString(value.text)) return null;
  const attachments = Array.isArray(value.attachments) ? value.attachments.filter(isAttachmentSummary) : [];
  const kept = new Set(attachments.map((attachment) => attachment.id));
  const text = rewriteAttachmentReferences(value.text, (reference) =>
    kept.has(reference.attachmentId) ? { attachmentId: reference.attachmentId, name: reference.name } : null,
  );
  return { text, attachments, replyToMessageId: null };
}

function decodeDrafts(value: unknown): Drafts {
  if (!isDynamicRecord(value)) return {};
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, draft]) => {
      const decoded = decodeDraft(draft);
      return decoded ? [[key, decoded]] : [];
    }),
  );
}

export function storedDraftAttachments(drafts: StoredComposerDrafts): DraftAttachment[] {
  const seen = new Map<string, DraftAttachment>();
  for (const group of [drafts.agents, drafts.channels, drafts.threads])
    for (const draft of Object.values(group))
      for (const attachment of draft.attachments) seen.set(attachment.id, attachment);
  return [...seen.values()];
}

export function withoutDraftAttachments(drafts: Drafts, missing: ReadonlySet<string>): Drafts {
  let changed = false;
  const next = Object.fromEntries(
    Object.entries(drafts).map(([key, draft]) => {
      if (!draft.attachments.some((attachment) => missing.has(attachment.id))) return [key, draft];
      changed = true;
      return [
        key,
        {
          ...draft,
          attachments: draft.attachments.filter((attachment) => !missing.has(attachment.id)),
          text: rewriteAttachmentReferences(draft.text, (reference) =>
            missing.has(reference.attachmentId) ? null : { attachmentId: reference.attachmentId, name: reference.name },
          ),
        },
      ];
    }),
  );
  return changed ? next : drafts;
}
