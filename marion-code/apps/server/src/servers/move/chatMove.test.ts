import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  EventId,
  MessageId,
  type OrchestrationV2ThreadProjection,
  RunId,
  ThreadId,
  TurnItemId,
} from "@marion-code/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import type * as Scope from "effect/Scope";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import { createAttachmentId } from "../../attachmentStore.ts";
import * as ServerConfig from "../../config.ts";
import * as EventSink from "../../orchestration-v2/EventSink.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import {
  addExchange,
  addProject,
  createThread,
  git,
  makeTestServer,
  readChat,
  type TestServer,
  working,
} from "./chatMove.testkit.ts";
import type { ChatMoveManifest } from "./chatMovePackage.ts";
import { MOVED_TABLES, TABLES_THAT_STAY } from "./chatMoveRows.ts";
import { claudeProjectFolder } from "./chatMoveSessions.ts";
import { isPrivateFile } from "./privateFiles.ts";

const CHAT = "chat-one";
const NATIVE = "11111111-2222-4333-8444-555555555555";
const STATE_REF = "refs/t3/orchestration-v2/checkpoints/chat-one/1";
const threadId = ThreadId.make(CHAT);

const files = Effect.all({ fileSystem: FileSystem.FileSystem, path: Path.Path });
const live = <A, E>(
  name: string,
  body: Effect.Effect<A, E, NodeServices.NodeServices | Scope.Scope>,
) => it.live(name, () => Effect.scoped(body).pipe(Effect.provide(NodeServices.layer)), 60_000);

const makeRepository = Effect.fn(function* (server: TestServer) {
  const { fileSystem, path } = yield* files;
  const root = path.join(server.root, "work", "demo");
  yield* fileSystem.makeDirectory(root, { recursive: true });
  yield* git(root, ["init", "--quiet", "--initial-branch=main"]);
  yield* fileSystem.writeFileString(path.join(root, "a.txt"), "one\n");
  yield* git(root, ["add", "."]);
  yield* git(root, ["commit", "--quiet", "-m", "start"]);
  return root;
});

const writeSession = Effect.fn(function* (server: TestServer, root: string, text: string) {
  const { fileSystem, path } = yield* files;
  const folder = path.join(server.home, ".claude", "projects", claudeProjectFolder(root)!);
  yield* fileSystem.makeDirectory(path.join(folder, NATIVE, "subagents"), { recursive: true });
  yield* fileSystem.writeFileString(path.join(folder, `${NATIVE}.jsonl`), text);
  yield* fileSystem.writeFileString(path.join(folder, NATIVE, "subagents", "agent.jsonl"), "sub\n");
  return path.join(folder, `${NATIVE}.jsonl`);
});

const makeGitChat = Effect.fn(function* (mac: TestServer) {
  const { fileSystem, path } = yield* files;
  const root = yield* makeRepository(mac);
  yield* addProject(mac, "demo", root);
  yield* createThread(mac, { id: CHAT, projectId: "demo", branch: "main" });
  yield* git(root, ["update-ref", STATE_REF, "HEAD"]);
  yield* addExchange(mac, {
    thread: CHAT,
    ordinal: 1,
    nativeId: NATIVE,
    cwd: root,
    checkpointRef: STATE_REF,
  });
  const session = yield* writeSession(mac, root, "turn 1\n");
  yield* fileSystem.writeFileString(path.join(root, "a.txt"), "two\n");
  yield* fileSystem.writeFileString(path.join(root, "new.txt"), "new\n");
  yield* fileSystem.writeFileString(path.join(root, ".env"), "KEY=secret\n");
  yield* fileSystem.writeFileString(path.join(root, ".git", "info", "exclude"), "local.db\ndist\n");
  yield* fileSystem.writeFileString(path.join(root, "local.db"), "rows");
  yield* fileSystem.makeDirectory(path.join(root, "dist"));
  yield* fileSystem.writeFileString(path.join(root, "dist", "app.js"), "built");
  return { root, session };
});

const label = (server: TestServer) => ({
  environmentId: EnvironmentId.make(server.name),
  label: server.name,
});

