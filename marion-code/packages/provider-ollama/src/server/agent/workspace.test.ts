import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { builtInTools, prepareBuiltInTool, type ToolContext } from "./toolset.ts";
import { resolveWorkspacePath, type WorkspaceAccess } from "./workspace.ts";

const makeFolders = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const base = yield* fileSystem.realPath(
    yield* fileSystem.makeTempDirectoryScoped({ prefix: "mc-ollama-workspace-" }),
  );
  const at = (...parts: ReadonlyArray<string>) => path.join(base, ...parts);
  for (const folder of ["work/src", "work/.git/hooks", "work-private", "extra", "secret"]) {
    yield* fileSystem.makeDirectory(at(folder), { recursive: true });
  }
  yield* fileSystem.writeFileString(at("work/src/a.txt"), "one\ntwo\n");
  yield* fileSystem.writeFileString(at("work-private/key.txt"), "private");
  yield* fileSystem.writeFileString(at("extra/b.txt"), "extra");
  yield* fileSystem.writeFileString(at("secret/key.txt"), "top secret");
  const access: WorkspaceAccess = {
    cwd: at("work"),
    additionalDirectories: [at("extra")],
    fullAccess: false,
  };
  return { fileSystem, at, access };
});

const refusal = (access: WorkspaceAccess, requested: string, intent: "read" | "write" = "read") =>
  resolveWorkspacePath(access, requested, intent).pipe(
    Effect.flip,
    Effect.map((error) => error.reason),
  );

const toolContext = (access: WorkspaceAccess): ToolContext => ({
  access,
  planMode: false,
  outputCharacters: 20_000,
  environment: { PATH: "/usr/bin:/bin" },
  platform: "darwin",
  showSteps: () => Effect.void,
  showPlan: () => Effect.void,
});

const runTool = (access: WorkspaceAccess, name: string, input: unknown) =>
  prepareBuiltInTool(toolContext(access), { function: { name, arguments: input } }).pipe(
    Effect.flatMap((tool) => tool.run(() => Effect.void)),
    Effect.result,
    Effect.map((outcome) =>
      outcome._tag === "Success" ? outcome.success : { text: outcome.failure.detail, failed: true },
    ),
  );

