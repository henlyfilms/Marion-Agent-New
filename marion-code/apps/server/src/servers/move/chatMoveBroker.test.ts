import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  AuthAccessWriteScope,
  type ChatMoveEnd,
  type ChatMoveProgress,
  type DesktopSshEnvironmentTarget,
  ThreadId,
} from "@marion-code/contracts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  HttpRouter,
  HttpServer,
} from "effect/http";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import * as ChatMove from "./ChatMove.ts";
import {
  addExchange,
  addProject,
  createThread,
  makeTestServer,
  readChat,
  type TestServer,
  working,
} from "./chatMove.testkit.ts";
import * as ChatMoveBroker from "./ChatMoveBroker.ts";
import * as ChatMoveHttp from "./chatMoveHttp.ts";
import { ChatMoveError } from "./chatMovePackage.ts";
import type { ChatMoveSide } from "./chatMoveSide.ts";

const CHAT = "chat-one";
const threadId = ThreadId.make(CHAT);
const target = (alias: string): DesktopSshEnvironmentTarget => ({
  alias,
  hostname: alias,
  username: null,
  port: null,
});
const LAPTOP = target("laptop");

const live = <A, E>(
  name: string,
  body: Effect.Effect<A, E, NodeServices.NodeServices | Scope.Scope>,
) => it.live(name, () => Effect.scoped(body).pipe(Effect.provide(NodeServices.layer)), 60_000);

type Fault = (action: keyof ChatMoveSide, done: boolean) => Effect.Effect<void, ChatMoveError>;
const lost = new ChatMoveError({ reason: "unreachable", message: "gone" });

/** Another computer whose line can break before or after each question. */
const breakable = (server: TestServer, breaks: Fault): ChatMoveSide => {
  const fault: Fault = (action, done) => Effect.suspend(() => breaks(action, done));
  const around =
    <Input, A>(
      action: keyof ChatMoveSide,
      ask: (input: Input) => Effect.Effect<A, ChatMoveError>,
    ) =>
    (input: Input) =>
      fault(action, false).pipe(
        Effect.andThen(Effect.suspend(() => ask(input))),
        Effect.tap(() => fault(action, true)),
      );
  return {
    check: around("check", (input) => server.move.check(input)),
    prepare: around("prepare", (input) => working(server, server.move.prepare(input))),
    seal: around("seal", (input) => server.move.seal(input)),
    finish: around("finish", (input) => server.move.finish(input)),
    release: around("release", (input) => server.move.release(input)),
    describe: around("describe", (input) => server.move.describe(input)),
    begin: around("begin", (input) => server.move.begin(input)),
    commit: around("commit", (input) => server.move.commit(input)),
    status: around("status", (input) => server.move.status(input)),
    cancel: around("cancel", (input) => server.move.cancel(input)),
    readPart: (moveId, name) => server.move.readPart(moveId, name),
    writePart: (moveId, name, body) =>
      fault("writePart", false).pipe(
        Effect.andThen(Effect.suspend(() => server.move.writePart(moveId, name, body))),
        Effect.tap(() => fault("writePart", true)),
      ),
  };
};

/** The broker of the Mac, which can stop and start again on the same database. */
const makeBroker = Effect.fn(function* (
  mac: TestServer,
  there: (target: DesktopSshEnvironmentTarget) => ChatMoveSide,
) {
  const outer = yield* Effect.scope;
  const open = Effect.gen(function* () {
    const scope = yield* Scope.fork(outer);
    const sql = yield* mac.run(SqlClient.SqlClient);
    const here = {
      ...breakable(mac, () => Effect.void),
      follow: (input: Parameters<ChatMove.ChatMove["Service"]["follow"]>[0]) =>
        mac.move.follow(input),
    };
    const context = yield* Layer.buildWithScope(
      Layer.fresh(ChatMoveBroker.layerWithoutSides).pipe(
        Layer.provide(Layer.succeed(ChatMoveBroker.ChatMoveSides, { here, there })),
        Layer.provide(Layer.succeed(SqlClient.SqlClient, sql)),
        Layer.provide(Layer.merge(NodeCrypto.layer, NodeServices.layer)),
      ),
      scope,
    );
    return { scope, broker: Context.get(context, ChatMoveBroker.ChatMoveBroker) };
  });
  let running = yield* open;
  return {
    get service() {
      return running.broker;
    },
    stop: Effect.suspend(() => Scope.close(running.scope, Exit.void)),
    open: Effect.gen(function* () {
      running = yield* open;
      yield* running.broker.start();
    }),
  };
});
type Broker = Effect.Success<ReturnType<typeof makeBroker>>;

