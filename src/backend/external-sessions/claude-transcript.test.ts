import { describe, expect, it } from "vitest";
import { ClaudeTranscript } from "./claude-transcript";

let row = 0;

function record(type: "assistant" | "user", block: object, extra: object = {}): string {
  row += 1;
  return JSON.stringify({ type, uuid: `row-${row}`, message: { content: [block] }, ...extra });
}

function createTask(transcript: ClaudeTranscript, id: string, subject: string): void {
  const toolUseId = `create-${id}`;
  transcript.add(record("assistant", { type: "tool_use", id: toolUseId, name: "TaskCreate", input: { subject } }));
  const result = { type: "tool_result", tool_use_id: toolUseId, content: `Task #${id} created successfully` };
  transcript.add(record("user", result, { toolUseResult: { task: { id, subject } } }));
}

function updateTask(transcript: ClaudeTranscript, taskId: string, status: string): void {
  const input = { taskId, status };
  transcript.add(
    record("assistant", { type: "tool_use", id: `update-${taskId}-${status}`, name: "TaskUpdate", input }),
  );
}

function tasks(transcript: ClaudeTranscript): string[][] {
  const { messages } = transcript.builder.finish(100, true, true);
  return messages.flatMap((message) =>
    message.type === "plan" ? message.items.map(({ text, state }) => [text, state]) : [],
  );
}

describe("the task list of a Claude session", () => {
  it("keeps the right task after a deletion", () => {
    const transcript = new ClaudeTranscript();
    createTask(transcript, "1", "Read");
    createTask(transcript, "2", "Plan");
    createTask(transcript, "3", "Build");
    updateTask(transcript, "2", "deleted");
    createTask(transcript, "4", "Test");
    updateTask(transcript, "4", "completed");
    expect(tasks(transcript)).toEqual([
      ["Read", "pending"],
      ["Build", "pending"],
      ["Test", "done"],
    ]);
  });

  it("uses the real task numbers when only the end of the session is read", () => {
    const transcript = new ClaudeTranscript();
    createTask(transcript, "7", "Ship");
    updateTask(transcript, "1", "completed");
    updateTask(transcript, "7", "in_progress");
    expect(tasks(transcript)).toEqual([["Ship", "active"]]);
  });
});

describe("the model of a Claude session", () => {
  it("is the last one that gave a real answer", () => {
    const transcript = new ClaudeTranscript();
    expect(transcript.model).toBeNull();
    const text = { type: "text", text: "Hello" };
    for (const model of ["claude-opus-5-6", "claude-haiku-5-5", "<synthetic>"])
      transcript.add(record("assistant", text, { message: { model, content: [text] } }));
    expect(transcript.model).toBe("claude-haiku-5-5");
  });
});
