import { assert, it } from "@effect/vitest";
import {
  CheckpointId,
  CheckpointRef,
  CheckpointScopeId,
  CommandId,
  type OrchestrationV2Command,
  ProjectId,
  ThreadId,
} from "@marion-code/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../../config.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as HandoffGit from "../../peer/handoff/HandoffGit.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import { makeVcsDriverShape } from "../../vcs/GitVcsDriver.ts";
import {
  commitOn,
  addExchange,
  addProject,
  CHAT,
  createThread,
  files,
  git,
  handoffOf,
  label,
  live,
  makeGitChat,
  makeRepository,
  makeTestServer,
  move,
  NATIVE,
  packChat,
  packFor,
  send,
  setState,
  STATE_REF,
  type TestServer,
  threadId,
  writeSession,
} from "./chatMove.testkit.ts";
import { claudeProjectFolder } from "./chatMoveSessions.ts";
import { openJournal, undoJournal } from "./fileJournal.ts";
import { isPrivateFile } from "./privateFiles.ts";

const SECRET = "TOP-SECRET-VALUE";

const sqlOn = <A, E>(server: TestServer, use: (sql: SqlClient.SqlClient) => Effect.Effect<A, E>) =>
  server.run(Effect.flatMap(SqlClient.SqlClient, use));

const dispatch = (server: TestServer, command: OrchestrationV2Command) =>
  server.run(
    Effect.flatMap(ThreadManagementService.ThreadManagementService, (threads) =>
      threads.dispatch(command),
    ),
  );
const deleteChat = (server: TestServer, id: string) =>
  dispatch(server, {
    type: "thread.delete",
    commandId: CommandId.make(`delete:${id}`),
    threadId: ThreadId.make(id),
  });

const stateFolder = (server: TestServer) =>
  server.run(Effect.map(ServerConfig.ServerConfig, ({ stateDir }) => stateDir));

const capture = (server: TestServer, cwd: string, checkpointRef: string) =>
  server.run(
    Effect.flatMap(makeVcsDriverShape(), (driver) =>
      driver.checkpoints!.captureCheckpoint({
        cwd,
        checkpointRef: CheckpointRef.make(checkpointRef),
      }),
    ),
  );

const makeFolderChat = Effect.fn(function* (server: TestServer) {
  const { fileSystem, path } = yield* files;
  const root = path.join(server.root, "notes");
  yield* fileSystem.makeDirectory(root);
  yield* fileSystem.writeFileString(path.join(root, "plan.md"), "v1");
  yield* addProject(server, "notes", root);
  yield* createThread(server, { id: CHAT, projectId: "notes" });
  yield* addExchange(server, { thread: CHAT, ordinal: 1, nativeId: NATIVE, cwd: root });
  const session = yield* writeSession(server, root, "turn 1\n");
  return { root, session };
});

/** Every file content that the repository holds in any commit, state or leftover object. */
const allObjects = Effect.fn(function* (root: string) {
  const list = yield* git(root, ["cat-file", "--batch-check", "--batch-all-objects"]);
  const blobs = list.split("\n").flatMap((entry) => {
    const [id = "", type] = entry.split(" ");
    return type === "blob" ? [id] : [];
  });
  return (yield* Effect.forEach(blobs, (id) => git(root, ["cat-file", "blob", id]))).join("\n");
});

live(
  "refuses a move without a real number and touches nothing",
  Effect.gen(function* () {
    const { fileSystem } = yield* files;
    const mac = yield* makeTestServer("mac");
    const laptop = yield* makeTestServer("laptop");
    yield* makeGitChat(mac);
    const manifest = yield* packFor("move-0000-real", mac, laptop);
    const folder = yield* stateFolder(laptop);
    const before = yield* fileSystem.readDirectory(folder);
    for (const moveId of ["", "..", ".", "a/b", "../../..", "move-0000-real/.."]) {
      const there = laptop.move;
      for (const ask of [
        there.cancel({ moveId }),
        there.release({ moveId }),
        there.seal({ moveId }),
        there.status({ moveId }),
        there.commit({ moveId, projectId: null }),
        there.prepare({ moveId, threadId, to: label(mac), known: [] }),
        there.begin({ manifest: { ...manifest, moveId } }),
        there.writePart(moveId, "rows", Stream.make(new Uint8Array([1]))),
        there.readPart(moveId, "rows").pipe(Stream.runDrain),
      ]) {
        assert.include(["failed", "cancelled"], (yield* Effect.flip(ask)).reason, moveId);
      }
    }
    assert.sameMembers(yield* fileSystem.readDirectory(folder), before);
    assert.equal((yield* laptop.move.status({ moveId: "move-0000-none" })).state, "none");
  }),
);