const until = (broker: Broker, accept: (progress: ChatMoveProgress) => boolean) =>
  Effect.gen(function* () {
    for (;;) {
      const progress = yield* broker.service.status(threadId);
      if (progress !== null && accept(progress)) return progress;
      yield* Effect.sleep("20 millis");
    }
  }).pipe(Effect.timeout("20 seconds"));
const ended = (broker: Broker) =>
  until(broker, ({ phase }) => phase === "done" || phase === "failed" || phase === "cancelled");

const move = Effect.fn(function* (broker: Broker, from: ChatMoveEnd, to: ChatMoveEnd) {
  yield* broker.service.begin({ threadId, from, to, projectId: null });
  return yield* ended(broker);
});

const addChat = Effect.fn(function* (mac: TestServer) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = path.join(mac.root, "notes");
  yield* fileSystem.makeDirectory(root);
  yield* fileSystem.writeFileString(path.join(root, "plan.md"), "plan");
  yield* addProject(mac, "notes", root);
  yield* createThread(mac, { id: CHAT, projectId: "notes" });
  yield* addExchange(mac, {
    thread: CHAT,
    ordinal: 1,
    nativeId: "11111111-2222-4333-8444-555555555555",
    cwd: root,
  });
});

const handoffOf = (server: TestServer) =>
  readChat(server, CHAT).pipe(Effect.map(({ thread }) => thread.handoff ?? null));
const messagesOf = (server: TestServer) =>
  readChat(server, CHAT).pipe(Effect.map(({ messages }) => messages));

live(
  "leads a chat to one computer, on to another and home again",
  Effect.gen(function* () {
    const mac = yield* makeTestServer("mac");
    const laptop = yield* makeTestServer("laptop");
    const office = yield* makeTestServer("office");
    yield* addChat(mac);
    const before = yield* messagesOf(mac);
    const broker = yield* makeBroker(mac, ({ alias }) =>
      breakable(alias === "laptop" ? laptop : office, () => Effect.void),
    );
    const preview = yield* broker.service.preview({
      threadId,
      from: null,
      to: LAPTOP,
      projectId: null,
    });
    assert.isNull(preview.blocked);
    assert.isNull(preview.projectTitle);
    const first = yield* move(broker, null, LAPTOP);
    assert.equal(first.phase, "done", first.error?.message);
    assert.equal(first.sentBytes, first.totalBytes);
    assert.equal(first.arrival?.environmentId, "laptop");
    const second = yield* move(broker, LAPTOP, target("office"));
    assert.equal(second.phase, "done", second.error?.message);
    const old = yield* handoffOf(mac);
    assert.equal(old?.state, "departed");
    assert.equal(old?.environmentId, "office");
    assert.equal((yield* handoffOf(laptop))?.state, "departed");
    const third = yield* move(broker, target("office"), null);
    assert.equal(third.phase, "done", third.error?.message);
    assert.isNull(yield* handoffOf(mac));
    assert.deepEqual(yield* messagesOf(mac), before);
  }),
);

