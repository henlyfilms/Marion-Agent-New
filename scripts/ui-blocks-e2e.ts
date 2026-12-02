import assert from "node:assert/strict";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { AgentEvent, ConversationSnapshot } from "@marion/contracts/ipc";
import { encodeSharedLocationAnswer, type SharedLocation } from "@marion/contracts/team-protocol/ui-block-location-v1";
import {
  normalizeUiBlockSpec,
  UI_CONFIRM_EDIT_ACTION_ID,
  UI_CONFIRM_PREVIEW_ANSWER_ID,
  type UiBlockResponse,
  type UiBlockSpec,
  type UiBlockValue,
  uiBlockAnswersFromResponse,
} from "@marion/contracts/ui-blocks";
import { Effect } from "effect";
import { AttentionRegistry, type PromptResponder } from "../src/backend/agent/attention-registry";
import { ForbiddenAttentionAnswer, InactiveAttentionRequest } from "../src/backend/agent/inactive-attention-request";
import { locationFormSpec } from "../src/backend/agent/prompts";
import { CodexAppServerClient } from "../src/backend/app-server-client";
import { runCauseEffect } from "../src/backend/effect-boundary";
import type { RequestId } from "../src/backend/protocol";

const OUT = resolve(import.meta.dirname, "../.marion-build/ui-blocks-e2e");
const THREAD = "thread-1";
const SECRET = "e2e-secret-4be1c0";
const OWNER = undefined;
const MEMBER: PromptResponder = { sender: { id: "member-1", name: "Mia" }, privileged: false };
const ADMIN: PromptResponder = { sender: { id: "admin-1", name: "Ada" }, privileged: true };

interface AgentAnswer {
  status: string;
  blockId: string;
  actionId?: string;
  values?: Record<string, UiBlockValue>;
  text?: string;
  preview?: string;
  next?: string;
  latitude?: number;
  longitude?: number;
  accuracyMeters?: number | null;
  capturedAt?: string;
  place?: string;
}

class RecordingClient extends CodexAppServerClient {
  readonly answers = new Map<RequestId, { success: boolean; value: AgentAnswer | null }>();
  readonly #waiters = new Map<RequestId, () => void>();