live(
  "keeps one open copy when a power loss undoes the last writes of the first computer",
  Effect.gen(function* () {
    const mac = yield* makeTestServer("mac");
    const laptop = yield* makeTestServer("laptop");
    yield* makeGitChat(mac);
    const moveId = "move-0000-power";
    yield* send(moveId, mac, laptop, yield* packFor(moveId, mac, laptop));
    yield* mac.move.seal({ moveId });
    const arrival = yield* commitOn(laptop, { moveId, projectId: null });
    yield* setState(mac, moveId, "source", "ready");
    yield* sqlOn(mac, (sql) => sql`UPDATE chat_moves SET updated_at = '2000-01-01T00:00:00.000Z'`);
    yield* mac.restart;
    assert.equal(yield* handoffOf(mac), "departing");
    assert.isNull(yield* handoffOf(laptop));
    yield* mac.move.finish({ moveId, arrival });
    assert.equal(yield* handoffOf(mac), "departed");
  }),
);

live(
  "closes a copy that opened again although the other computer has the chat",
  Effect.gen(function* () {
    const mac = yield* makeTestServer("mac");
    const laptop = yield* makeTestServer("laptop");
    const { root } = yield* makeGitChat(mac);
    const moveId = "move-0000-opened";
    yield* send(moveId, mac, laptop, yield* packFor(moveId, mac, laptop));
    yield* mac.move.seal({ moveId });
    const arrival = yield* commitOn(laptop, { moveId, projectId: null });
    yield* mac.move.release({ moveId });
    assert.isNull(yield* handoffOf(mac));
    yield* addExchange(mac, { thread: CHAT, ordinal: 2, nativeId: NATIVE, cwd: root });
    const both = yield* mac.move.finish({ moveId, arrival }).pipe(Effect.flip);
    assert.equal(both.reason, "both-changed");
    assert.isNull(yield* handoffOf(mac));
    yield* sqlOn(mac, (sql) =>
      Effect.all(
        [
          sql`DELETE FROM orchestration_v2_projection_messages WHERE message_id LIKE '%:2:%'`,
          sql`DELETE FROM orchestration_v2_projection_turn_items WHERE turn_item_id LIKE '%:2:%'`,
          sql`DELETE FROM orchestration_v2_projection_runs WHERE run_id LIKE '%:2'`,
        ],
        { discard: true },
      ),
    );
    yield* mac.move.finish({ moveId, arrival });
    assert.equal(yield* handoffOf(mac), "departed");
  }),
);

live(
  "waits for the disk before it says that a step is done",
  Effect.gen(function* () {
    const mac = yield* makeTestServer("mac");
    const laptop = yield* makeTestServer("laptop");
    const { session } = yield* makeGitChat(mac);
    const walOf = (server: TestServer) =>
      sqlOn(server, (sql) => sql<{ file: string }>`PRAGMA database_list`).pipe(
        Effect.map(([main]) => `${main!.file}-wal`),
      );
    const [here, there] = [yield* walOf(mac), yield* walOf(laptop)];
    const moveId = "move-0000-disk";
    yield* send(moveId, mac, laptop, yield* packFor(moveId, mac, laptop));
    assert.isFalse(mac.synced.has(here));
    yield* mac.move.seal({ moveId });
    assert.isTrue(mac.synced.has(here));
    laptop.synced.clear();
    const arrival = yield* commitOn(laptop, { moveId, projectId: null });
    assert.isTrue(laptop.synced.has(there));
    const { path } = yield* files;
    const placed = path.join(
      laptop.home,
      ".claude",
      "projects",
      claudeProjectFolder(arrival.root)!,
      path.basename(session),
    );
    assert.isTrue(laptop.synced.has(placed));
    assert.isTrue(laptop.synced.has(path.join(arrival.root, "new.txt")));
    mac.synced.clear();
    yield* mac.move.finish({ moveId, arrival });
    assert.isTrue(mac.synced.has(here));
  }),
);