live(
  "goes on when the answer to the last step was lost and Marion closed",
  Effect.gen(function* () {
    const mac = yield* makeTestServer("mac");
    const laptop = yield* makeTestServer("laptop");
    yield* addChat(mac);
    let broken = true;
    const broker = yield* makeBroker(mac, () =>
      breakable(laptop, (action, done) =>
        broken && action === "commit" && done ? Effect.fail(lost) : Effect.void,
      ),
    );
    yield* broker.service.begin({ threadId, from: null, to: LAPTOP, projectId: null });
    const waiting = yield* until(broker, (progress) => progress.waiting);
    assert.equal(waiting.phase, "committing");
    assert.equal((yield* handoffOf(mac))?.state, "departing");
    assert.isNull(yield* handoffOf(laptop));
    const late = yield* broker.service.cancel(waiting.moveId).pipe(Effect.flip);
    assert.equal(late.reason, "refused");
    const twice = yield* broker.service
      .begin({ threadId, from: null, to: LAPTOP, projectId: null })
      .pipe(Effect.flip);
    assert.equal(twice.reason, "busy");
    yield* broker.stop;
    yield* mac.restart;
    broken = false;
    yield* broker.open;
    assert.equal((yield* ended(broker)).phase, "done");
    assert.equal((yield* handoffOf(mac))?.state, "departed");
  }),
);

live(
  "opens the chat here again when the other computer cannot take it",
  Effect.gen(function* () {
    const mac = yield* makeTestServer("mac");
    const laptop = yield* makeTestServer("laptop");
    yield* addChat(mac);
    let refusing: keyof ChatMoveSide | null = "commit";
    const broker = yield* makeBroker(mac, () =>
      breakable(laptop, (action, done) =>
        action === refusing && !done
          ? Effect.fail(new ChatMoveError({ reason: "failed", message: "No room." }))
          : Effect.void,
      ),
    );
    const failed = yield* move(broker, null, LAPTOP);
    assert.equal(failed.phase, "failed");
    assert.equal(failed.error?.message, "No room.");
    assert.isNull(yield* handoffOf(mac));
    refusing = null;
    assert.equal((yield* move(broker, null, LAPTOP)).phase, "done");
  }),
);

live(
  "lets the owner cancel while files are on their way, and survives a stop there",
  Effect.gen(function* () {
    const mac = yield* makeTestServer("mac");
    const laptop = yield* makeTestServer("laptop");
    yield* addChat(mac);
    let hold = true;
    const reached = yield* Deferred.make<void>();
    const broker = yield* makeBroker(mac, () =>
      breakable(laptop, (action, done) =>
        hold && action === "writePart" && !done
          ? Deferred.succeed(reached, undefined).pipe(Effect.andThen(Effect.never))
          : Effect.void,
      ),
    );
    const { moveId } = yield* broker.service.begin({
      threadId,
      from: null,
      to: LAPTOP,
      projectId: null,
    });
    yield* Deferred.await(reached);
    assert.equal((yield* handoffOf(mac))?.state, "departing");
    assert.equal((yield* broker.service.cancel(moveId)).phase, "cancelled");
    assert.isNull(yield* handoffOf(mac));
    assert.equal((yield* laptop.move.status({ moveId })).state, "cancelled");

    yield* broker.service.begin({ threadId, from: null, to: LAPTOP, projectId: null });
    yield* until(broker, ({ phase }) => phase === "sending");
    yield* broker.stop;
    yield* mac.restart;
    hold = false;
    yield* broker.open;
    const cut = yield* ended(broker);
    assert.equal(cut.phase, "failed");
    assert.isNull(yield* handoffOf(mac));
    assert.equal((yield* move(broker, null, LAPTOP)).phase, "done");
  }),
);

