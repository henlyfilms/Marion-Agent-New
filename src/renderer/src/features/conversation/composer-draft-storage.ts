import { rewriteAttachmentReferences } from "@marion/contracts/attachment-references";
import { type DraftAttachment, isAttachmentSummary } from "@marion/contracts/ipc";
import { isDynamicRecord, isString } from "@marion/contracts/runtime-values";
import { createEffect, onCleanup } from "solid-js";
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
  channelDrafts: () => Drafts;
  threadDrafts: () => Drafts;
  editingAgentId: () => string | null;
  editingServerId: () => string | null;
  editingDraftBackup: () => ComposerDraft | null;
  threadQueueEdit: () => { draftKey: string; backup: ComposerDraft } | null;
  unsentTexts: () => Record<string, string[]>;
}

export function readStoredComposerDrafts(): StoredComposerDrafts {
  try {
    return decodeStoredDrafts(JSON.parse(window.localStorage.getItem(COMPOSER_DRAFTS_STORAGE_KEY) ?? "null"));
  } catch {
    return { agents: {}, channels: {}, threads: {} };
  }
}

export function writeComposerDraftsOnChange(owner: ComposerDraftOwner): void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const write = () => {
    clearTimeout(timer);
    timer = undefined;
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
    const stored = { agents, channels: owner.channelDrafts(), threads };
    try {
      window.localStorage.setItem(COMPOSER_DRAFTS_STORAGE_KEY, JSON.stringify(encodeStoredDrafts(stored, true)));
    } catch {
      try {
        window.localStorage.setItem(COMPOSER_DRAFTS_STORAGE_KEY, JSON.stringify(encodeStoredDrafts(stored, false)));
      } catch {}
    }
  };
  createEffect(
    () =>
      [
        owner.drafts(),
        owner.channelDrafts(),
        owner.threadDrafts(),
        owner.editingAgentId(),
        owner.editingDraftBackup(),
        owner.threadQueueEdit(),
        owner.unsentTexts(),
      ] as const,
    () => {
      timer ??= setTimeout(write, WRITE_DELAY_MS);
    },
    { defer: true },
  );
  const flush = () => {
    if (timer !== undefined) write();
  };
  window.addEventListener("pagehide", flush);
  onCleanup(() => {
    window.removeEventListener("pagehide", flush);
    flush();
  });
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