live(
  "never writes over a file here that Git ignores",
  Effect.gen(function* () {
    const { fileSystem, path } = yield* files;
    for (const [at, taken, kept] of [
      ["1", "local.json", "local.json"],
      ["2", "cache/deep/data.json", "cache"],
    ] as const) {
      const mac = yield* makeTestServer("mac");
      const laptop = yield* makeTestServer("laptop");
      const { root } = yield* makeGitChat(mac);
      yield* fileSystem.writeFileString(path.join(root, ".git", "info", "exclude"), `${kept}\n`);
      yield* fileSystem.writeFileString(path.join(root, kept), "mine");
      const { arrival } = yield* move(`move-0000-ignored${at}`, mac, laptop);
      const file = path.join(arrival.root, taken);
      yield* fileSystem.makeDirectory(path.dirname(file), { recursive: true });
      yield* fileSystem.writeFileString(file, "theirs");
      yield* git(arrival.root, ["add", "-f", taken]);
      yield* git(arrival.root, ["commit", "--quiet", "-m", "add"]);
      const back = yield* move(`move-0000-ignored${at}-back`, laptop, mac);
      assert.equal(yield* fileSystem.readFileString(path.join(root, kept)), "mine");
      assert.notEqual(back.arrival.root, root);
      assert.equal(yield* fileSystem.readFileString(path.join(back.arrival.root, taken)), "theirs");
    }
  }),
);

live(
  "keeps what another program added to the memory of the AI here",
  Effect.gen(function* () {
    const { fileSystem, path } = yield* files;
    const mac = yield* makeTestServer("mac");
    const laptop = yield* makeTestServer("laptop");
    const { session } = yield* makeFolderChat(mac);
    yield* move("move-0000-memory", mac, laptop);
    yield* deleteChat(mac, CHAT);
    yield* fileSystem.writeFileString(session, "turn 1\nmore from the terminal\n");
    const { arrival } = yield* move("move-0000-memory-back", laptop, mac);
    assert.equal(yield* fileSystem.readFileString(session), "turn 1\n");
    assert.include([...arrival.replaced], session);
    const kept = yield* fileSystem.readDirectory(arrival.replacedIn!);
    const texts = yield* Effect.forEach(kept, (name) =>
      fileSystem.readFileString(path.join(arrival.replacedIn!, name)),
    );
    assert.include(texts, "turn 1\nmore from the terminal\n");
  }),
);

live(
  "comes home after an update of Marion, and tells before the transfer when it cannot",
  Effect.gen(function* () {
    const mac = yield* makeTestServer("mac");
    const laptop = yield* makeTestServer("laptop");
    const { root } = yield* makeGitChat(mac);
    yield* move("move-0000-old", mac, laptop);
    for (const server of [mac, laptop]) {
      yield* sqlOn(server, (sql) =>
        Effect.all(
          [
            sql`ALTER TABLE orchestration_v2_projection_runs ADD COLUMN extra TEXT DEFAULT 'x'`,
            sql`UPDATE orchestration_v2_projection_messages
              SET payload_json = json_set(payload_json, '$.newField', 1)`,
          ],
          { discard: true },
        ),
      );
    }
    yield* move("move-0000-old-back", laptop, mac);
    assert.isNull(yield* handoffOf(mac));

    yield* move("move-0000-out-again", mac, laptop);
    yield* addExchange(mac, { thread: CHAT, ordinal: 2, nativeId: NATIVE, cwd: root });
    const { history, project } = yield* laptop.move.check({ threadId });
    const there = yield* mac.move.describe({ threadId, history, project, projectId: null });
    assert.equal(there.blocked?.reason, "both-changed");
  }),
);