live(
  "opens the chat on the first computer again after its line was gone",
  Effect.gen(function* () {
    const mac = yield* makeTestServer("mac");
    const laptop = yield* makeTestServer("laptop");
    yield* addChat(mac);
    let gone = false;
    const broker = yield* makeBroker(mac, () =>
      breakable(laptop, (action, done) => {
        if (action === "prepare" && done) gone = true;
        return gone ? Effect.fail(lost) : Effect.void;
      }),
    );
    assert.equal((yield* move(broker, null, LAPTOP)).phase, "done");
    const leaveAndLose = Effect.gen(function* () {
      gone = false;
      yield* broker.service.begin({ threadId, from: LAPTOP, to: null, projectId: null });
      const waiting = yield* until(broker, (progress) => progress.waiting);
      assert.equal(waiting.phase, "undoing");
      assert.equal((yield* handoffOf(laptop))?.state, "departing");
      assert.equal((yield* handoffOf(mac))?.state, "departed");
      const twice = yield* broker.service
        .begin({ threadId, from: LAPTOP, to: null, projectId: null })
        .pipe(Effect.flip);
      assert.equal(twice.reason, "busy");
    });

    yield* leaveAndLose;
    gone = false;
    assert.equal((yield* ended(broker)).phase, "failed");
    assert.isNull(yield* handoffOf(laptop));

    yield* leaveAndLose;
    yield* broker.stop;
    yield* mac.restart;
    gone = false;
    yield* broker.open;
    assert.equal((yield* ended(broker)).phase, "failed");
    assert.isNull(yield* handoffOf(laptop));
    assert.equal((yield* handoffOf(mac))?.state, "departed");
  }),
);

live(
  "opens the chat here after a restart while the other computer is away, when it was only sending",
  Effect.gen(function* () {
    const mac = yield* makeTestServer("mac");
    const laptop = yield* makeTestServer("laptop");
    yield* addChat(mac);
    let away = false;
    const reached = yield* Deferred.make<void>();
    const broker = yield* makeBroker(mac, () =>
      breakable(laptop, (action) =>
        away
          ? Effect.fail(lost)
          : action === "writePart"
            ? Deferred.succeed(reached, undefined).pipe(Effect.andThen(Effect.never))
            : Effect.void,
      ),
    );
    yield* broker.service.begin({ threadId, from: null, to: LAPTOP, projectId: null });
    yield* Deferred.await(reached);
    yield* broker.stop;
    yield* mac.restart;
    away = true;
    yield* broker.open;
    const cut = yield* ended(broker);
    assert.equal(cut.phase, "failed");
    assert.match(cut.error?.message ?? "", /It stays where it was/u);
    assert.isNull(yield* handoffOf(mac));
  }),
);

live(
  "lets the owner open the chat here when the other computer never answers",
  Effect.gen(function* () {
    const mac = yield* makeTestServer("mac");
    const laptop = yield* makeTestServer("laptop");
    yield* addChat(mac);
    const before = yield* messagesOf(mac);
    let away = false;
    const broker = yield* makeBroker(mac, () =>
      breakable(laptop, (action, done) => {
        if (action === "commit" && !done) away = true;
        return away ? Effect.fail(lost) : Effect.void;
      }),
    );
    const wait = Effect.gen(function* () {
      const { moveId } = yield* broker.service.begin({
        threadId,
        from: null,
        to: LAPTOP,
        projectId: null,
      });
      return { moveId, waiting: yield* until(broker, ({ waiting }) => waiting) };
    });
    const first = yield* wait;
    assert.isTrue(first.waiting.canOpenHere);
    yield* broker.service.openHere(first.moveId);
    const opened = yield* ended(broker);
    assert.equal(opened.phase, "failed");
    assert.match(opened.error?.message ?? "", /both copies stay/u);
    assert.isNull(yield* handoffOf(mac));
    assert.deepEqual(yield* messagesOf(mac), before);
    const late = yield* broker.service.openHere(first.moveId).pipe(Effect.flip);
    assert.equal(late.reason, "refused");
  }),
);

