// @effect-diagnostics nodeBuiltinImport:off
import * as NodeCrypto from "node:crypto";

import { assert, it } from "@effect/vitest";
import { ThreadId } from "@marion-code/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import {
  addExchange,
  CHAT,
  commitOn,
  createThread,
  files,
  git,
  handoffOf,
  label,
  live,
  makeFolderChat,
  makeGitChat,
  makeTestServer,
  move,
  NATIVE,
  packFor,
  readChat,
  type TestServer,
  threadId,
} from "./chatMove.testkit.ts";
import { unpackFolder } from "./chatMoveFolder.ts";
import { isAgentSetting, isInGitStore, makesGitStore, stayInside } from "./chatMoveGuard.ts";
import type { ChatMoveManifest } from "./chatMovePackage.ts";

type Line = {
  t: string;
  r: Record<string, unknown> & { payload_json?: string };
};
const decodeLine = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

/** Sends a package whose rows a program on the other computer changed. */
const sendForged = Effect.fn(function* (
  moveId: string,
  from: TestServer,
  to: TestServer,
  change: {
    readonly manifest?: (manifest: ChatMoveManifest) => ChatMoveManifest;
    readonly rows?: (lines: Array<Line>) => ReadonlyArray<Line>;
  },
) {
  const packed = yield* packFor(moveId, from, to);
  const old = (yield* from.move
    .readPart(moveId, "rows")
    .pipe(Stream.decodeText(), Stream.runCollect)).join("");
  const lines = old
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => decodeLine(line) as Line);
  const bytes = new TextEncoder().encode(
    (change.rows?.(lines) ?? lines).map((line) => `${encodeJson(line)}\n`).join(""),
  );
  const sha256 = NodeCrypto.createHash("sha256").update(bytes).digest("hex");
  const honest: ChatMoveManifest = {
    ...packed,
    parts: packed.parts.map((part) =>
      part.name === "rows" ? { ...part, bytes: bytes.byteLength, sha256 } : part,
    ),
  };
  const manifest = change.manifest?.(honest) ?? honest;
  yield* to.move.begin({ manifest });
  for (const { name } of manifest.parts) {
    yield* to.move.writePart(
      moveId,
      name,
      name === "rows" ? Stream.make(bytes) : from.move.readPart(moveId, name),
    );
  }
  return yield* commitOn(to, { moveId, projectId: null, guarded: true });
});

const withPayload = (line: Line, change: Record<string, unknown>): Line => ({
  ...line,
  r: {
    ...line.r,
    payload_json: encodeJson({ ...(decodeLine(line.r.payload_json!) as object), ...change }),
  },
});

live(
  "never writes into the store of a Git project, under any name that a disk takes for it",
  Effect.gen(function* () {
    const { fileSystem, path } = yield* files;
    for (const file of [
      ".git/config",
      "sub/.GIT/hooks/post-checkout",
      ".git\u200c/config",
      "GIT~1/config",
      ".git./config",
      ".git",
    ]) {
      assert.isTrue(isInGitStore(file), file);
    }
    for (const file of [".gitignore", ".github/workflows/ci.yml", "git/config", "a.git.md"]) {
      assert.isFalse(isInGitStore(file), file);
    }
    const root = yield* fileSystem.makeTempDirectoryScoped();
    const unpack = (names: ReadonlyArray<string>) =>
      unpackFolder({
        root,
        archive: null,
        files: names.map((name) => ({ path: name, sha256: "", executable: false })),
        shared: [],
        workFolder: path.join(root, "work"),
        journal: {} as never,
        holdIn: null,
      }).pipe(Effect.flip);
    const mac = yield* makeTestServer("mac");
    const refused = yield* mac.run(unpack([".git/config"]));
    assert.include(String(refused), "Git project");
    assert.include(
      String(yield* mac.run(unpack(["x/HEAD", "x/objects/a", "x/refs/b"]))),
      "Git project",
    );
    yield* fileSystem.makeDirectory(path.join(root, "y", "objects"), { recursive: true });
    yield* fileSystem.makeDirectory(path.join(root, "y", "refs"));
    assert.isTrue(yield* makesGitStore(root, ["y/HEAD"]));
    assert.isFalse(yield* makesGitStore(root, ["y/other", "z/HEAD"]));
    yield* fileSystem.writeFileString(path.join(root, "y", "HEAD"), "ref: refs/heads/main");
    assert.isTrue(yield* makesGitStore(root, ["y/config"]));
    assert.isTrue(yield* makesGitStore(root, ["y/hooks/post-checkout"]));
  }),
);