const send = Effect.fn(function* (
  moveId: string,
  from: TestServer,
  to: TestServer,
  manifest: ChatMoveManifest,
) {
  yield* to.move.begin({ manifest });
  for (const part of manifest.parts) {
    yield* to.move.writePart(moveId, part.name, from.move.readPart(moveId, part.name));
  }
});

const packFor = Effect.fn(function* (moveId: string, from: TestServer, to: TestServer) {
  const checked = yield* from.move.check({ threadId });
  assert.isNull(checked.blocked);
  const there = yield* to.move.describe({ threadId, project: checked.project, projectId: null });
  return yield* working(
    from,
    from.move.prepare({ moveId, threadId, to: label(to), known: there.known }),
  );
});

const move = Effect.fn(function* (moveId: string, from: TestServer, to: TestServer) {
  const manifest = yield* packFor(moveId, from, to);
  yield* send(moveId, from, to, manifest);
  yield* from.move.seal({ moveId });
  const arrival = yield* to.move.commit({ moveId, projectId: null });
  yield* from.move.finish({ moveId, arrival });
  return { manifest, arrival };
});

/** The chat without what each computer fills in for itself; a move ends its provider programs. */
const content = (chat: OrchestrationV2ThreadProjection) => {
  const {
    handoff: _handoff,
    projectId: _project,
    worktreePath: _path,
    branch: _branch,
    updatedAt: _updated,
    ...thread
  } = chat.thread;
  return {
    ...chat,
    updatedAt: null,
    thread,
    providerSessions: [],
    checkpointScopes: chat.checkpointScopes.map(({ cwd: _cwd, ...rest }) => rest),
  };
};

const handoffOf = (server: TestServer) =>
  readChat(server, CHAT).pipe(Effect.map(({ thread }) => thread.handoff?.state ?? null));

live(
  "closes a step that waits for the Mac when the chat moves",
  Effect.gen(function* () {
    const mac = yield* makeTestServer("mac");
    const laptop = yield* makeTestServer("laptop");
    yield* makeGitChat(laptop);
    const run = (yield* readChat(laptop, CHAT)).runs[0]!;
    const now = yield* DateTime.now;
    yield* laptop.run(
      Effect.flatMap(EventSink.EventSinkV2, (sink) =>
        sink.write({
          commandId: CommandId.make("ask-mac"),
          events: [
            {
              id: EventId.make("event:ask-mac"),
              type: "turn-item.updated",
              threadId,
              runId: run.id,
              occurredAt: now,
              payload: {
                id: TurnItemId.make("ask-mac"),
                threadId,
                runId: run.id,
                nodeId: run.rootNodeId,
                providerThreadId: null,
                providerTurnId: null,
                nativeItemRef: null,
                parentItemId: null,
                ordinal: 99,
                status: "waiting",
                title: null,
                startedAt: now,
                completedAt: null,
                updatedAt: now,
                type: "mac_step",
                environmentId: EnvironmentId.make("laptop"),
                command: "xcodebuild",
                folder: null,
                reason: "It needs Xcode.",
                stepStatus: "waiting",
              },
            },
          ],
        }),
      ),
    );
    const stepOn = (server: TestServer) =>
      readChat(server, CHAT).pipe(
        Effect.map(({ turnItems }) => turnItems.find(({ type }) => type === "mac_step")),
      );
    const closed = { status: "cancelled", stepStatus: "cancelled", command: "xcodebuild" } as const;
    yield* move("move-0000-step", laptop, mac);
    assert.deepInclude(yield* stepOn(mac), closed);
    yield* move("move-0000-back", mac, laptop);
    assert.deepInclude(yield* stepOn(laptop), closed);
  }),
);