live(
  "does not open a second copy when the other computer answers that it has the chat",
  Effect.gen(function* () {
    const mac = yield* makeTestServer("mac");
    const laptop = yield* makeTestServer("laptop");
    yield* addChat(mac);
    let away = false;
    const broker = yield* makeBroker(mac, () =>
      breakable(laptop, (action, done) => {
        if (action === "commit" && done) away = true;
        return away ? Effect.fail(lost) : Effect.void;
      }),
    );
    const { moveId } = yield* broker.service.begin({
      threadId,
      from: null,
      to: LAPTOP,
      projectId: null,
    });
    yield* until(broker, ({ waiting }) => waiting);
    away = false;
    yield* broker.service.openHere(moveId);
    assert.equal((yield* ended(broker)).phase, "done");
    assert.equal((yield* handoffOf(mac))?.state, "departed");
    assert.isNull(yield* handoffOf(laptop));
  }),
);

live(
  "finds the chat on the other computer when a power loss took the last steps from this one",
  Effect.gen(function* () {
    const mac = yield* makeTestServer("mac");
    const laptop = yield* makeTestServer("laptop");
    yield* addChat(mac);
    let broken = false;
    const broker = yield* makeBroker(mac, () =>
      breakable(laptop, (action, done) => {
        if (action === "commit" && done) broken = true;
        return broken ? Effect.fail(lost) : Effect.void;
      }),
    );
    const { moveId } = yield* broker.service.begin({
      threadId,
      from: null,
      to: LAPTOP,
      projectId: null,
    });
    yield* until(broker, ({ waiting }) => waiting);
    yield* broker.stop;
    yield* mac.run(
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) => sql`
          UPDATE chat_moves
          SET state = CASE role WHEN 'broker' THEN 'sending' ELSE 'ready' END,
            detail_json = CASE role
              WHEN 'broker' THEN json_set(detail_json, '$.progress.phase', 'sending')
              ELSE detail_json END,
            updated_at = '2000-01-01T00:00:00.000Z'
          WHERE move_id = ${moveId}
        `,
      ),
    );
    yield* mac.run(
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) => sql`
          INSERT INTO chat_moves (move_id, role, thread_id, state, detail_json, created_at, updated_at)
          VALUES ('move-0000-junk', 'broker', 'other', 'sending', '{"junk":true}', '2000', '2000')
        `,
      ),
    );
    yield* mac.restart;
    assert.isNull(yield* handoffOf(laptop));
    assert.equal((yield* handoffOf(mac))?.state, "departing");
    broken = false;
    yield* broker.open;
    assert.equal((yield* ended(broker)).phase, "done");
    assert.isNull(yield* handoffOf(laptop));
    assert.equal((yield* handoffOf(mac))?.state, "departed");
  }),
);

live(
  "asks again while the chat is still being packed, and tells what it only found out later",
  Effect.gen(function* () {
    const mac = yield* makeTestServer("mac");
    const laptop = yield* makeTestServer("laptop");
    yield* addChat(mac);
    const broker = yield* makeBroker(mac, () => breakable(laptop, () => Effect.void));
    assert.equal((yield* move(broker, null, LAPTOP)).phase, "done");
    yield* broker.stop;
    let asked = 0;
    const side = breakable(laptop, () => Effect.void);
    const late = { what: "Some older versions of files", why: "They are too large." };
    const second = yield* makeBroker(mac, () => ({
      ...side,
      prepare: (input) =>
        Effect.suspend(() => {
          asked += 1;
          return asked < 3
            ? Effect.succeed(null)
            : side
                .prepare(input)
                .pipe(
                  Effect.map((manifest) =>
                    manifest === null ? null : { ...manifest, left: [...manifest.left, late] },
                  ),
                );
        }),
    }));
    const back = yield* move(second, LAPTOP, null);
    assert.equal(back.phase, "done", back.error?.message);
    assert.equal(asked, 3);
    assert.deepEqual(back.late, [late]);
    assert.include(back.left, late);
  }),
);

