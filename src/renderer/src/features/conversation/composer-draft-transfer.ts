import { attachmentReferences } from "@marion/contracts/attachment-references";
import { EMPTY_DRAFT } from "./composer-draft";
import type { ComposerDraft } from "./conversation-types";

export type DraftTransferMode = "prompt-and-files" | "files-only";

export interface DraftTransferResult {
  drafts: Record<string, ComposerDraft>;
  movedText: boolean;
  movedAttachments: number;
  skippedAttachments: number;
}

function stripMovedReferences(text: string, movedIds: Set<string>): string {
  for (const reference of attachmentReferences(text).reverse()) {
    if (!movedIds.has(reference.attachmentId)) continue;
    const betweenWords =
      reference.start > 1 &&
      /\S /u.test(text.slice(reference.start - 2, reference.start)) &&
      /^ \S/u.test(text.slice(reference.end, reference.end + 2));
    text = text.slice(0, reference.start) + text.slice(reference.end + Number(betweenWords));
  }
  return text;
}

export function transferComposerDraft(
  drafts: Record<string, ComposerDraft>,
  input: {
    sourceKey: string;
    targetKey: string;
    mode: DraftTransferMode;
    /** Optional cap on the target draft's file count. Chat drafts have no count cap by default. */
    maxAttachments?: number;
  },
): DraftTransferResult {
  const { sourceKey, targetKey, mode, maxAttachments = Number.POSITIVE_INFINITY } = input;
  if (sourceKey === targetKey) {
    return { drafts, movedText: false, movedAttachments: 0, skippedAttachments: 0 };
  }

  const source = drafts[sourceKey] ?? EMPTY_DRAFT;
  const target = drafts[targetKey] ?? EMPTY_DRAFT;

  const hasSourceText = source.text.trim().length > 0;
  const hasSourceFiles = source.attachments.length > 0;

  if (mode === "files-only" && !hasSourceFiles) {
    return { drafts, movedText: false, movedAttachments: 0, skippedAttachments: 0 };
  }
  if (mode === "prompt-and-files" && !hasSourceText && !hasSourceFiles) {
    return { drafts, movedText: false, movedAttachments: 0, skippedAttachments: 0 };
  }

  const targetIds = new Set(target.attachments.map((attachment) => attachment.id));
  const remainingCapacity = Math.max(0, maxAttachments - target.attachments.length);
  const toMove = [];
  const keptInSource = [];
  const movedIds = new Set<string>();

  for (const attachment of source.attachments) {
    if (targetIds.has(attachment.id)) {
      movedIds.add(attachment.id);
      continue;
    }
    if (toMove.length < remainingCapacity) {
      toMove.push(attachment);
      targetIds.add(attachment.id);
      movedIds.add(attachment.id);
    } else {
      keptInSource.push(attachment);
    }
  }

  const nextTargetAttachments = [...target.attachments, ...toMove];
  const movedAttachments = toMove.length;
  const skippedAttachments = keptInSource.length;

  let nextSourceText = source.text;
  let nextTargetText = target.text;
  let movedText = false;

  if (mode === "prompt-and-files") {
    if (hasSourceText) {
      const skippedIds = new Set(keptInSource.map(({ id }) => id));
      const skipped = attachmentReferences(source.text).filter(({ attachmentId }) => skippedIds.has(attachmentId));
      let transferred = source.text;
      for (const { start, end, name } of [...skipped].reverse()) {
        transferred = transferred.slice(0, start) + name + transferred.slice(end);
      }
      nextTargetText = target.text ? `${target.text}\n\n${transferred}` : transferred;
      nextSourceText = skipped.map(({ marker }) => marker).join(" ");
      movedText = true;
    }
  } else {
    nextSourceText = stripMovedReferences(source.text, movedIds);
  }

  if (!movedText && movedAttachments === 0 && keptInSource.length === source.attachments.length) {
    return { drafts, movedText: false, movedAttachments: 0, skippedAttachments };
  }

  const nextSource: ComposerDraft = {
    text: nextSourceText,
    attachments: keptInSource,
    replyToMessageId: source.replyToMessageId,
  };
  const nextTarget: ComposerDraft = {
    text: nextTargetText,
    attachments: nextTargetAttachments,
    replyToMessageId: target.replyToMessageId,
  };

  return {
    drafts: {
      ...drafts,
      [sourceKey]: nextSource,
      [targetKey]: nextTarget,
    },
    movedText,
    movedAttachments,
    skippedAttachments,
  };
}