live(
  "moves a chat with its files, memory and saved states there and back",
  Effect.gen(function* () {
    const { fileSystem, path } = yield* files;
    const mac = yield* makeTestServer("mac");
    const laptop = yield* makeTestServer("laptop");
    const { root, session } = yield* makeGitChat(mac);
    const before = yield* readChat(mac, CHAT);

    const stays = [
      { what: ".env", why: "It can hold keys or passwords." },
      { what: "local.db", why: "Git ignores it." },
    ];
    assert.deepEqual([...(yield* mac.move.check({ threadId })).left], stays);
    const out = yield* move("move-0000-out", mac, laptop);
    assert.isTrue(out.arrival.createdProject);
    assert.deepEqual([...out.manifest.left], stays);
    const there = out.arrival.root;
    assert.equal(yield* fileSystem.readFileString(path.join(there, "a.txt")), "two\n");
    assert.equal(yield* fileSystem.readFileString(path.join(there, "new.txt")), "new\n");
    assert.isFalse(yield* fileSystem.exists(path.join(there, ".env")));
    assert.include(yield* git(there, ["status", "--porcelain"]), "a.txt");
    assert.equal(
      yield* git(there, ["rev-parse", STATE_REF]),
      yield* git(root, ["rev-parse", STATE_REF]),
    );
    const moved = yield* readChat(laptop, CHAT);
    assert.deepEqual(content(moved), content(before));
    assert.isUndefined(moved.thread.handoff);
    assert.equal(moved.checkpointScopes[0]?.cwd, there);
    assert.equal(yield* handoffOf(mac), "departed");
    const sessionThere = path.join(
      laptop.home,
      ".claude",
      "projects",
      claudeProjectFolder(there)!,
      `${NATIVE}.jsonl`,
    );
    assert.equal(yield* fileSystem.readFileString(sessionThere), "turn 1\n");
    assert.isTrue(
      yield* fileSystem.exists(
        path.join(path.dirname(sessionThere), NATIVE, "subagents", "agent.jsonl"),
      ),
    );

    const refused = yield* mac
      .run(
        Effect.flatMap(ThreadManagementService.ThreadManagementService, (threads) =>
          threads.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("late-message"),
            threadId,
            messageId: MessageId.make("late-message"),
            text: "hello",
            attachments: [],
            createdBy: "user",
            creationSource: "web",
            dispatchMode: { type: "start_immediately" },
          }),
        ),
      )
      .pipe(Effect.flip);
    assert.include(String(refused), "laptop");

    yield* addExchange(laptop, { thread: CHAT, ordinal: 2, nativeId: NATIVE, cwd: there });
    yield* fileSystem.writeFileString(sessionThere, "turn 1\nturn 2\n");
    yield* fileSystem.writeFileString(path.join(there, "a.txt"), "three\n");
    yield* git(there, ["add", "new.txt"]);
    yield* git(there, ["commit", "--quiet", "-m", "add new"]);
    const later = yield* readChat(laptop, CHAT);

    const back = yield* move("move-0000-back", laptop, mac);
    assert.equal(back.arrival.root, root);
    assert.isFalse(back.arrival.createdProject);
    assert.equal(yield* fileSystem.readFileString(path.join(root, "a.txt")), "three\n");
    assert.equal(yield* fileSystem.readFileString(path.join(root, ".env")), "KEY=secret\n");
    assert.equal(yield* git(root, ["rev-parse", "main"]), yield* git(there, ["rev-parse", "main"]));
    assert.equal(yield* git(root, ["symbolic-ref", "HEAD"]), "refs/heads/main");
    assert.equal(yield* fileSystem.readFileString(session), "turn 1\nturn 2\n");
    const home = yield* readChat(mac, CHAT);
    assert.deepEqual(content(home), content(later));
    assert.isUndefined(home.thread.handoff);
    assert.equal(home.thread.projectId, before.thread.projectId);
    assert.isNull(home.thread.worktreePath);
    assert.equal(home.checkpointScopes[0]?.cwd, root);
    assert.equal(yield* handoffOf(laptop), "departed");

    const again = yield* move("move-0000-again", mac, laptop);
    assert.equal(again.arrival.root, there);
    assert.deepEqual(content(yield* readChat(laptop, CHAT)), content(home));
  }),
);