it.layer(NodeServices.layer, { excludeTestServices: true })("the folder limit", (it) => {
  it.effect("allows paths in the thread folders", () =>
    Effect.gen(function* () {
      const { at, access } = yield* makeFolders;
      for (const [requested, expected] of [
        ["src/a.txt", at("work/src/a.txt")],
        ["./src/../src/a.txt", at("work/src/a.txt")],
        [at("work/src/a.txt"), at("work/src/a.txt")],
        [".", at("work")],
        ["new/folder/file.txt", at("work/new/folder/file.txt")],
        ["..notes.txt", at("work/..notes.txt")],
        [at("extra/b.txt"), at("extra/b.txt")],
        ["../extra/new.txt", at("extra/new.txt")],
      ] as const) {
        assert.equal(yield* resolveWorkspacePath(access, requested, "write"), expected);
      }
    }),
  );

  it.effect("refuses each path that leaves the thread folders", () =>
    Effect.gen(function* () {
      const { at, access } = yield* makeFolders;
      for (const requested of [
        "..",
        "../secret/key.txt",
        "src/../../secret/key.txt",
        "missing/../../secret/key.txt",
        "src/./.././../secret/new.txt",
        at("secret/key.txt"),
        at("work/../secret/key.txt"),
        at("work-private/key.txt"),
        "../work-private/key.txt",
        "/etc/passwd",
        "/",
      ]) {
        assert.equal(yield* refusal(access, requested, "read"), "outside", requested);
        assert.equal(yield* refusal(access, requested, "write"), "outside", requested);
      }
      for (const requested of ["", "  ", "~", "~/.ssh/id_rsa", "src\0/a.txt", "file:///etc/passwd"])
        assert.equal(yield* refusal(access, requested), "invalid", requested);
    }),
  );

  it.effect("follows links before the check", () =>
    Effect.gen(function* () {
      const { fileSystem, at, access } = yield* makeFolders;
      yield* fileSystem.symlink(at("secret"), at("work/folder-link"));
      yield* fileSystem.symlink(at("secret/key.txt"), at("work/file-link"));
      yield* fileSystem.symlink(at("secret/not-there.txt"), at("work/empty-link"));
      yield* fileSystem.symlink(at("work/folder-link"), at("work/link-to-link"));
      yield* fileSystem.symlink(at("work/src"), at("work/inner-link"));
      for (const requested of [
        "folder-link",
        "folder-link/key.txt",
        "folder-link/new/file.txt",
        "link-to-link/key.txt",
        "file-link",
        "src/../folder-link/key.txt",
      ]) {
        assert.equal(yield* refusal(access, requested, "read"), "outside", requested);
        assert.equal(yield* refusal(access, requested, "write"), "outside", requested);
      }
      assert.equal(yield* refusal(access, "empty-link", "write"), "unreadable");
      assert.equal(
        yield* resolveWorkspacePath(access, "inner-link/a.txt", "write"),
        at("work/src/a.txt"),
      );
    }),
  );

  it.effect("never leaves the folders through the parent of a link", () =>
    Effect.gen(function* () {
      const { fileSystem, at, access } = yield* makeFolders;
      yield* fileSystem.makeDirectory(at("secret/deep"));
      yield* fileSystem.symlink(at("secret/deep"), at("work/deep-link"));
      assert.equal(yield* refusal(access, "deep-link/../key.txt"), "unreadable");
      assert.equal(
        yield* resolveWorkspacePath(access, "deep-link/../new.txt", "write"),
        at("work/new.txt"),
      );
      yield* runTool(access, "write_file", { path: "deep-link/../new.txt", content: "new" });
      assert.isFalse(yield* fileSystem.exists(at("secret/new.txt")));
    }),
  );

  it.effect("accepts a thread folder that is a link", () =>
    Effect.gen(function* () {
      const { fileSystem, at, access } = yield* makeFolders;
      yield* fileSystem.symlink(at("work"), at("linked-work"));
      const linked = { ...access, cwd: at("linked-work") };
      assert.equal(yield* resolveWorkspacePath(linked, "src/a.txt", "write"), at("work/src/a.txt"));
      assert.equal(yield* refusal(linked, "../secret/key.txt"), "outside");
    }),
  );

  it.effect("keeps file tools out of the Git data", () =>
    Effect.gen(function* () {
      const { at, access } = yield* makeFolders;
      for (const requested of [".git", ".git/hooks/pre-commit", ".GIT/config", "src/.git/config"]) {
        assert.equal(yield* refusal(access, requested, "write"), "git", requested);
      }
      assert.equal(
        yield* resolveWorkspacePath(access, ".gitignore", "write"),
        at("work/.gitignore"),
      );
    }),
  );

  it.effect("removes the limit only with full access", () =>
    Effect.gen(function* () {
      const { at, access } = yield* makeFolders;
      assert.equal(
        yield* resolveWorkspacePath({ ...access, fullAccess: true }, "../secret/key.txt", "write"),
        at("secret/key.txt"),
      );
    }),
  );

  it.effect("applies the limit to each file tool", () =>
    Effect.gen(function* () {
      const { fileSystem, at, access } = yield* makeFolders;
      yield* fileSystem.symlink(at("secret"), at("work/link"));
      for (const target of ["../secret", at("secret"), "link"]) {
        for (const [name, input] of [
          ["read_file", { path: `${target}/key.txt` }],
          ["write_file", { path: `${target}/new.txt`, content: "x" }],
          ["edit_file", { path: `${target}/key.txt`, old_text: "top", new_text: "no" }],
          ["list_files", { path: target }],
          ["search_text", { path: target, pattern: "secret" }],
          ["run_command", { command: "cat key.txt", cwd: target }],
        ] as const) {
          const result = yield* runTool(access, name, input);
          assert.isTrue(result.failed, `${name} ${target}`);
          assert.include(result.text, "outside the folders of this thread", `${name} ${target}`);
          assert.include(
            result.text,
            `The working directory is ${access.cwd}`,
            `${name} ${target}`,
          );
          assert.notInclude(result.text, "top secret");
        }
      }
      assert.equal(yield* fileSystem.readFileString(at("secret/key.txt")), "top secret");
      assert.isFalse(yield* fileSystem.exists(at("secret/new.txt")));
    }),
  );

  it.effect("does not list or search through a link to a folder outside", () =>
    Effect.gen(function* () {
      const { fileSystem, at, access } = yield* makeFolders;
      yield* fileSystem.symlink(at("secret"), at("work/link"));
      yield* fileSystem.symlink(at("secret/key.txt"), at("work/linked-key.txt"));
      const listed = yield* runTool(access, "list_files", { pattern: "**/*.txt" });
      assert.include(listed.text, "src/a.txt");
      assert.notInclude(listed.text, "link/key.txt");
      const found = yield* runTool(access, "search_text", { pattern: "secret|two" });
      assert.include(found.text, "two");
      assert.notInclude(found.text, "top secret");
      const escaped = yield* runTool(access, "list_files", { pattern: "../secret/*" });
      assert.notInclude(escaped.text, "key.txt");
    }),
  );

  it.effect("checks the path again after an approval", () =>
    Effect.gen(function* () {
      const { fileSystem, at, access } = yield* makeFolders;
      const write = yield* prepareBuiltInTool(toolContext(access), {
        function: { name: "write_file", arguments: { path: "later/key.txt", content: "changed" } },
      });
      yield* fileSystem.symlink(at("secret"), at("work/later"));
      const outcome = yield* write.run(() => Effect.void).pipe(Effect.result);
      assert.equal(outcome._tag, "Failure");
      assert.equal(yield* fileSystem.readFileString(at("secret/key.txt")), "top secret");

      const edit = yield* prepareBuiltInTool(toolContext(access), {
        function: {
          name: "edit_file",
          arguments: { path: "src/a.txt", old_text: "two", new_text: "three" },
        },
      });
      yield* fileSystem.writeFileString(at("work/src/a.txt"), "one\ntwo\nnew line\n");
      const stale = yield* edit.run(() => Effect.void).pipe(Effect.result);
      assert.equal(stale._tag, "Failure");
      assert.equal(yield* fileSystem.readFileString(at("work/src/a.txt")), "one\ntwo\nnew line\n");
    }),
  );
});