  answered(id: RequestId): Promise<void> {
    if (this.answers.has(id)) return Promise.resolve();
    return new Promise((resolve) => this.#waiters.set(id, resolve));
  }

  override get running(): boolean {
    return true;
  }

  override respond(id: RequestId, result: unknown): void {
    assert.ok(!this.answers.has(id), "the provider received two responses to one request");
    const raw = JSON.stringify(result);
    const parsed: { success?: boolean; contentItems?: Array<{ text?: string }> } = JSON.parse(raw);
    const text = parsed.contentItems?.[0]?.text;
    this.answers.set(id, { success: parsed.success === true, value: text ? JSON.parse(text) : null });
    this.#waiters.get(id)?.();
    this.#waiters.delete(id);
  }
}

const client = new RecordingClient("/nonexistent/codex");
const snapshot: ConversationSnapshot = {
  agentId: "agent-1",
  threadId: THREAD,
  activeTurnId: null,
  revision: 0,
  messages: [],
};
const events: AgentEvent[] = [];
const errors: string[] = [];
const registry = new AttentionRegistry({
  conversation: {
    agentForThread: (threadId) => (threadId === THREAD ? "agent-1" : undefined),
    publicThreadId: (_agentId, threadId) => threadId,
    ensureSnapshot: () => snapshot,
    emitConversation: () => {
      snapshot.revision += 1;
    },
  },
  browser: { listTabs: () => [], toolCanUseTab: () => false, beginTakeover: () => Effect.void, endTakeover: () => {} },
  routines: { markNeedsAttention: () => {}, markRunningForTurn: () => {}, runsTurn: () => false },
  emit: (event) => events.push(event),
  emitError: (code) => {
    errors.push(code);
  },
  emitRuntimeSnapshot: () => {},
});

let nextRequest = 1;

function ask(spec: UiBlockSpec, turnId: string, autoAnswer?: { actionId: string; afterMs: number }) {
  const normalized = normalizeUiBlockSpec(spec);
  assert(normalized, "the router would refuse this spec");
  const id = nextRequest++;
  registry.surfaceUiBlock(
    client,
    { id, method: "item/tool/call", params: { threadId: THREAD, turnId } },
    { blockId: `block-${id}`, spec: normalized },
    autoAnswer,
  );
  const message = snapshot.messages.find((candidate) => candidate.id === `question-prompt:${turnId}:${id}`);
  assert(message?.uiBlock, "the block was not stored");
  assert.equal(message.uiBlock.state.status, "pending");
  return { id, spec: normalized, message };
}

function answer(requestId: number, answers: Record<string, string[]>, responder?: PromptResponder) {
  return runCauseEffect(registry.respondToPrompt({ requestId, answers }, responder));
}

const asNewClient = (spec: UiBlockSpec, response: UiBlockResponse) => uiBlockAnswersFromResponse(spec, response);

const PHONE_LOCATION: SharedLocation = {
  latitude: 37.566535,
  longitude: 126.977969,
  accuracyMeters: 35,
  capturedAt: "2026-11-20T15:40:00.000Z",
};

function askLocation(turnId: string) {
  const spec = locationFormSpec("To find restaurants near you");
  assert(spec, "the location card spec is invalid");
  const id = nextRequest++;
  registry.surfaceUiBlock(
    client,
    { id, method: "item/tool/call", params: { threadId: THREAD, turnId } },
    { blockId: `block-${id}`, spec, location: true },
  );
  const message = snapshot.messages.find((candidate) => candidate.id === `question-prompt:${turnId}:${id}`);
  assert.equal(message?.uiBlock?.location, true, "the location marker was not stored");
  return { id, message };
}

function storedText(): string {
  return JSON.stringify({ snapshot, events });
}

const steps: Array<{ step: string; result: unknown }> = [];
async function step(name: string, run: () => unknown): Promise<void> {
  try {
    steps.push({ step: name, result: (await run()) ?? "ok" });
  } catch (error) {
    steps.push({ step: name, result: { failed: error instanceof Error ? error.message : String(error) } });
    throw new Error(`${name}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

const confirmSpec: UiBlockSpec = {
  type: "confirm",
  title: "Send the report?",
  fields: [
    { label: "To", value: "team@example.com" },
    { label: "From", select: "from", options: ["me@example.com", "ops@example.com"] },
  ],
  actions: [
    { id: "send", label: "Send", style: "primary" },
    { id: "cancel", label: "Cancel" },
  ],
};
const draftSpec = {
  type: "confirm",
  title: "Send the letter to Ann?",
  fields: [{ label: "To", value: "ann@example.com" }],
  preview: "Hi Ann, see you on Monday.",
  actions: [
    { id: "send", label: "Send", style: "primary" },
    { id: UI_CONFIRM_EDIT_ACTION_ID, label: "Edit" },
    { id: "keep", label: "Keep draft" },
  ],
} satisfies UiBlockSpec;
const dangerSpec: UiBlockSpec = {
  type: "confirm",
  title: "Delete the archive?",
  actions: [
    { id: "delete", label: "Delete", style: "danger" },
    { id: "keep", label: "Keep" },
  ],
};
const repliesSpec: UiBlockSpec = {
  type: "quick_replies",
  title: "When?",
  options: [
    { id: "today", label: "Today" },
    { id: "tomorrow", label: "Tomorrow" },
  ],
};
const formSpec: UiBlockSpec = {
  type: "form",
  title: "Connect the service",
  fields: [
    { id: "agentId", kind: "text", label: "Agent" },
    { id: "token", kind: "text", label: "Token", secret: true },
  ],
};

const planSpec: UiBlockSpec = {
  type: "confirm",
  title: "On it. This is my plan.",
  fields: [
    { label: "First", value: "Read the logs" },
    { label: "Then", value: "Fix the cause" },
  ],
  actions: [
    { id: "start", label: "Start", style: "primary" },
    { id: "alternative", label: "Only find the cause" },
    { id: "cancel", label: "Cancel", style: "ghost" },
  ],
};
const AUTO_START = { actionId: "start", afterMs: 50 };

await rm(OUT, { recursive: true, force: true });
await mkdir(OUT, { recursive: true });

try {
  await step("owner on a new client presses Send with a sender address", async () => {
    const { id, spec, message } = ask(confirmSpec, "turn-1");
    await answer(id, asNewClient(spec, { actionId: "send", values: { from: "ops@example.com" } }), OWNER);
    const sent = client.answers.get(id);
    assert.equal(sent?.success, true);
    assert.deepEqual(sent?.value, {
      status: "answered",
      blockId: `block-${id}`,
      actionId: "send",
      values: { from: "ops@example.com" },
    });
    assert.equal(message.uiBlock?.state.status, "answered");
    assert.deepEqual(message.uiBlock?.state.response, { actionId: "send", values: { from: "ops@example.com" } });
    assert.equal(message.questionPrompt?.resolution?.status, "answered");
    await assert.rejects(answer(id, {}, OWNER), InactiveAttentionRequest);
    assert.equal(client.answers.get(id), sent);
    return { agentGot: sent?.value, stored: message.uiBlock?.state };
  });

  await step("member on a released client answers the fallback question by its label", async () => {
    const { id, message } = ask(repliesSpec, "turn-2");
    assert.deepEqual(
      message.questionPrompt?.questions.map((question) => question.options?.map((option) => option.label)),
      [["Today", "Tomorrow"]],
    );
    await answer(id, { reply: ["Tomorrow"] }, MEMBER);
    assert.deepEqual(client.answers.get(id)?.value, {
      status: "answered",
      blockId: `block-${id}`,
      actionId: "tomorrow",
    });
    assert.deepEqual(message.uiBlock?.state.respondedBy, MEMBER.sender);
    return message.uiBlock?.state;
  });

  await step("an edited draft reaches the agent, and the closed card shows it", async () => {
    const edited = "Hi Ann, see you on Tuesday.";
    const { id, spec, message } = ask(draftSpec, "turn-edit");
    const answers = { ...asNewClient(spec, { actionId: "send" }), [UI_CONFIRM_PREVIEW_ANSWER_ID]: [edited] };
    await answer(id, answers, OWNER);
    const sent = client.answers.get(id)?.value;
    assert.equal(sent?.actionId, "send");
    assert.equal(sent?.preview, edited);
    assert.ok(sent?.next);
    assert.deepEqual(message.uiBlock?.state.response, { actionId: "send" });
    assert.equal(message.uiBlock?.spec.type === "confirm" && message.uiBlock.spec.preview, edited);
    assert.ok(message.text.includes(edited) && !message.text.includes("see you on Monday"), message.text);
    assert.ok(message.questionPrompt?.questions[0]?.question.includes(edited));
    const resolution = message.questionPrompt?.resolution;
    assert.deepEqual(Object.keys(resolution?.status === "answered" ? resolution.responses : {}), ["action"]);
    return { agentGot: sent, stored: message.uiBlock };
  });

  await step("an unchanged draft adds nothing; a blank one, or an edit with no Edit button, is refused", async () => {
    const draft = ask(draftSpec, "turn-edit-2");
    const keep = asNewClient(draft.spec, { actionId: "keep" });
    await assert.rejects(answer(draft.id, { ...keep, [UI_CONFIRM_PREVIEW_ANSWER_ID]: ["  "] }, OWNER));
    assert.equal(draft.message.uiBlock?.state.status, "pending");
    await answer(draft.id, { ...keep, [UI_CONFIRM_PREVIEW_ANSWER_ID]: ["Hi Ann, see you on Monday."] }, OWNER);
    assert.deepEqual(client.answers.get(draft.id)?.value, {
      status: "answered",
      blockId: `block-${draft.id}`,
      actionId: "keep",
    });
    const plain = ask(confirmSpec, "turn-edit-3");
    const send = asNewClient(plain.spec, { actionId: "cancel" });
    await assert.rejects(answer(plain.id, { ...send, [UI_CONFIRM_PREVIEW_ANSWER_ID]: ["text"] }, OWNER));
    await answer(plain.id, send, OWNER);
    assert.equal(plain.message.uiBlock?.state.status, "answered");
    const exact = ask(
      { ...draftSpec, actions: draftSpec.actions.filter((action) => action.id !== UI_CONFIRM_EDIT_ACTION_ID) },
      "turn-edit-4",
    );
    const approve = asNewClient(exact.spec, { actionId: "send" });
    await assert.rejects(answer(exact.id, { ...approve, [UI_CONFIRM_PREVIEW_ANSWER_ID]: ["Other text"] }, MEMBER));
    assert.equal(exact.message.uiBlock?.state.status, "pending");
    await answer(exact.id, approve, MEMBER);
    assert.equal(client.answers.get(exact.id)?.value?.preview, undefined);
  });

  await step("member cannot press a danger action or answer it in words; an admin can", async () => {
    const { id, spec, message } = ask(dangerSpec, "turn-3");
    const refused = async (answers: Record<string, string[]>) => {
      const error = await answer(id, answers, MEMBER).then(
        () => null,
        (cause: unknown) => cause,
      );
      assert.ok(error instanceof ForbiddenAttentionAnswer, `expected a refusal, got ${String(error)}`);
      assert.equal(client.answers.has(id), false, "the agent got an answer");
      assert.equal(message.uiBlock?.state.status, "pending", "the block closed");
    };
    await refused(asNewClient(spec, { actionId: "delete" }));
    await refused({ action: ["Delete"] });
    await refused({ action: ["yes, delete it"] });
    await answer(id, asNewClient(spec, { actionId: "delete" }), ADMIN);
    assert.equal(client.answers.get(id)?.value?.actionId, "delete");
    assert.deepEqual(message.uiBlock?.state.respondedBy, ADMIN.sender);
    return message.uiBlock?.state;
  });

  await step("member may take the safe action of a block with a danger action", async () => {
    const { id, spec } = ask(dangerSpec, "turn-4");
    await answer(id, asNewClient(spec, { actionId: "keep" }), MEMBER);
    assert.equal(client.answers.get(id)?.value?.actionId, "keep");
  });

  await step("a local script cannot press a danger action, and may take the safe one (#11181)", async () => {
    const { id, spec, message } = ask(dangerSpec, "turn-script");
    const requestId = registry.localAttention("agent-1").prompts.at(-1)?.requestId;
    assert.ok(requestId, "the script does not see the block");
    const script = (actionId: string) =>
      runCauseEffect(
        registry.respondToLocalAttention("agent-1", {
          kind: "prompt",
          requestId,
          answers: asNewClient(spec, { actionId }),
        }),
      );
    const error = await script("delete").then(
      () => null,
      (cause: unknown) => cause,
    );
    assert.ok(error instanceof ForbiddenAttentionAnswer, `expected a refusal, got ${String(error)}`);
    assert.equal(client.answers.has(id), false, "the agent got an answer");
    assert.equal(message.uiBlock?.state.status, "pending", "the block closed");
    await script("keep");
    assert.equal(client.answers.get(id)?.value?.actionId, "keep");
    assert.equal(message.uiBlock?.state.respondedBy, undefined);
    return message.uiBlock?.state;
  });

  await step("a secret form value reaches the agent and is never stored", async () => {
    const { id, spec, message } = ask(formSpec, "turn-5");
    assert.equal(message.questionPrompt?.questions.find((question) => question.id === "token")?.isSecret, true);
    await answer(id, asNewClient(spec, { actionId: "submit", values: { agentId: "a-7", token: SECRET } }), OWNER);
    assert.deepEqual(client.answers.get(id)?.value, {
      status: "answered",
      blockId: `block-${id}`,
      actionId: "submit",
      values: { agentId: "a-7", token: SECRET },
    });
    assert.equal(message.uiBlock?.state.status, "answered");
    assert.deepEqual(message.uiBlock?.state.response?.values, { agentId: "a-7" });
    assert.ok(!JSON.stringify(snapshot).includes(SECRET), "the secret is in the stored conversation");
    return message.uiBlock?.state;
  });

  await step("an empty answer skips the block", async () => {
    const { id, message } = ask(repliesSpec, "turn-6");
    await answer(id, {}, MEMBER);
    assert.deepEqual(client.answers.get(id)?.value, { status: "skipped", blockId: `block-${id}` });
    assert.equal(message.uiBlock?.state.status, "closed");
    assert.equal(message.uiBlock?.state.outcome, undefined);
  });

  await step("a phone's location reaches the agent once and is never stored", async () => {
    const { id, message } = askLocation("turn-location-1");
    await answer(id, { location: [encodeSharedLocationAnswer(PHONE_LOCATION)] }, MEMBER);
    const value = client.answers.get(id)?.value;
    assert.equal(client.answers.get(id)?.success, true);
    assert.equal(value?.status, "shared");
    assert.deepEqual(
      [value?.latitude, value?.longitude, value?.accuracyMeters, value?.capturedAt],
      [PHONE_LOCATION.latitude, PHONE_LOCATION.longitude, PHONE_LOCATION.accuracyMeters, PHONE_LOCATION.capturedAt],
    );
    assert.equal(message?.uiBlock?.state.status, "answered");
    assert.equal(message?.uiBlock?.state.outcome, "Location shared");
    const stored = storedText();
    assert.ok(!stored.includes(String(PHONE_LOCATION.latitude)), "the latitude is in the stored conversation");
    assert.ok(!stored.includes(String(PHONE_LOCATION.longitude)), "the longitude is in the stored conversation");
    assert.ok(!stored.includes(PHONE_LOCATION.capturedAt), "the capture time is in the stored conversation");
    return message?.uiBlock?.state;
  });

  await step("a place typed on a computer reaches the agent as a place and is never stored", async () => {
    const { id, message } = askLocation("turn-location-2");
    await answer(id, { location: ["Gangnam Station, Exit 11"] });
    const value = client.answers.get(id)?.value;
    assert.equal(value?.status, "shared");
    assert.equal(value?.place, "Gangnam Station, Exit 11");
    assert.equal(value?.latitude, undefined);
    assert.equal(message?.uiBlock?.state.status, "answered");
    assert.ok(!storedText().includes("Gangnam Station"), "the typed place is in the stored conversation");
  });

  await step("Don't share declines the location card", async () => {
    const { id, message } = askLocation("turn-location-3");
    await answer(id, {}, MEMBER);
    const value = client.answers.get(id)?.value;
    assert.equal(value?.status, "declined");
    assert.equal(message?.uiBlock?.state.status, "closed");
    assert.equal(message?.uiBlock?.state.outcome, undefined);
  });

  await step("a chat message closes the block, and the card says why (#7678)", async () => {
    const { id, message } = ask(repliesSpec, "turn-11");
    registry.releaseForUserMessage("agent-1", THREAD, "turn-11");
    assert.equal(client.answers.get(id)?.value?.status, "skipped");
    assert.equal(message.uiBlock?.state.status, "closed");
    assert.equal(message.uiBlock?.state.outcome, "Closed by a new message");
    return message.uiBlock?.state;
  });

  await step("nobody answers a plan card: the host presses Start after its delay", async () => {
    const { id, message } = ask(planSpec, "turn-8", AUTO_START);
    const pending = message.uiBlock?.state.autoAnswer;
    assert.equal(pending?.actionId, "start");
    assert.ok(pending && Number.isFinite(Date.parse(pending.at)), "the card has no start time");
    assert.equal(pending?.done, undefined);
    await client.answered(id);
    assert.deepEqual(client.answers.get(id)?.value, { status: "answered", blockId: `block-${id}`, actionId: "start" });
    assert.equal(message.uiBlock?.state.status, "answered");
    assert.deepEqual(message.uiBlock?.state.response, { actionId: "start" });
    assert.equal(message.uiBlock?.state.autoAnswer?.done, true);
    return message.uiBlock?.state;
  });

  await step("a person answers a plan card first: the host does not answer it again", async () => {
    const { id, spec, message } = ask(planSpec, "turn-9", AUTO_START);
    await answer(id, asNewClient(spec, { actionId: "cancel" }), OWNER);
    assert.equal(client.answers.get(id)?.value?.actionId, "cancel");
    assert.equal(message.uiBlock?.state.autoAnswer?.done, undefined);
    const later = ask(planSpec, "turn-10", { actionId: "start", afterMs: AUTO_START.afterMs * 2 });
    await client.answered(later.id);
    assert.equal(client.answers.get(id)?.value?.actionId, "cancel", "the host replaced the person's answer");
    assert.deepEqual(message.uiBlock?.state.response, { actionId: "cancel" });
    return message.uiBlock?.state;
  });

  await step("the turn ends before an answer: the block expires", async () => {
    const { id, message } = ask(repliesSpec, "turn-7");
    registry.clearForTurn(THREAD, "turn-7", true);
    assert.equal(client.answers.get(id)?.success, false);
    assert.equal(client.answers.get(id)?.value?.status, "expired");
    assert.equal(message.uiBlock?.state.status, "expired");
    const late = await answer(id, { reply: ["Today"] }, OWNER).then(
      () => null,
      (cause: unknown) => cause,
    );
    assert.ok(late instanceof Error, "a late answer was taken");
  });
  assert.deepEqual(errors, [], "the registry reported an error");
  await writeFile(resolve(OUT, "conversation.json"), `${JSON.stringify(snapshot, null, 2)}\n`);

  await writeFile(resolve(OUT, "report.json"), `${JSON.stringify({ ok: true, steps }, null, 2)}\n`);
  process.stdout.write(`ui-blocks-e2e: ${steps.length} steps passed\n`);
} catch (error) {
  await writeFile(
    resolve(OUT, "report.json"),
    `${JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error), steps }, null, 2)}\n`,
  );
  process.stderr.write(`ui-blocks-e2e failed: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