live(
  "takes along helpers, files that were sent, and older messages of a branched chat",
  Effect.gen(function* () {
    const { fileSystem, path } = yield* files;
    const mac = yield* makeTestServer("mac");
    const laptop = yield* makeTestServer("laptop");
    const root = yield* makeRepository(mac);
    yield* addProject(mac, "demo", root);
    yield* createThread(mac, { id: "original", projectId: "demo" });
    const picture = {
      type: "image",
      id: createAttachmentId(ThreadId.make("original"))!,
      name: "picture.png",
      mimeType: "image/png",
      sizeBytes: 5,
    } as const;
    const stored = (server: TestServer) =>
      server.run(
        Effect.map(ServerConfig.ServerConfig, ({ attachmentsDir }) =>
          path.join(attachmentsDir, `${picture.id}.png`),
        ),
      );
    yield* fileSystem.makeDirectory(path.dirname(yield* stored(mac)), { recursive: true });
    yield* fileSystem.writeFileString(yield* stored(mac), "bytes");
    const original = { thread: "original", nativeId: NATIVE.replace("1", "2"), cwd: root };
    yield* addExchange(mac, { ...original, ordinal: 1, attachments: [picture] });
    yield* mac.run(
      Effect.flatMap(ThreadManagementService.ThreadManagementService, (threads) =>
        threads.dispatch({
          type: "thread.fork",
          commandId: CommandId.make("fork"),
          sourceThreadId: ThreadId.make("original"),
          targetThreadId: threadId,
          sourcePoint: { type: "run", runId: RunId.make("run:original:1") },
          createdBy: "user",
          creationSource: "web",
        }),
      ),
    );
    yield* addExchange(mac, { ...original, ordinal: 2 });
    yield* createThread(mac, { id: "helper", projectId: "demo" });
    yield* addExchange(mac, {
      thread: "helper",
      ordinal: 1,
      nativeId: NATIVE.replace("1", "3"),
      cwd: root,
    });
    yield* mac.run(
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) => sql`
          UPDATE orchestration_v2_projection_threads
          SET payload_json = json_set(payload_json,
            '$.lineage.parentThreadId', ${CHAT},
            '$.lineage.relationshipToParent', 'subagent',
            '$.lineage.rootThreadId', ${CHAT})
          WHERE thread_id = 'helper'
        `,
      ),
    );
    const before = yield* readChat(mac, CHAT);
    assert.isTrue(before.visibleTurnItems.length > 0);
    const helper = yield* readChat(mac, "helper");

    const { manifest } = yield* move("move-0000-family", mac, laptop);
    assert.deepEqual(manifest.threads.map(String), [CHAT, "helper"]);
    const moved = yield* readChat(laptop, CHAT);
    assert.deepEqual(content(moved), content(before));
    assert.deepEqual(content(yield* readChat(laptop, "helper")), content(helper));
    assert.equal(yield* fileSystem.readFileString(yield* stored(laptop)), "bytes");
    assert.equal((yield* readChat(mac, "helper")).thread.handoff?.state, "departed");
    const support = yield* readChat(laptop, "original");
    assert.isNotNull(support.thread.deletedAt);
    assert.isUndefined((yield* readChat(mac, "original")).thread.handoff);

    const refused = yield* mac.move.check({ threadId: ThreadId.make("helper") }).pipe(Effect.flip);
    assert.equal(refused.reason, "refused");

    yield* move("move-0000-family-back", laptop, mac);
    assert.deepEqual(content(yield* readChat(mac, CHAT)), content(before));
    assert.isNull((yield* readChat(mac, "original")).thread.deletedAt);

    const first = yield* mac.move.check({ threadId: ThreadId.make("original") });
    const there = yield* laptop.move.describe({
      threadId: ThreadId.make("original"),
      project: first.project,
      projectId: null,
    });
    assert.equal(there.copy, "none");
    assert.equal(there.project?.title, "demo");
  }),
);

live(
  "tells the other computer about the chat once and starts nothing there",
  Effect.gen(function* () {
    const mac = yield* makeTestServer("mac");
    const laptop = yield* makeTestServer("laptop");
    yield* makeGitChat(mac);
    const heard = yield* laptop
      .run(
        Effect.flatMap(EventSink.EventSinkV2, (sink) =>
          sink.stream().pipe(
            Stream.map(({ event }) => event.type),
            Stream.take(1),
            Stream.runCollect,
          ),
        ),
      )
      .pipe(Effect.forkChild({ startImmediately: true }));
    yield* Effect.sleep("100 millis");
    yield* move("move-0000-quiet", mac, laptop);
    assert.deepEqual([...(yield* Fiber.join(heard))], ["thread.created"]);
    const [counts] = yield* laptop.run(
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) => sql<{ events: number; effects: number }>`
          SELECT
            (SELECT COUNT(*) FROM orchestration_events WHERE stream_id = ${CHAT}) AS events,
            (SELECT COUNT(*) FROM orchestration_v2_effect_outbox) AS effects
        `,
      ),
    );
    assert.deepEqual(counts, { events: 1, effects: 0 });
  }),
);