live(
  "ends and says so when both copies went on, and where files are that could not be put back",
  Effect.gen(function* () {
    const mac = yield* makeTestServer("mac");
    const laptop = yield* makeTestServer("laptop");
    yield* addChat(mac);
    const side = breakable(laptop, () => Effect.void);
    const stuck = yield* makeBroker(mac, () => ({
      ...side,
      commit: () => Effect.fail(new ChatMoveError({ reason: "failed", message: "No room." })),
      cancel: (input) =>
        side.cancel(input).pipe(Effect.map((status) => ({ ...status, keptIn: "/kept" }))),
    }));
    const failed = yield* move(stuck, null, LAPTOP);
    assert.equal(failed.phase, "failed");
    assert.include(failed.error?.message, "No room.");
    assert.include(failed.error?.message, "/kept");
    assert.isNull(yield* handoffOf(mac));

    const message = "The chat went on here too, so both copies stay open.";
    const both = yield* makeBroker(mac, () => ({
      ...side,
      finish: () => Effect.fail(new ChatMoveError({ reason: "both-changed", message })),
    }));
    assert.equal((yield* move(both, null, LAPTOP)).phase, "done");
    const back = yield* move(both, LAPTOP, null);
    assert.equal(back.phase, "done");
    assert.isTrue(back.late?.some(({ why }) => why === message));
  }),
);

live(
  "sends a chat over HTTP, and only with the rights of the owner",
  Effect.gen(function* () {
    const mac = yield* makeTestServer("mac");
    const laptop = yield* makeTestServer("laptop");
    yield* addChat(mac);
    const auth = Layer.mock(EnvironmentAuth.EnvironmentAuth)({
      authenticateHttpRequest: (request) =>
        request.headers.authorization === "Bearer none"
          ? Effect.die("no session")
          : (Effect.succeed({
              sessionId: "session",
              subject:
                request.headers.authorization === "Bearer phone"
                  ? "one-time-token"
                  : EnvironmentAuth.SSH_OWNER_SUBJECT,
              scopes:
                request.headers.authorization === "Bearer reader"
                  ? ["orchestration:read"]
                  : [AuthAccessWriteScope],
            }) as never),
    });
    const context = yield* Layer.build(
      HttpRouter.serve(ChatMoveHttp.layer, { disableListenLog: true, disableLogger: true }).pipe(
        Layer.provide(Layer.succeed(ChatMove.ChatMove, laptop.move)),
        Layer.provide(auth),
        Layer.provideMerge(NodeHttpServer.layerTest),
      ),
    );
    const { address } = Context.get(context, HttpServer.HttpServer);
    assert.equal(address._tag, "InetAddressV4");
    const baseUrl = `http://127.0.0.1:${"port" in address ? address.port : 0}`;
    const client = yield* HttpClient.HttpClient.pipe(Effect.provide(FetchHttpClient.layer));
    const side = (token: string) =>
      ChatMoveHttp.makeRemoteSide(client, () => Effect.succeed({ baseUrl, token }));

    for (const token of ["reader", "phone"]) {
      const asked = yield* side(token).status({ moveId: "move-0000" }).pipe(Effect.flip);
      assert.equal(asked.reason, "refused", token);
      const read = yield* side(token)
        .readPart("move-0000", "rows")
        .pipe(Stream.runDrain, Effect.flip);
      assert.equal(read.reason, "refused", token);
    }
    for (const moveId of ["", "..", "a/b", "../../../.."]) {
      const url = (action: string) => new URL(`${ChatMoveHttp.CHAT_MOVE_ROUTE}/${action}`, baseUrl);
      const part = url("part");
      part.searchParams.set("move", moveId);
      part.searchParams.set("name", "rows");
      for (const request of [
        HttpClientRequest.post(url("cancel")).pipe(HttpClientRequest.bodyJsonUnsafe({ moveId })),
        HttpClientRequest.get(part),
      ]) {
        const answer = yield* client.execute(request.pipe(HttpClientRequest.bearerToken("owner")));
        assert.equal(answer.status, 400, moveId);
      }
    }
    const broker = yield* makeBroker(mac, () => side("owner"));
    const out = yield* move(broker, null, LAPTOP);
    assert.equal(out.phase, "done", out.error?.message);
    assert.deepEqual(yield* messagesOf(laptop), yield* messagesOf(mac));
    const refused = yield* side("owner")
      .commit({ moveId: "move-that-is-not", projectId: null })
      .pipe(Effect.flip);
    assert.equal(refused.reason, "cancelled");
    const back = yield* move(broker, LAPTOP, null);
    assert.equal(back.phase, "done", back.error?.message);
    assert.isNull(yield* handoffOf(mac));
  }),
);

