import type { DraftAttachment } from "@marion/contracts/ipc";
import { describe, expect, it } from "vitest";
import { transferComposerDraft } from "./composer-draft-transfer";
import type { ComposerDraft } from "./conversation-types";

function makeFile(id: string, name = `${id}.png`): DraftAttachment {
  return {
    id,
    name,
    size: 128,
    kind: "image",
    mimeType: "image/png",
    previewKind: "image",
    previewUrl: null,
  };
}

describe("transferComposerDraft", () => {
  it("moves both prompt text and attachments atomically to an empty target draft", () => {
    const fileA = makeFile("att-1", "shot.png");
    const drafts: Record<string, ComposerDraft> = {
      "local:agent-a": { text: "Check this screenshot", attachments: [fileA], replyToMessageId: null },
    };

    const result = transferComposerDraft(drafts, {
      sourceKey: "local:agent-a",
      targetKey: "local:agent-b",
      mode: "prompt-and-files",
    });

    expect(result.movedText).toBe(true);
    expect(result.movedAttachments).toBe(1);
    expect(result.skippedAttachments).toBe(0);
    expect(result.drafts["local:agent-a"]).toEqual({ text: "", attachments: [], replyToMessageId: null });
    expect(result.drafts["local:agent-b"]).toEqual({
      text: "Check this screenshot",
      attachments: [fileA],
      replyToMessageId: null,
    });
  });

  it("merges text and deduplicates attachments when target already has a draft", () => {
    const fileA = makeFile("att-1", "a.png");
    const fileB = makeFile("att-2", "b.png");
    const drafts: Record<string, ComposerDraft> = {
      "local:agent-a": { text: "Second part", attachments: [fileA, fileB], replyToMessageId: null },
      "local:agent-b": { text: "First part", attachments: [fileA], replyToMessageId: "msg-1" },
    };

    const result = transferComposerDraft(drafts, {
      sourceKey: "local:agent-a",
      targetKey: "local:agent-b",
      mode: "prompt-and-files",
    });

    expect(result.movedText).toBe(true);
    expect(result.movedAttachments).toBe(1);
    expect(result.drafts["local:agent-a"]?.text).toBe("");
    expect(result.drafts["local:agent-a"]?.attachments).toEqual([]);
    expect(result.drafts["local:agent-b"]).toEqual({
      text: "First part\n\nSecond part",
      attachments: [fileA, fileB],
      replyToMessageId: "msg-1",
    });
  });

  it("moves only attached files in files-only mode while preserving source text and stripping moved inline refs", () => {
    const fileA = makeFile("att-1", "spec.pdf");
    const drafts: Record<string, ComposerDraft> = {
      "local:agent-a": {
        text: "Keep this prompt @[spec.pdf](attachment:att-1) for later",
        attachments: [fileA],
        replyToMessageId: null,
      },
      "local:agent-b": { text: "Existing target text", attachments: [], replyToMessageId: null },
    };

    const result = transferComposerDraft(drafts, {
      sourceKey: "local:agent-a",
      targetKey: "local:agent-b",
      mode: "files-only",
    });

    expect(result.movedText).toBe(false);
    expect(result.movedAttachments).toBe(1);
    expect(result.drafts["local:agent-a"]?.text).toBe("Keep this prompt for later");
    expect(result.drafts["local:agent-a"]?.attachments).toEqual([]);
    expect(result.drafts["local:agent-b"]).toEqual({
      text: "Existing target text",
      attachments: [fileA],
      replyToMessageId: null,
    });
  });

  it.each([15, 60, 120])("moves all %i files, the text and every inline reference with no count cap", (count) => {
    const files = Array.from({ length: count }, (_, index) => makeFile(`file-${index}`));
    const text = files.map((file) => `@[${file.name}](attachment:${file.id})`).join(" ");
    const existing = Array.from({ length: 55 }, (_, index) => makeFile(`old-${index}`));
    const result = transferComposerDraft(
      {
        source: { text, attachments: files, replyToMessageId: null },
        target: { text: "Before", attachments: existing, replyToMessageId: null },
      },
      { sourceKey: "source", targetKey: "target", mode: "prompt-and-files" },
    );
    expect(result).toMatchObject({ movedText: true, movedAttachments: count, skippedAttachments: 0 });
    expect(result.drafts.source).toEqual({ text: "", attachments: [], replyToMessageId: null });
    expect(result.drafts.target).toEqual({
      text: `Before\n\n${text}`,
      attachments: [...existing, ...files],
      replyToMessageId: null,
    });
  });

  it("moves all 60 files in files-only mode and strips every moved reference", () => {
    const files = Array.from({ length: 60 }, (_, index) => makeFile(`file-${index}`));
    const references = files.map((file) => `@[${file.name}](attachment:${file.id})`).join(" ");
    const result = transferComposerDraft(
      { source: { text: `Keep ${references} this`, attachments: files, replyToMessageId: null } },
      { sourceKey: "source", targetKey: "target", mode: "files-only" },
    );
    expect(result).toMatchObject({ movedAttachments: 60, skippedAttachments: 0 });
    expect(result.drafts.source).toEqual({ text: "Keep this", attachments: [], replyToMessageId: null });
    expect(result.drafts.target?.attachments).toEqual(files);
  });

  it("keeps skipped references with their files when a caller cap fills the target", () => {
    const marker = "@[shot.png](attachment:shot)";
    const file = makeFile("shot");
    const attachments = Array.from({ length: 10 }, (_, index) => makeFile(String(index)));
    const result = transferComposerDraft(
      {
        source: { text: `See ${marker}`, attachments: [file], replyToMessageId: null },
        target: { text: "", attachments, replyToMessageId: null },
      },
      { sourceKey: "source", targetKey: "target", mode: "prompt-and-files", maxAttachments: 10 },
    );
    expect(result.skippedAttachments).toBe(1);
    expect(result.drafts.source).toMatchObject({ text: marker, attachments: [file] });
    expect(result.drafts.target).toMatchObject({ text: "See shot.png", attachments });
  });

  it("preserves unrelated spaces and code indentation when moving files", () => {
    const text = "Keep  aligned\n    code and text\n";
    const result = transferComposerDraft(
      { source: { text, attachments: [makeFile("shot")], replyToMessageId: null } },
      { sourceKey: "source", targetKey: "target", mode: "files-only" },
    );
    expect(result.drafts.source?.text).toBe(text);
  });

  it("is a no-op when source and target keys are identical", () => {
    const drafts: Record<string, ComposerDraft> = {
      "local:agent-a": { text: "Hello", attachments: [makeFile("att-1")], replyToMessageId: null },
    };
    const result = transferComposerDraft(drafts, {
      sourceKey: "local:agent-a",
      targetKey: "local:agent-a",
      mode: "prompt-and-files",
    });
    expect(result.movedText).toBe(false);
    expect(result.movedAttachments).toBe(0);
    expect(result.drafts).toBe(drafts);
  });
});