live(
  "sends no keys or passwords, from no place that Git keeps them in",
  Effect.gen(function* () {
    const { fileSystem, path } = yield* files;
    const mac = yield* makeTestServer("mac");
    const laptop = yield* makeTestServer("laptop");
    const root = yield* makeRepository(mac);
    const write = (name: string, text: string) =>
      fileSystem.writeFileString(path.join(root, name), text);
    yield* write("tracked.env", "PUBLIC=1\n");
    yield* write(".gitignore", "prod.env\n");
    yield* git(root, ["add", "."]);
    yield* git(root, ["commit", "--quiet", "-m", "settings"]);
    yield* addProject(mac, "demo", root);
    yield* createThread(mac, { id: CHAT, projectId: "demo", branch: "main" });

    yield* write(".env", `${SECRET} in a state\n`);
    yield* write("a.txt", "state\n");
    yield* capture(mac, root, STATE_REF);
    yield* addExchange(mac, {
      thread: CHAT,
      ordinal: 1,
      nativeId: NATIVE,
      cwd: root,
      checkpointRef: STATE_REF,
    });
    const helperRef = "refs/t3/orchestration-v2/checkpoints/helper/1";
    yield* write("server.key", `${SECRET} of a helper\n`);
    yield* capture(mac, root, helperRef);
    yield* fileSystem.remove(path.join(root, "server.key"));
    yield* createThread(mac, { id: "helper", projectId: "demo" });
    yield* addExchange(mac, {
      thread: "helper",
      ordinal: 1,
      nativeId: NATIVE.replace("1", "3"),
      cwd: root,
      checkpointRef: helperRef,
    });
    yield* sqlOn(
      mac,
      (sql) => sql`
        UPDATE orchestration_v2_projection_threads
        SET payload_json = json_set(payload_json,
          '$.lineage.parentThreadId', ${CHAT},
          '$.lineage.relationshipToParent', 'subagent',
          '$.lineage.rootThreadId', ${CHAT})
        WHERE thread_id = 'helper'
      `,
    );
    yield* write(".npmrc", `${SECRET} staged\n`);
    yield* git(root, ["add", ".npmrc"]);
    yield* write("prod.env", `${SECRET} forced\n`);
    yield* git(root, ["add", "-f", "prod.env"]);
    yield* write("tracked.env", `${SECRET} changed\n`);
    yield* write("a.txt", "work\n");

    const { arrival, manifest } = yield* move("move-0000-secret", mac, laptop);
    assert.notInclude(yield* allObjects(arrival.root), SECRET);
    assert.equal(
      yield* fileSystem.readFileString(path.join(arrival.root, "tracked.env")),
      "PUBLIC=1\n",
    );
    assert.equal(yield* fileSystem.readFileString(path.join(arrival.root, "a.txt")), "work\n");
    assert.equal(yield* git(arrival.root, ["show", `${STATE_REF}:a.txt`]), "state");
    assert.equal(yield* git(arrival.root, ["show", `${helperRef}:a.txt`]), "state");
    const left = manifest.left.map(({ what }) => what);
    assert.includeMembers(left, [
      ".env",
      ".npmrc",
      "prod.env",
      "tracked.env",
      "Older versions of server.key",
    ]);

    yield* fileSystem.writeFileString(path.join(arrival.root, "a.txt"), "more work\n");
    const back = yield* move("move-0000-secret-back", laptop, mac);
    assert.equal(back.arrival.root, root);
    assert.equal(yield* fileSystem.readFileString(path.join(root, "a.txt")), "more work\n");
    for (const [name, text] of [
      [".env", "in a state"],
      [".npmrc", "staged"],
      ["prod.env", "forced"],
      ["tracked.env", "changed"],
    ] as const) {
      assert.equal(yield* fileSystem.readFileString(path.join(root, name)), `${SECRET} ${text}\n`);
    }
    assert.include(yield* git(root, ["show", `${STATE_REF}:.env`]), SECRET);
  }),
);