live(
  "opens the chat again soon, however often Marion closes before the laptop was asked",
  Effect.gen(function* () {
    const mac = yield* makeTestServer("mac");
    const laptop = yield* makeTestServer("laptop");
    yield* addChat(mac);
    let hold = true;
    const broker = yield* makeBroker(mac, () =>
      breakable(laptop, (action, done) =>
        hold && action === "writePart" && !done ? Effect.never : hold ? Effect.void : Effect.never,
      ),
    );
    yield* broker.service.begin({ threadId, from: null, to: LAPTOP, projectId: null });
    yield* until(broker, ({ phase }) => phase === "sending");
    hold = false;
    for (let restart = 0; restart < 2; restart++) {
      yield* broker.stop;
      yield* mac.restart;
      yield* broker.open;
      yield* until(broker, ({ phase }) => phase === "undoing");
      const [row] = yield* mac.run(
        Effect.flatMap(
          SqlClient.SqlClient,
          (sql) => sql<{ state: string }>`SELECT state FROM chat_moves WHERE role = 'broker'`,
        ),
      );
      assert.equal(row?.state, "sending");
    }
  }),
);

live(
  "waits for a laptop that needs long, and tells once how a move ended",
  Effect.gen(function* () {
    const mac = yield* makeTestServer("mac");
    const laptop = yield* makeTestServer("laptop");
    yield* addChat(mac);
    let asked = 0;
    const broker = yield* makeBroker(mac, () => {
      const side = breakable(laptop, () => Effect.void);
      return {
        ...side,
        commit: (input) =>
          Effect.suspend(() => (++asked < 3 ? Effect.succeed(null) : side.commit(input))),
      };
    });
    const done = yield* move(broker, null, LAPTOP);
    assert.equal(done.phase, "done");
    assert.equal(asked, 3);
    assert.isTrue(done.untold);
    yield* broker.stop;
    yield* broker.open;
    const [told, ...more] = yield* broker.service.ended();
    assert.lengthOf(more, 0);
    assert.equal(told?.moveId, done.moveId);
    assert.isTrue(told?.untold);
    yield* broker.service.told(done.moveId);
    assert.lengthOf(yield* broker.service.ended(), 0);
    assert.isUndefined((yield* broker.service.status(threadId))?.untold);
  }),
);

live(
  "refuses a chat that was not asked for",
  Effect.gen(function* () {
    const mac = yield* makeTestServer("mac");
    const laptop = yield* makeTestServer("laptop");
    yield* addChat(laptop);
    const broker = yield* makeBroker(mac, () => {
      const side = breakable(laptop, () => Effect.void);
      return {
        ...side,
        prepare: (input) =>
          side
            .prepare(input)
            .pipe(
              Effect.map((sent) =>
                sent === null
                  ? null
                  : {
                      ...sent,
                      project: { ...sent.project, repositoryKey: "github.com/other/one" },
                    },
              ),
            ),
      };
    });
    const refused = yield* move(broker, LAPTOP, null);
    assert.equal(refused.phase, "failed");
    assert.include(refused.error?.message, "Another chat");
    assert.isNull(yield* handoffOf(laptop));
  }),
);