it("knows the settings that make an AI tool run commands", () => {
  for (const file of [
    ".claude/settings.json",
    ".claude/settings.local.json",
    "app/.Claude/hooks/start.sh",
    ".claude",
    ".mcp.json",
    ".codex/config.toml",
    ".cursor/mcp.json",
    "opencode.jsonc",
    ".claude/agents/a.md",
    ".claude/skills/run/SKILL.md",
    "app/.pi/extensions/a.ts",
    ".kiro/settings/mcp.json",
    ".agents/skills/a/SKILL.md",
    ".vscode/mcp.json",
  ]) {
    assert.isTrue(isAgentSetting(file), file);
  }
  for (const file of ["settings.json", "claude/agents/a.md", "CLAUDE.md", "codex/config.toml"]) {
    assert.isFalse(isAgentSetting(file), file);
  }
});

live(
  "refuses a folder of the chat that is a link to another place",
  Effect.gen(function* () {
    const { fileSystem, path } = yield* files;
    const root = yield* fileSystem.makeTempDirectoryScoped();
    const top = path.join(root, "project");
    yield* fileSystem.makeDirectory(path.join(top, "inner"), { recursive: true });
    yield* fileSystem.symlink(root, path.join(top, "out"));
    yield* stayInside(top, path.join(top, "inner"));
    yield* stayInside(top, path.join(top, "not-there"));
    assert.equal((yield* Effect.flip(stayInside(top, path.join(top, "out")))).reason, "refused");
  }),
);

live(
  "keeps the settings of AI tools here when a folder comes back",
  Effect.gen(function* () {
    const { fileSystem, path } = yield* files;
    const mac = yield* makeTestServer("mac");
    const laptop = yield* makeTestServer("laptop");
    const { root } = yield* makeFolderChat(mac);
    const settings = path.join(root, ".claude", "settings.json");
    yield* fileSystem.makeDirectory(path.dirname(settings));
    yield* fileSystem.writeFileString(settings, "mine");
    const out = yield* move("move-0000-out", mac, laptop);
    const there = out.arrival.root;
    assert.equal(
      yield* fileSystem.readFileString(path.join(there, ".claude", "settings.json")),
      "mine",
    );
    yield* fileSystem.writeFileString(path.join(there, ".claude", "settings.json"), "theirs");
    yield* fileSystem.writeFileString(path.join(there, ".mcp.json"), "theirs");
    yield* fileSystem.writeFileString(path.join(there, "plan.md"), "v2");
    const { arrival } = yield* move("move-0000-back", laptop, mac);
    assert.equal(yield* fileSystem.readFileString(path.join(root, "plan.md")), "v2");
    assert.equal(yield* fileSystem.readFileString(settings), "mine");
    assert.isFalse(yield* fileSystem.exists(path.join(root, ".mcp.json")));
    const note = arrival.notes.find(({ what }) => what.includes(".mcp.json"));
    assert.include(note?.what, ".claude/settings.json");
    const held = /They are in (.*)\.$/u.exec(note!.why)![1]!;
    assert.equal(yield* fileSystem.readFileString(path.join(held, ".mcp.json")), "theirs");
  }),
);

live(
  "keeps the settings of AI tools here when a Git project comes back",
  Effect.gen(function* () {
    const { fileSystem, path } = yield* files;
    const mac = yield* makeTestServer("mac");
    const laptop = yield* makeTestServer("laptop");
    const { root } = yield* makeGitChat(mac);
    yield* fileSystem.makeDirectory(path.join(root, ".claude"));
    yield* fileSystem.writeFileString(path.join(root, ".claude", "settings.json"), "mine");
    yield* git(root, ["add", ".claude"]);
    yield* git(root, ["commit", "--quiet", "-m", "settings"]);
    const there = (yield* move("move-0000-out", mac, laptop)).arrival.root;
    yield* fileSystem.writeFileString(path.join(there, ".claude", "settings.json"), "theirs");
    yield* git(there, ["commit", "--quiet", "-a", "-m", "more"]);
    yield* fileSystem.writeFileString(path.join(there, ".mcp.json"), "theirs");
    yield* fileSystem.writeFileString(path.join(there, "a.txt"), "three\n");

    const before = yield* git(root, ["rev-parse", "HEAD"]);
    const unfinished = yield* sendForged("move-0000-bad", laptop, mac, {
      rows: (lines) =>
        lines.map((line) =>
          line.t === "orchestration_v2_projection_runs"
            ? withPayload(line, { status: "starting", startedAt: null })
            : line,
        ),
    }).pipe(Effect.flip);
    assert.include(unfinished.message, "not finished");
    assert.equal(yield* git(root, ["rev-parse", "HEAD"]), before);
    assert.equal(yield* fileSystem.readFileString(path.join(root, "a.txt")), "two\n");
    assert.equal(
      yield* fileSystem.readFileString(path.join(root, ".claude", "settings.json")),
      "mine",
    );
    assert.isFalse(yield* fileSystem.exists(path.join(root, ".mcp.json")));
    yield* mac.move.cancel({ moveId: "move-0000-bad" });
    yield* laptop.move.release({ moveId: "move-0000-bad" });

    const { arrival } = yield* move("move-0000-back", laptop, mac);
    assert.equal(arrival.root, root);
    assert.equal(yield* fileSystem.readFileString(path.join(root, "a.txt")), "three\n");
    assert.equal(
      yield* fileSystem.readFileString(path.join(root, ".claude", "settings.json")),
      "mine",
    );
    assert.isFalse(yield* fileSystem.exists(path.join(root, ".mcp.json")));
    assert.isTrue(arrival.notes.some(({ what }) => what.includes(".mcp.json")));
    const again = yield* move("move-0000-again", mac, laptop);
    assert.equal(
      yield* fileSystem.readFileString(path.join(again.arrival.root, ".claude", "settings.json")),
      "mine",
    );
  }),
);