live(
  "leaves an older state here when its commit holds a password",
  Effect.gen(function* () {
    const { fileSystem, path } = yield* files;
    const mac = yield* makeTestServer("mac");
    const laptop = yield* makeTestServer("laptop");
    const root = yield* makeRepository(mac);
    yield* fileSystem.writeFileString(path.join(root, ".env"), `${SECRET}\n`);
    yield* git(root, ["add", "."]);
    yield* git(root, ["commit", "--quiet", "-m", "oops"]);
    yield* capture(mac, root, STATE_REF);
    yield* git(root, ["reset", "--quiet", "--hard", "HEAD~1"]);
    yield* addProject(mac, "demo", root);
    yield* createThread(mac, { id: CHAT, projectId: "demo", branch: "main" });
    yield* addExchange(mac, {
      thread: CHAT,
      ordinal: 1,
      nativeId: NATIVE,
      cwd: root,
      checkpointRef: STATE_REF,
    });
    const { arrival, manifest } = yield* move("move-0000-amended", mac, laptop);
    assert.notInclude(yield* allObjects(arrival.root), SECRET);
    assert.include(
      manifest.left.map(({ what }) => what),
      "Some older versions of files",
    );
  }),
);

live(
  "keeps newer work in a folder that the other computer did not touch",
  Effect.gen(function* () {
    const { fileSystem, path } = yield* files;
    const mac = yield* makeTestServer("mac");
    const laptop = yield* makeTestServer("laptop");
    const { root } = yield* makeFolderChat(mac);
    yield* fileSystem.writeFileString(path.join(root, "gone.md"), "old");
    yield* fileSystem.makeDirectory(path.join(root, ".config", "gh"), { recursive: true });
    yield* fileSystem.writeFileString(path.join(root, ".config", "gh", "hosts.yml"), SECRET);
    const { arrival } = yield* move("move-0000-newer", mac, laptop);
    assert.isFalse(yield* fileSystem.exists(path.join(arrival.root, ".config", "gh", "hosts.yml")));
    yield* fileSystem.writeFileString(path.join(arrival.root, "there.md"), "from there");
    yield* fileSystem.writeFileString(path.join(root, "plan.md"), "v2, newer here");
    yield* fileSystem.remove(path.join(root, "gone.md"));
    const back = yield* move("move-0000-newer-back", laptop, mac);
    assert.equal(back.arrival.root, root);
    assert.equal(yield* fileSystem.readFileString(path.join(root, "plan.md")), "v2, newer here");
    assert.isFalse(yield* fileSystem.exists(path.join(root, "gone.md")));
    assert.equal(yield* fileSystem.readFileString(path.join(root, "there.md")), "from there");
  }),
);

live(
  "refuses to delete or rewind a chat while it moves, and ends a move of a deleted chat",
  Effect.gen(function* () {
    const mac = yield* makeTestServer("mac");
    const laptop = yield* makeTestServer("laptop");
    yield* makeGitChat(mac);
    const moveId = "move-0000-delete";
    yield* send(moveId, mac, laptop, yield* packFor(moveId, mac, laptop));
    const rewind = {
      type: "checkpoint.rollback",
      commandId: CommandId.make("rewind"),
      threadId,
      scopeId: CheckpointScopeId.make(`scope:${CHAT}:1`),
      checkpointId: CheckpointId.make(`checkpoint:${CHAT}:1`),
      restoreFiles: false,
    } as const;
    for (const command of [deleteChat(mac, CHAT), dispatch(mac, rewind)]) {
      assert.include(String(yield* Effect.flip(command)), "is moving to laptop");
    }
    yield* mac.move.seal({ moveId });
    const arrival = yield* commitOn(laptop, { moveId, projectId: null });
    const at = "2026-01-01T00:00:00.000Z";
    yield* sqlOn(
      mac,
      (sql) => sql`
        UPDATE orchestration_v2_projection_threads
        SET deleted_at = ${at}, payload_json = json_set(payload_json, '$.deletedAt', ${at})
        WHERE thread_id = ${CHAT}
      `,
    );
    yield* mac.move.finish({ moveId, arrival });
    assert.isNull(yield* handoffOf(laptop));
    const again = { ...rewind, commandId: CommandId.make("rewind-there") };
    yield* move("move-0000-delete-on", laptop, mac);
    assert.include(String(yield* Effect.flip(dispatch(laptop, again))), "moved to mac");
    yield* deleteChat(laptop, CHAT);
  }),
);