live(
  "keeps the chat here when the other computer stops before it took the chat",
  Effect.gen(function* () {
    const mac = yield* makeTestServer("mac");
    const laptop = yield* makeTestServer("laptop");
    yield* makeGitChat(mac);
    const moveId = "move-0000-crash";
    const manifest = yield* packFor(moveId, mac, laptop);
    assert.equal(yield* handoffOf(mac), "departing");
    yield* send(moveId, mac, laptop, manifest);
    yield* laptop.restart;
    assert.equal((yield* laptop.move.status({ moveId })).state, "receiving");
    assert.equal((yield* laptop.move.cancel({ moveId })).state, "cancelled");
    yield* mac.move.release({ moveId });
    assert.isNull(yield* handoffOf(mac));
    const late = yield* laptop.move.commit({ moveId, projectId: null }).pipe(Effect.flip);
    assert.equal(late.reason, "cancelled");
    assert.equal((yield* move("move-0000-retry", mac, laptop)).arrival.threadId, threadId);
  }),
);

live(
  "opens the chat here again when this computer stops while it packs",
  Effect.gen(function* () {
    const mac = yield* makeTestServer("mac");
    const laptop = yield* makeTestServer("laptop");
    yield* makeGitChat(mac);
    yield* packFor("move-0000-cut", mac, laptop);
    yield* mac.restart;
    assert.isNull(yield* handoffOf(mac));
    assert.equal(
      (yield* mac.move.seal({ moveId: "move-0000-cut" }).pipe(Effect.flip)).reason,
      "cancelled",
    );
  }),
);

live(
  "finishes after both computers stopped just after the chat arrived",
  Effect.gen(function* () {
    const mac = yield* makeTestServer("mac");
    const laptop = yield* makeTestServer("laptop");
    yield* makeGitChat(mac);
    const moveId = "move-0000-late";
    const manifest = yield* packFor(moveId, mac, laptop);
    yield* send(moveId, mac, laptop, manifest);
    yield* mac.move.seal({ moveId });
    const arrival = yield* laptop.move.commit({ moveId, projectId: null });
    yield* Effect.all([mac.restart, laptop.restart]);
    assert.equal(yield* handoffOf(mac), "departing");
    const status = yield* laptop.move.status({ moveId });
    assert.deepEqual(status, { state: "committed", arrival });
    assert.deepEqual(yield* laptop.move.commit({ moveId, projectId: null }), arrival);
    assert.equal((yield* laptop.move.cancel({ moveId })).state, "committed");
    yield* mac.move.finish({ moveId, arrival });
    yield* mac.move.finish({ moveId, arrival });
    assert.equal(yield* handoffOf(mac), "departed");
    assert.isNull(yield* handoffOf(laptop));
    assert.equal((yield* mac.move.release({ moveId }).pipe(Effect.flip)).reason, "refused");
  }),
);

live(
  "never mixes two copies that both went on",
  Effect.gen(function* () {
    const { fileSystem } = yield* files;
    const mac = yield* makeTestServer("mac");
    const laptop = yield* makeTestServer("laptop");
    const { root, session } = yield* makeGitChat(mac);
    yield* move("move-0000-first", mac, laptop);
    yield* fileSystem.writeFileString(session, "turn 1\nelsewhere\n");
    const moveId = "move-0000-both";
    const manifest = yield* packFor(moveId, laptop, mac);
    yield* send(moveId, laptop, mac, manifest);
    yield* laptop.move.seal({ moveId });
    const program = yield* mac.move.commit({ moveId, projectId: null }).pipe(Effect.flip);
    assert.equal(program.reason, "both-changed");
    yield* fileSystem.writeFileString(session, "turn 1\n");
    yield* addExchange(mac, { thread: CHAT, ordinal: 2, nativeId: NATIVE, cwd: root });
    const messages = yield* mac.move.commit({ moveId, projectId: null }).pipe(Effect.flip);
    assert.equal(messages.reason, "both-changed");
    assert.equal(yield* handoffOf(mac), "departed");
    yield* mac.move.cancel({ moveId });
    yield* laptop.move.release({ moveId });
    assert.isNull(yield* handoffOf(laptop));
  }),
);

