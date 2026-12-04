import { isConversationMessage, isQueueDelivery } from "@marion/contracts/ipc";
import { decodeQueueEditRequest } from "@marion/contracts/team-protocol/queue-edit-v1";
import { describe, expect, it } from "vitest";
import {
  parseAttachmentData,
  parseDownloadAttachments,
  parseImportAttachments,
  parseSendMessage,
} from "./agent-inputs";

const COUNTS = [15, 60, 120];
const ids = (count: number, prefix = "draft") => Array.from({ length: count }, (_, index) => `${prefix}-${index}`);
const summary = (id: string) => ({
  id,
  name: `${id}.png`,
  size: 1,
  kind: "image",
  mimeType: "image/png",
  previewKind: "image",
  previewUrl: null,
});

describe.each(COUNTS)("%i attachments pass every IPC and contract check", (count) => {
  it("imports every dropped path and pasted file", () => {
    const paths = ids(count, "/tmp/file");
    const data = ids(count).map((name) => ({ name, mimeType: "image/png", bytes: new Uint8Array([1]) }));
    expect(parseImportAttachments({ paths, data })).toEqual({ paths, data });
    expect(parseAttachmentData(data)).toHaveLength(count);
  });

  it("sends, edits and downloads every attachment", () => {
    const draftIds = ids(count);
    expect(parseSendMessage({ agentId: "agent-1", text: "", attachmentDraftIds: draftIds }).attachmentDraftIds).toEqual(
      draftIds,
    );
    expect(
      decodeQueueEditRequest({
        action: "retain-attachments",
        deliveryId: "d",
        editId: "e",
        attachmentDraftIds: draftIds,
      }),
    ).toMatchObject({ attachmentDraftIds: draftIds });
    expect(
      decodeQueueEditRequest({
        action: "save",
        deliveryId: "d",
        editId: "e",
        text: "",
        keepAttachmentIds: ids(count, "kept"),
        attachmentDraftIds: draftIds,
      }),
    ).toMatchObject({ keepAttachmentIds: ids(count, "kept"), attachmentDraftIds: draftIds });
    const attachments = draftIds.map((id) => ({ id, name: `${id}.png` }));
    expect(parseDownloadAttachments({ attachments }).attachments).toHaveLength(count);
  });

  it("decodes messages and queued deliveries that carry every attachment", () => {
    const attachments = ids(count).map(summary);
    expect(
      isConversationMessage({
        id: "message-1",
        author: "user",
        status: "completed",
        text: "",
        createdAt: "2026-12-03T00:00:00.000Z",
        attachments,
      }),
    ).toBe(true);
    expect(
      isQueueDelivery({
        id: "delivery-1",
        messageId: "message-1",
        recipientAgentId: "agent-1",
        sender: { kind: "user" },
        text: "",
        attachments,
        replyToMessageId: null,
        status: "queued",
        position: 1,
        turnId: null,
        error: null,
        createdAt: "2026-12-03T00:00:00.000Z",
      }),
    ).toBe(true);
  });
});