live(
  "does not leave with a chat that went on while its files were on their way",
  Effect.gen(function* () {
    const { fileSystem } = yield* files;
    const mac = yield* makeTestServer("mac");
    const laptop = yield* makeTestServer("laptop");
    const { root, session } = yield* makeGitChat(mac);
    const program = "move-0000-program";
    yield* send(program, mac, laptop, yield* packFor(program, mac, laptop));
    yield* fileSystem.writeFileString(session, "turn 1\nturn 2\n");
    assert.equal((yield* mac.move.seal({ moveId: program }).pipe(Effect.flip)).reason, "busy");
    yield* mac.move.release({ moveId: program });
    const message = "move-0000-message";
    yield* send(message, mac, laptop, yield* packFor(message, mac, laptop));
    yield* addExchange(mac, { thread: CHAT, ordinal: 2, nativeId: NATIVE, cwd: root });
    assert.equal((yield* mac.move.seal({ moveId: message }).pipe(Effect.flip)).reason, "busy");
    yield* mac.move.release({ moveId: message });
    assert.isNull(yield* handoffOf(mac));
  }),
);

live(
  "does not give up a move while its files still flow",
  Effect.gen(function* () {
    const { fileSystem, path } = yield* files;
    const mac = yield* makeTestServer("mac");
    const laptop = yield* makeTestServer("laptop");
    const { root } = yield* makeFolderChat(mac);
    const noise = Array.from({ length: 60_000 }, (_, index) => `${(index * 7919) % 104_729}`);
    yield* fileSystem.writeFileString(path.join(root, "big.txt"), noise.join("\n"));
    const moveId = "move-0000-slow";
    const manifest = yield* packFor(moveId, mac, laptop);
    yield* laptop.move.begin({ manifest });
    const old = "2000-01-01T00:00:00.000Z";
    const age = (server: TestServer) =>
      sqlOn(server, (sql) => sql`UPDATE chat_moves SET updated_at = ${old}`);
    const ageOf = (server: TestServer) =>
      sqlOn(server, (sql) => sql<{ updated_at: string }>`SELECT updated_at FROM chat_moves`).pipe(
        Effect.map(([row]) => row!.updated_at),
      );
    let chunks = 0;
    let time = 0;
    const real = yield* Clock.Clock;
    const slow: Clock.Clock = Object.create(real, {
      currentTimeMillis: { value: Effect.sync(() => (time += 2 * 60_000)) },
    });
    yield* laptop.move
      .writePart(
        moveId,
        "archive",
        mac.move.readPart(moveId, "archive").pipe(
          Stream.tap(() => {
            chunks += 1;
            return chunks === 1 ? Effect.all([age(mac), age(laptop)]) : Effect.void;
          }),
        ),
      )
      .pipe(Effect.provideService(Clock.Clock, slow));
    assert.isAbove(chunks, 1);
    assert.notEqual(yield* ageOf(mac), old);
    assert.notEqual(yield* ageOf(laptop), old);
  }),
);