live(
  "refuses a chat that still works and a chat that is already open there",
  Effect.gen(function* () {
    const mac = yield* makeTestServer("mac");
    const laptop = yield* makeTestServer("laptop");
    const { root } = yield* makeGitChat(mac);
    yield* move("move-0000-one", mac, laptop);
    const gone = yield* mac.move.check({ threadId }).pipe(Effect.flip);
    assert.include(gone.message, "laptop");

    const other = yield* makeTestServer("other");
    yield* makeGitChat(other);
    const manifest = yield* packFor("move-0000-two", other, laptop);
    yield* send("move-0000-two", other, laptop, manifest);
    const open = yield* laptop.move
      .commit({ moveId: "move-0000-two", projectId: null })
      .pipe(Effect.flip);
    assert.equal(open.reason, "both-changed");

    yield* createThread(mac, { id: "busy", projectId: "demo" });
    yield* addExchange(mac, {
      thread: "busy",
      ordinal: 1,
      nativeId: "99999999-2222-4333-8444-555555555555",
      cwd: root,
      status: "running",
    });
    const busy = ThreadId.make("busy");
    assert.equal((yield* mac.move.check({ threadId: busy })).blocked?.reason, "busy");
    const running = yield* mac.move
      .prepare({ moveId: "move-0000-busy", threadId: busy, to: label(laptop), known: [] })
      .pipe(Effect.flip);
    assert.equal(running.reason, "busy");
    assert.isUndefined((yield* readChat(mac, "busy")).thread.handoff);
  }),
);

live(
  "gives the chat its own working copy when the project is already there",
  Effect.gen(function* () {
    const { fileSystem, path } = yield* files;
    const mac = yield* makeTestServer("mac");
    const laptop = yield* makeTestServer("laptop");
    const { root } = yield* makeGitChat(mac);
    const clone = path.join(laptop.root, "clone");
    yield* git(laptop.root, ["clone", "--quiet", root, clone]);
    yield* fileSystem.writeFileString(path.join(clone, "a.txt"), "work of the owner\n");
    yield* addProject(laptop, "their-demo", clone);
    const { arrival } = yield* move("move-0000-tree", mac, laptop);
    assert.equal(arrival.projectId, "their-demo");
    assert.notEqual(arrival.root, clone);
    assert.equal(yield* fileSystem.readFileString(path.join(arrival.root, "a.txt")), "two\n");
    assert.equal(
      yield* fileSystem.readFileString(path.join(clone, "a.txt")),
      "work of the owner\n",
    );
    yield* fileSystem.writeFileString(path.join(root, "a.txt"), "changed here since\n");
    const back = yield* move("move-0000-tree-back", laptop, mac);
    assert.notEqual(back.arrival.root, root);
    assert.equal(
      yield* fileSystem.readFileString(path.join(root, "a.txt")),
      "changed here since\n",
    );
    assert.equal(yield* fileSystem.readFileString(path.join(back.arrival.root, "a.txt")), "two\n");
  }),
);