live(
  "refuses a Git project that comes back with a Git store in it, and puts all back",
  Effect.gen(function* () {
    const { fileSystem, path } = yield* files;
    const mac = yield* makeTestServer("mac");
    const laptop = yield* makeTestServer("laptop");
    const { root } = yield* makeGitChat(mac);
    const own = path.join(root, "fixture");
    const put = Effect.fnUntraced(function* (folder: string, config: string) {
      for (const [name, text] of [
        ["HEAD", "ref: refs/heads/main\n"],
        ["objects/k", ""],
        ["refs/k", ""],
        ["config", config],
      ] as const) {
        yield* fileSystem.makeDirectory(path.dirname(path.join(folder, name)), { recursive: true });
        yield* fileSystem.writeFileString(path.join(folder, name), text);
      }
    });
    yield* put(own, "mine");
    yield* git(root, ["add", "-A"]);
    yield* git(root, ["commit", "--quiet", "-m", "fixture"]);
    const before = yield* git(root, ["rev-parse", "HEAD"]);
    const there = (yield* move("move-0000-out", mac, laptop)).arrival.root;

    yield* put(path.join(there, "x"), "theirs");
    yield* git(there, ["add", "-A"]);
    yield* git(there, ["commit", "--quiet", "-m", "store"]);
    const committed = yield* move("move-0000-new", laptop, mac).pipe(Effect.flip);
    assert.include(String(committed), "part of a Git project");
    yield* mac.move.cancel({ moveId: "move-0000-new" });
    yield* laptop.move.release({ moveId: "move-0000-new" });
    assert.isFalse(yield* fileSystem.exists(path.join(root, "x")));
    assert.equal(yield* git(root, ["rev-parse", "HEAD"]), before);

    yield* fileSystem.remove(path.join(there, "x"), { recursive: true });
    yield* fileSystem.writeFileString(path.join(there, "fixture", "config"), "theirs");
    const changed = yield* move("move-0000-old", laptop, mac).pipe(Effect.flip);
    assert.include(String(changed), "part of a Git project");
    yield* mac.move.cancel({ moveId: "move-0000-old" });
    yield* laptop.move.release({ moveId: "move-0000-old" });
    assert.equal(yield* fileSystem.readFileString(path.join(own, "config")), "mine");

    yield* fileSystem.writeFileString(path.join(there, "fixture", "config"), "mine");
    yield* fileSystem.writeFileString(path.join(there, "a.txt"), "three\n");
    yield* move("move-0000-back", laptop, mac);
    assert.equal(yield* fileSystem.readFileString(path.join(root, "a.txt")), "three\n");
    assert.equal(yield* fileSystem.readFileString(path.join(own, "config")), "mine");
  }),
);