live(
  "takes a commit back that was cut off, also what it made, and can then go on",
  Effect.gen(function* () {
    const { fileSystem, path } = yield* files;
    const mac = yield* makeTestServer("mac");
    const laptop = yield* makeTestServer("laptop");
    yield* makeFolderChat(mac);
    const moveId = "move-0000-cut-off";
    yield* send(moveId, mac, laptop, yield* packFor(moveId, mac, laptop));
    yield* mac.move.seal({ moveId });

    const made = path.join(laptop.root, "base", "projects", "notes");
    yield* fileSystem.makeDirectory(made, { recursive: true });
    yield* fileSystem.writeFileString(path.join(made, "plan.md"), "half");
    yield* addProject(laptop, "made", made);
    const mine = path.join(laptop.root, "mine.txt");
    yield* fileSystem.writeFileString(mine, "mine");
    const safety = path.join(yield* stateFolder(laptop), "chat-moves", moveId, "safety");
    const cutOff = Effect.gen(function* () {
      const journal = yield* openJournal(safety);
      yield* fileSystem.writeFileString(path.join(laptop.root, "new.txt"), "theirs");
      yield* journal.place(path.join(laptop.root, "new.txt"), mine);
      yield* sqlOn(
        laptop,
        (sql) => sql`
          UPDATE chat_moves SET state = 'placing', detail_json = json_set(detail_json,
            '$.createdFolder', ${made}, '$.createdProject', 'made')
          WHERE move_id = ${moveId}
        `,
      );
    });
    const project = laptop.run(
      Effect.flatMap(ProjectService.ProjectService, (projects) =>
        projects.getById(ProjectId.make("made")),
      ),
    );
    yield* cutOff;
    yield* laptop.restart;
    assert.equal(yield* fileSystem.readFileString(mine), "mine");
    assert.isFalse(yield* fileSystem.exists(made));
    assert.equal((yield* project)._tag, "None");

    yield* cutOff;
    const arrival = yield* commitOn(laptop, { moveId, projectId: null });
    assert.equal(yield* fileSystem.readFileString(mine), "mine");
    assert.equal(yield* fileSystem.readFileString(path.join(arrival.root, "plan.md")), "v1");
  }),
);

live(
  "keeps the only older version of a file when it cannot be put back",
  Effect.gen(function* () {
    const { fileSystem, path } = yield* files;
    const mac = yield* makeTestServer("mac");
    const laptop = yield* makeTestServer("laptop");
    yield* makeFolderChat(mac);
    const moveId = "move-0000-stuck";
    yield* send(moveId, mac, laptop, yield* packFor(moveId, mac, laptop));
    const folder = path.join(laptop.root, "folder");
    yield* fileSystem.makeDirectory(folder);
    const mine = path.join(folder, "mine.txt");
    yield* fileSystem.writeFileString(mine, "mine");
    const safety = path.join(yield* stateFolder(laptop), "chat-moves", moveId, "safety");
    const journal = yield* openJournal(safety);
    yield* journal.place(mine, mine);
    yield* fileSystem.remove(folder, { recursive: true });
    yield* fileSystem.writeFileString(folder, "in the way");
    assert.isFalse(yield* undoJournal(safety));
    yield* setState(laptop, moveId, "target", "placing");
    yield* laptop.restart;
    const stopped = yield* laptop.move.cancel({ moveId });
    assert.deepEqual(stopped, { state: "cancelled", arrival: null, keptIn: safety });
    assert.deepEqual(yield* laptop.move.cancel({ moveId }), stopped);
    const kept = (yield* fileSystem.readDirectory(safety)).find((name) => name.endsWith(".txt"))!;
    assert.equal(yield* fileSystem.readFileString(path.join(safety, kept)), "mine");
  }),
);