live(
  "copies a folder without Git and keeps files that differ",
  Effect.gen(function* () {
    const { fileSystem, path } = yield* files;
    const mac = yield* makeTestServer("mac");
    const laptop = yield* makeTestServer("laptop");
    const root = path.join(mac.root, "notes");
    yield* fileSystem.makeDirectory(path.join(root, "node_modules"), { recursive: true });
    yield* fileSystem.makeDirectory(path.join(root, "sub folder"));
    yield* fileSystem.writeFileString(path.join(root, "sub folder", "plan.md"), "plan 1");
    yield* fileSystem.writeFileString(path.join(root, "old.md"), "old");
    yield* fileSystem.writeFileString(path.join(root, "id_rsa"), "key");
    yield* fileSystem.writeFileString(path.join(root, "node_modules", "x.js"), "x");
    yield* addProject(mac, "notes", root);
    yield* createThread(mac, { id: CHAT, projectId: "notes" });
    yield* addExchange(mac, { thread: CHAT, ordinal: 1, nativeId: NATIVE, cwd: root });

    const { arrival, manifest } = yield* move("move-0000-folder", mac, laptop);
    assert.sameMembers(
      manifest.left.map(({ what }) => what),
      ["id_rsa", "node_modules"],
    );
    const plan = path.join("sub folder", "plan.md");
    assert.equal(yield* fileSystem.readFileString(path.join(arrival.root, plan)), "plan 1");
    yield* fileSystem.writeFileString(path.join(arrival.root, plan), "plan 2");
    yield* fileSystem.writeFileString(path.join(arrival.root, "more.md"), "more");
    yield* fileSystem.remove(path.join(arrival.root, "old.md"));
    yield* fileSystem.writeFileString(path.join(root, plan), "my own change");

    const back = yield* move("move-0000-folder-back", laptop, mac);
    assert.equal(back.arrival.root, root);
    assert.equal(yield* fileSystem.readFileString(path.join(root, plan)), "plan 2");
    assert.equal(yield* fileSystem.readFileString(path.join(root, "more.md")), "more");
    assert.isFalse(yield* fileSystem.exists(path.join(root, "old.md")));
    assert.equal(yield* fileSystem.readFileString(path.join(root, "id_rsa")), "key");
    assert.deepEqual(back.arrival.replaced, [plan]);
    const kept = yield* fileSystem.readDirectory(back.arrival.replacedIn!);
    const copy = kept.find((name) => name.endsWith("plan.md"))!;
    assert.equal(
      yield* fileSystem.readFileString(path.join(back.arrival.replacedIn!, copy)),
      "my own change",
    );
  }),
);

live(
  "takes everything back when the chat cannot be stored",
  Effect.gen(function* () {
    const { fileSystem, path } = yield* files;
    const mac = yield* makeTestServer("mac");
    const laptop = yield* makeTestServer("laptop");
    yield* makeGitChat(mac);
    yield* laptop.run(
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) => sql`
          CREATE TRIGGER refuse_moves BEFORE INSERT ON orchestration_v2_projection_messages
          BEGIN SELECT RAISE(ABORT, 'full'); END
        `,
      ),
    );
    const moveId = "move-0000-undo";
    const manifest = yield* packFor(moveId, mac, laptop);
    yield* send(moveId, mac, laptop, manifest);
    const failed = yield* laptop.move.commit({ moveId, projectId: null }).pipe(Effect.flip);
    assert.equal(failed.reason, "failed");
    assert.isEmpty(yield* fileSystem.readDirectory(path.join(laptop.root, "base", "projects")));
    const sessions = path.join(laptop.home, ".claude", "projects");
    for (const folder of yield* fileSystem.readDirectory(sessions)) {
      const left = yield* fileSystem.readDirectory(path.join(sessions, folder), {
        recursive: true,
      });
      assert.isEmpty(left.filter((name) => name.endsWith(".jsonl")));
    }
    yield* laptop.run(Effect.flatMap(SqlClient.SqlClient, (sql) => sql`DROP TRIGGER refuse_moves`));
    yield* laptop.move.commit({ moveId, projectId: null });
    assert.isNull(yield* handoffOf(laptop));
  }),
);

live(
  "knows for every table with a chat in it whether it moves",
  Effect.gen(function* () {
    const server = yield* makeTestServer("mac");
    const rows = yield* server.run(
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) => sql<{ name: string }>`
          SELECT DISTINCT tables.name FROM sqlite_schema AS tables
          JOIN pragma_table_info(tables.name) AS columns
          WHERE tables.type = 'table' AND columns.name LIKE '%thread_id'
          ORDER BY tables.name
        `,
      ),
    );
    const known = new Set([
      ...MOVED_TABLES.map(({ table }) => table),
      ...Object.keys(TABLES_THAT_STAY),
    ]);
    assert.isEmpty(rows.map(({ name }) => name).filter((name) => !known.has(name)));
  }),
);

it("keeps files with keys and passwords on their computer", () => {
  for (const file of [".env", "app/.env.local", ".npmrc", "keys/server.pem", ".ssh/config"]) {
    assert.isTrue(isPrivateFile(file), file);
  }
  for (const file of [".env.example", "environment.ts", "keyboard.md", "src/key.ts"]) {
    assert.isFalse(isPrivateFile(file), file);
  }
});
