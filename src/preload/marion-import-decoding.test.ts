import { describe, expect, it } from "vitest";
import { decodeMarionImportPreview, decodeMarionImportResult } from "./marion-import-decoding";

const preview = {
  token: "token-1",
  fileName: "export.md",
  exportedAt: "2030-01-02T03:04:05Z",
  agents: [{ sourceId: "bot_1", name: "Pip", action: "create", memories: 3, skills: 2, routines: 1, duplicates: 1 }],
  universalMemories: 1,
  universalSkills: 1,
  archivedAgents: 0,
  counts: { create: 8, update: 0, skip: 0 },
  normalizations: [{ id: "short-names", changes: [{ subject: "Pip Sparrow", from: "Pip Sparrow", to: "Pip" }] }],
  warnings: ["Pip: a warning."],
  reportFile: "marion-dry-run.json",
};

const result = {
  status: "stopped",
  counts: { create: 2, update: 0, skip: 1 },
  warnings: [],
  failure: "skill: The store refused.",
  reportFile: "marion-apply.json",
};

describe("decodeMarionImportPreview", () => {
  it("accepts a preview and no preview", () => {
    expect(decodeMarionImportPreview(preview)).toEqual(preview);
    expect(decodeMarionImportPreview(null)).toBeNull();
  });

  it("refuses unknown actions, proposals and bad counts", () => {
    expect(() =>
      decodeMarionImportPreview({ ...preview, agents: [{ ...preview.agents[0], action: "delete" }] }),
    ).toThrow();
    expect(() =>
      decodeMarionImportPreview({ ...preview, normalizations: [{ id: "rename-all", changes: [] }] }),
    ).toThrow();
    expect(() =>
      decodeMarionImportPreview({ ...preview, normalizations: [preview.normalizations[0], preview.normalizations[0]] }),
    ).toThrow();
    expect(() => decodeMarionImportPreview({ ...preview, counts: { create: -1, update: 0, skip: 0 } })).toThrow();
    expect(() => decodeMarionImportPreview({ ...preview, warnings: ["x".repeat(401)] })).toThrow();
    expect(() => decodeMarionImportPreview("preview")).toThrow();
  });
});

describe("decodeMarionImportResult", () => {
  it("accepts a result", () => {
    expect(decodeMarionImportResult(result)).toEqual(result);
    expect(decodeMarionImportResult({ ...result, status: "done", failure: null })).toMatchObject({ failure: null });
  });

  it("refuses an unknown status and a missing report", () => {
    expect(() => decodeMarionImportResult({ ...result, status: "partial" })).toThrow();
    expect(() => decodeMarionImportResult({ ...result, reportFile: 1 })).toThrow();
  });
});