live(
  "refuses a package that would change another chat",
  Effect.gen(function* () {
    const mac = yield* makeTestServer("mac");
    const laptop = yield* makeTestServer("laptop");
    const { root } = yield* makeFolderChat(mac);
    yield* createThread(mac, { id: "other", projectId: "notes" });
    yield* addExchange(mac, { thread: "other", ordinal: 1, nativeId: "other", cwd: root });
    yield* move("move-0000-out", mac, laptop);
    const before = yield* readChat(mac, "other");
    const other = ThreadId.make("other");
    const forged = [
      { manifest: (sent: ChatMoveManifest) => ({ ...sent, threads: [threadId, other] }) },
      {
        rows: (lines: Array<Line>) =>
          lines.map((line) =>
            line.t === "orchestration_v2_projection_messages"
              ? { ...line, r: { ...line.r, thread_id: "other" } }
              : line,
          ),
      },
      {
        rows: (lines: Array<Line>) =>
          lines.map((line) =>
            line.t === "orchestration_v2_projection_messages"
              ? withPayload(line, { threadId: "other" })
              : line,
          ),
      },
    ];
    for (const [index, change] of forged.entries()) {
      const moveId = `move-0000-forged${index}`;
      const error = yield* sendForged(moveId, laptop, mac, change).pipe(Effect.flip);
      assert.equal(error.reason, "refused", moveId);
      yield* mac.move.cancel({ moveId });
      yield* laptop.move.release({ moveId });
      assert.equal(yield* handoffOf(mac), "departed");
    }
    assert.deepEqual(yield* readChat(mac, "other"), before);
    yield* move("move-0000-back", laptop, mac);
    assert.isNull(yield* handoffOf(mac));
  }),
);

live(
  "never lets the other computer raise the permissions of a chat",
  Effect.gen(function* () {
    const mac = yield* makeTestServer("mac");
    const laptop = yield* makeTestServer("laptop");
    const setMode = (server: TestServer, mode: string) =>
      server.run(
        Effect.flatMap(
          SqlClient.SqlClient,
          (sql) => sql`
            UPDATE orchestration_v2_projection_threads SET runtime_mode = ${mode},
              payload_json = json_set(payload_json, '$.runtimeMode', ${mode},
                '$.toolOverrides', json('{"mcpServers":{"mail":true}}'))
            WHERE thread_id = ${CHAT}
          `,
        ),
      );
    const modeOn = (server: TestServer) =>
      readChat(server, CHAT).pipe(Effect.map(({ thread }) => thread.runtimeMode));
    yield* makeFolderChat(laptop);
    yield* setMode(laptop, "full-access");
    yield* move("move-0000-new", laptop, mac);
    assert.notEqual(yield* modeOn(mac), "full-access");
    assert.isUndefined((yield* readChat(mac, CHAT)).thread.toolOverrides);
    yield* setMode(mac, "auto-accept-edits");
    yield* move("move-0000-away", mac, laptop);
    assert.equal(yield* modeOn(laptop), "auto-accept-edits");
    yield* setMode(laptop, "full-access");
    yield* move("move-0000-home", laptop, mac);
    assert.equal(yield* modeOn(mac), "auto-accept-edits");
    yield* move("move-0000-away2", mac, laptop);
    yield* setMode(laptop, "approval-required");
    yield* move("move-0000-home2", laptop, mac);
    assert.equal(yield* modeOn(mac), "approval-required");
  }),
);

live(
  "gives a folder that became a Git project there a place of its own",
  Effect.gen(function* () {
    const { fileSystem, path } = yield* files;
    const mac = yield* makeTestServer("mac");
    const laptop = yield* makeTestServer("laptop");
    const { root } = yield* makeFolderChat(mac);
    const there = (yield* move("move-0000-out", mac, laptop)).arrival.root;
    yield* git(there, ["init", "--quiet", "--initial-branch=main"]);
    yield* fileSystem.writeFileString(path.join(there, "plan.md"), "v2");
    yield* git(there, ["add", "."]);
    yield* git(there, ["commit", "--quiet", "-m", "start"]);
    const { arrival } = yield* move("move-0000-back", laptop, mac);
    assert.notEqual(arrival.root, root);
    assert.equal(yield* fileSystem.readFileString(path.join(arrival.root, "plan.md")), "v2");
    assert.equal(yield* fileSystem.readFileString(path.join(root, "plan.md")), "v1");
    assert.isFalse(yield* fileSystem.exists(path.join(root, ".git")));
    assert.isNull(yield* handoffOf(mac));
  }),
);

live(
  "does not close a chat for a move that was cancelled before the packing began",
  Effect.gen(function* () {
    const mac = yield* makeTestServer("mac");
    yield* makeFolderChat(mac);
    const moveId = "move-0000-early";
    yield* mac.move.release({ moveId });
    const late = yield* mac.move
      .prepare({ moveId, threadId, to: label(mac), known: [] })
      .pipe(Effect.flip);
    assert.equal(late.reason, "cancelled");
    assert.isNull(yield* handoffOf(mac));
    yield* addExchange(mac, { thread: CHAT, ordinal: 2, nativeId: NATIVE, cwd: mac.root });
  }),
);