it.layer(NodeServices.layer, { excludeTestServices: true })("the file tools", (it) => {
  it.effect("ask before each change and not before a read", () =>
    Effect.gen(function* () {
      const { access } = yield* makeFolders;
      const asks = (name: string, input: unknown) =>
        prepareBuiltInTool(toolContext(access), { function: { name, arguments: input } }).pipe(
          Effect.map((tool) => tool.asksPermission),
        );
      assert.isFalse(yield* asks("read_file", { path: "src/a.txt" }));
      assert.isFalse(yield* asks("list_files", {}));
      assert.isFalse(yield* asks("search_text", { pattern: "one" }));
      assert.isTrue(yield* asks("write_file", { path: "c.txt", content: "c" }));
      assert.isTrue(
        yield* asks("edit_file", { path: "src/a.txt", old_text: "one", new_text: "1" }),
      );
      assert.isTrue(yield* asks("run_command", { command: "true" }));
    }),
  );

  it.effect("read, edit and search text", () =>
    Effect.gen(function* () {
      const { fileSystem, at, access } = yield* makeFolders;
      const read = yield* runTool(access, "read_file", { path: "src/a.txt" });
      assert.include(read.text, "two");
      yield* runTool(access, "edit_file", { path: "src/a.txt", old_text: "two", new_text: "$&2" });
      assert.equal(yield* fileSystem.readFileString(at("work/src/a.txt")), "one\n$&2\n");
      yield* fileSystem.writeFileString(at("work/src/twice.txt"), "x x");
      const twice = yield* runTool(access, "edit_file", {
        path: "src/twice.txt",
        old_text: "x",
        new_text: "y",
      });
      assert.isTrue(twice.failed);
      yield* runTool(access, "edit_file", {
        path: "src/twice.txt",
        old_text: "x",
        new_text: "y",
        replace_all: true,
      });
      assert.equal(yield* fileSystem.readFileString(at("work/src/twice.txt")), "y y");
      const missing = yield* runTool(access, "edit_file", {
        path: "src/a.txt",
        old_text: "not there",
        new_text: "y",
      });
      assert.isTrue(missing.failed);
      const bad = yield* runTool(access, "search_text", { pattern: "(" });
      assert.isTrue(bad.failed);
    }),
  );

  it.effect("change no file that is not UTF-8, and keep a byte order mark", () =>
    Effect.gen(function* () {
      const { fileSystem, at, access } = yield* makeFolders;
      const latin1 = Uint8Array.from([..."name=Jos"].map((letter) => letter.charCodeAt(0)));
      const bytes = Uint8Array.of(...latin1, 0xe9, 0x0a, 0x6f, 0x6e, 0x65, 0x0a);
      yield* fileSystem.writeFile(at("work/src/latin1.txt"), bytes);
      const read = yield* runTool(access, "read_file", { path: "src/latin1.txt" });
      assert.isFalse(read.failed);
      const edit = yield* runTool(access, "edit_file", {
        path: "src/latin1.txt",
        old_text: "one",
        new_text: "two",
      });
      const write = yield* runTool(access, "write_file", {
        path: "src/latin1.txt",
        content: "name=Jos\nVALUE=two\n",
      });
      for (const refused of [edit, write]) {
        assert.isTrue(refused.failed);
        assert.include(refused.text, "src/latin1.txt is not UTF-8 text");
      }
      assert.deepEqual(yield* fileSystem.readFile(at("work/src/latin1.txt")), bytes);

      const marked = at("work/src/marked.txt");
      yield* fileSystem.writeFileString(marked, "\uFEFFone\n");
      yield* runTool(access, "edit_file", {
        path: "src/marked.txt",
        old_text: "one",
        new_text: "two",
      });
      const mark = [0xef, 0xbb, 0xbf];
      assert.deepEqual([...(yield* fileSystem.readFile(marked))], [...mark, 0x74, 0x77, 0x6f, 10]);
      yield* runTool(access, "write_file", { path: "src/marked.txt", content: "six\n" });
      assert.deepEqual([...(yield* fileSystem.readFile(marked))], [...mark, 0x73, 0x69, 0x78, 10]);
    }),
  );

  it.effect("keep the line endings of a file", () =>
    Effect.gen(function* () {
      const { fileSystem, at, access } = yield* makeFolders;
      const target = at("work/src/lines.txt");
      const edited = Effect.fnUntraced(function* (
        before: string,
        old_text: string,
        new_text: string,
        replace_all = false,
      ) {
        yield* fileSystem.writeFileString(target, before);
        const result = yield* runTool(access, "edit_file", {
          path: "src/lines.txt",
          old_text,
          new_text,
          replace_all,
        });
        assert.isFalse(result.failed, result.text);
        return yield* fileSystem.readFileString(target);
      });
      const windows = "one\r\ntwo\r\nthree\r\n";
      const mixed = "one\r\ntwo\nthree\r\nfour\n";
      assert.equal(yield* edited(windows, "one", "one\nnew"), "one\r\nnew\r\ntwo\r\nthree\r\n");
      assert.equal(yield* edited("one\r\ntwo", "two", "two\nnew"), "one\r\ntwo\r\nnew");
      assert.equal(yield* edited(windows, "\ntwo", "\nnew\ntwo"), "one\r\nnew\r\ntwo\r\nthree\r\n");
      assert.equal(yield* edited(windows, "one\ntwo\n", "$&\n"), "$&\r\nthree\r\n");
      assert.equal(yield* edited("a.b\naxb\n", "a.b", "c\nd"), "c\nd\naxb\n");
      assert.equal(yield* edited(mixed, "two", "two\nnew"), "one\r\ntwo\nnew\nthree\r\nfour\n");
      assert.equal(
        yield* edited(mixed, "three", "three\nnew"),
        "one\r\ntwo\nthree\r\nnew\r\nfour\n",
      );
      assert.equal(yield* edited(mixed, "one\ntwo\nthree", "1\n2\n3"), "1\r\n2\n3\r\nfour\n");
      assert.equal(yield* edited("x\r\nx\n", "x", "x\ny", true), "x\r\ny\r\nx\ny\n");
      const long = Array.from({ length: 6_000 }, (_, line) => `line ${line} of the file`).join(
        "\n",
      );
      assert.equal(
        yield* edited(`first\r\n${long.replaceAll("\n", "\r\n")}\r\nlast`, long, "short"),
        "first\r\nshort\r\nlast",
      );

      const written = Effect.fnUntraced(function* (before: string, content: string) {
        yield* fileSystem.writeFileString(target, before);
        yield* runTool(access, "write_file", { path: "src/lines.txt", content });
        const bytes = yield* fileSystem.readFile(target);
        return new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
      });
      assert.equal(yield* written(windows, "one\nnew\n"), "one\r\nnew\r\n");
      assert.equal(yield* written(`\uFEFF${windows}`, "one\n"), "\uFEFFone\r\n");
      assert.equal(yield* written(mixed, "one\nnew\n"), "one\nnew\n");
      assert.equal(yield* written("one\n", "one\nnew\n"), "one\nnew\n");
    }),
  );

  it.effect("search with character sets, and stop a search that is too hard", () =>
    Effect.gen(function* () {
      const { fileSystem, at, access } = yield* makeFolders;
      yield* fileSystem.writeFileString(
        at("work/src/code.ts"),
        `const first_name = "a.b";\r\n\tcall(12);\nconst größe = 1;\n${"a".repeat(60)}!\n`,
      );
      const find = (pattern: string, rest: object = {}) =>
        runTool(access, "search_text", { pattern, ...rest }).pipe(Effect.map(({ text }) => text));
      assert.equal(yield* find("call\\(\\d+\\)"), "src/code.ts:2:\tcall(12);");
      assert.include(yield* find("[\\w.]+\\.b"), "src/code.ts:1:");
      assert.include(yield* find("CONST GRÖ", { ignore_case: true }), "src/code.ts:3:");
      assert.include(yield* find("one", { include: "*.txt" }), "src/a.txt:1:one");
      assert.equal(yield* find("one", { include: "*.ts" }), "[No line matches.]");
      assert.equal(yield* find("two", { path: "src/a.txt" }), "a.txt:2:two");
      assert.equal(yield* find("^(a+)+$"), "[No line matches.]");
      assert.include(yield* find("a(?=b)"), "no look-around");
      assert.include(yield* find("a", { include: "*a*a*a*a*a*a*a*a*a*b" }), "too complex");
    }),
  );

  it.effect("limit the time and the output of a command", () =>
    Effect.gen(function* () {
      const { fileSystem, at, access } = yield* makeFolders;
      const slow = yield* runTool(access, "run_command", {
        command: "(sleep 60 & echo $! > child.pid; wait)",
        timeout_seconds: 1,
      });
      assert.isTrue(slow.failed);
      assert.include(slow.text, "did not finish in 1 seconds");
      const child = Number((yield* fileSystem.readFileString(at("work/child.pid"))).trim());
      assert.throws(() => process.kill(child, 0));
      const large = yield* runTool(access, "run_command", {
        command: "i=0; while [ $i -lt 20000 ]; do echo line-$i; i=$((i+1)); done",
      });
      assert.isFalse(large.failed);
      assert.isBelow(large.text.length, 21_000);
      assert.include(large.text, "line-0\n");
      assert.include(large.text, "line-19999");
      const failed = yield* runTool(access, "run_command", { command: "echo no >&2; exit 3" });
      assert.isTrue(failed.failed);
      assert.include(failed.text, "no");
      assert.include(failed.text, "Exit code 3");
    }),
  );

  it.effect("offer no tool that changes files in plan mode", () =>
    Effect.sync(() => {
      assert.deepEqual(
        builtInTools(true).map((tool) => tool.function.name),
        ["read_file", "list_files", "search_text", "present_plan"],
      );
    }),
  );
});