live(
  "tells before the move what is only on this computer",
  Effect.gen(function* () {
    const { fileSystem, path } = yield* files;
    const mac = yield* makeTestServer("mac");
    const { root, session } = yield* makeGitChat(mac);
    yield* git(root, ["branch", "merged"]);
    yield* git(root, ["checkout", "--quiet", "-b", "idea"]);
    yield* git(root, ["commit", "--quiet", "-a", "-m", "only here"]);
    yield* git(root, ["checkout", "--quiet", "main"]);
    yield* fileSystem.writeFileString(path.join(root, "a.txt"), "aside\n");
    yield* git(root, ["stash", "--quiet"]);
    yield* fileSystem.writeFileString(path.join(root, ".gitattributes"), "*.bin filter=lfs\n");
    yield* fileSystem.writeFileString(path.join(root, "big.bin"), "pointer");
    for (const [key, value] of [
      ["process", ""],
      ["clean", "cat"],
      ["required", "false"],
    ] as const) {
      yield* git(root, ["config", `filter.lfs.${key}`, value]);
    }
    yield* git(root, ["add", "."]);
    yield* fileSystem.remove(session);
    yield* createThread(mac, { id: "helper", projectId: "demo", worktreePath: "/elsewhere" });
    yield* sqlOn(
      mac,
      (sql) => sql`
        UPDATE orchestration_v2_projection_threads
        SET payload_json = json_set(payload_json,
          '$.lineage.parentThreadId', ${CHAT}, '$.lineage.relationshipToParent', 'subagent')
        WHERE thread_id = 'helper'
      `,
    );
    const left = (yield* mac.move.check({ threadId })).left.map(({ what }) => what);
    assert.includeMembers(left, [
      "The branch “idea”",
      "Changes that were set aside (1)",
      "Large files kept with Git LFS",
      "The memory of the AI for this chat",
      "The separate folder of the helper “Chat helper”",
    ]);
    assert.notInclude(left, "The branch “merged”");
  }),
);

live(
  "goes on packing when the one who asked goes away",
  Effect.gen(function* () {
    const mac = yield* makeTestServer("mac");
    const laptop = yield* makeTestServer("laptop");
    yield* makeGitChat(mac);
    const input = { moveId: "move-0000-away", threadId, to: label(laptop), known: [] };
    const asked = yield* mac.move.prepare(input).pipe(Effect.forkChild({ startImmediately: true }));
    yield* Effect.sleep("30 millis");
    yield* Fiber.interrupt(asked);
    const manifest = yield* packChat(mac, input);
    assert.equal(manifest.moveId, input.moveId);
    assert.equal(yield* handoffOf(mac), "departing");
    assert.deepEqual(yield* mac.move.prepare(input), manifest);
  }),
);

live(
  "gives the Git steps of a large project more time",
  Effect.gen(function* () {
    const { path } = yield* files;
    const mac = yield* makeTestServer("mac");
    const { root } = yield* makeGitChat(mac);
    const pack = mac.run(
      Effect.flatMap(HandoffGit.HandoffGit, (handoff) =>
        handoff.pack({ cwd: path.join(root), handoffId: "slow", outDir: mac.root, known: [] }),
      ).pipe(Effect.provideService(HandoffGit.StepTimeout, 1)),
    );
    assert.equal((yield* Effect.flip(pack))._tag, "HandoffNotARepositoryError");
  }),
);

live(
  "refuses a chat from a computer with another version of the stored chats",
  Effect.gen(function* () {
    const mac = yield* makeTestServer("mac");
    const laptop = yield* makeTestServer("laptop");
    yield* makeGitChat(mac);
    const manifest = yield* packFor("move-0000-version", mac, laptop);
    assert.isDefined(manifest.shape.migration);
    const shape = { ...manifest.shape, migration: "1" };
    const refused = yield* laptop.move
      .begin({ manifest: { ...manifest, shape } })
      .pipe(Effect.flip);
    assert.equal(refused.reason, "version");
  }),
);

it("knows the usual files with keys and passwords, and not the code around them", () => {
  for (const file of [
    ".claude/.credentials.json",
    ".envrc",
    ".config/gh/hosts.yml",
    ".docker/config.json",
    ".kube/config",
    "AuthKey_X.p8",
    "service-account.json",
    "prod.env",
    "config/secrets.yml",
    "infra/terraform.tfstate",
  ]) {
    assert.isTrue(isPrivateFile(file), file);
  }
  for (const file of [
    "env.d.ts",
    "src/env.ts",
    "src/credentials/index.ts",
    "src/secrets.ts",
    ".docker/Dockerfile",
    "prod.env.example",
    "docs/service-accounts.md",
  ]) {
    assert.isFalse(isPrivateFile(file), file);
  }
});
