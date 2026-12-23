import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { CheckpointRef } from "@marion-code/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as GitVcsDriver from "./GitVcsDriver.ts";
import * as VcsProcess from "./VcsProcess.ts";

const layer = Layer.mergeAll(GitVcsDriver.layerVcs, GitVcsDriver.layer).pipe(
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "mc-private-restore-config-" })),
  Layer.provideMerge(VcsProcess.layer),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);
const checkpointRef = CheckpointRef.make("refs/t3/checkpoints/private");

const makeRepo = Effect.fn("makeRepo")(function* (folder = ".") {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const process = yield* VcsProcess.VcsProcess;
  const calls: Array<ReadonlyArray<string>> = [];
  let refuse: ((args: ReadonlyArray<string>) => boolean) | null = null;
  const driver = yield* GitVcsDriver.makeVcsDriverShape().pipe(
    Effect.provideService(VcsProcess.VcsProcess, {
      run: (input) => {
        calls.push(input.args);
        return process.run(
          refuse?.(input.args) === true ? { ...input, args: ["no-such-command"] } : input,
        );
      },
    }),
  );
  const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "mc-private-" }));
  const cwd = path.join(root, folder);
  const git = (...args: ReadonlyArray<string>) =>
    Effect.map(driver.execute({ operation: "test", cwd: root, args }), ({ stdout }) => stdout);
  const write = Effect.fnUntraced(function* (file: string, text: string) {
    yield* fs.makeDirectory(path.dirname(path.join(root, file)), { recursive: true });
    yield* fs.writeFileString(path.join(root, file), text);
  });
  const read = (file: string) =>
    fs.readFileString(path.join(root, file)).pipe(Effect.orElseSucceed(() => null));
  yield* fs.makeDirectory(cwd, { recursive: true });
  yield* git("init");
  yield* git("config", "user.name", "Test");
  yield* git("config", "user.email", "test@test.com");
  return {
    root,
    git,
    write,
    read,
    calls,
    refuse: (which: typeof refuse) => {
      refuse = which;
    },
    remove: (file: string) => fs.remove(path.join(root, file), { recursive: true }),
    capture: driver.checkpoints.captureCheckpoint({ cwd, checkpointRef }),
    restore: driver.checkpoints.restoreCheckpoint({ cwd, checkpointRef, fallbackToHead: false }),
  };
});

const NAMES = [
  ".npmrc",
  "my [prod] keys/.env.local",
  "schlüssel/日本*?.pem",
  "decompose\u0301/id_rsa",
  "!important.key",
];

it.effect.each([".", "apps/my [web]"])(
  "a rewind keeps every private file in the folder as it is (%s)",
  (folder) =>
    Effect.gen(function* () {
      const repo = yield* makeRepo(folder);
      const at = (file: string) => `${folder}/${file}`;
      for (const name of NAMES) yield* repo.write(at(name), "committed\n");
      yield* repo.write(at("code.ts"), "old\n");
      yield* repo.write(at("staged-away/.env"), "committed\n");
      yield* repo.write("outside/.env", "committed\n");
      yield* repo.git("add", "-A");
      yield* repo.git("commit", "-m", "first");
      yield* repo.capture;

      for (const name of NAMES) yield* repo.write(at(name), "my token\n");
      yield* repo.write(at("code.ts"), "new\n");
      yield* repo.write(at("new/.env"), "staged token\n");
      yield* repo.write(at("new/other.ts"), "new\n");
      yield* repo.git("add", "-A");
      yield* repo.write(at("loose/.env"), "loose token\n");
      yield* repo.git("rm", "--cached", "--", `:(literal)${at("staged-away/.env")}`);
      yield* repo.write(at("staged-away/.env"), "only copy\n");
      yield* repo.write("outside/.env", "outside\n");

      assert.isTrue(yield* repo.restore);

      for (const name of NAMES) assert.equal(yield* repo.read(at(name)), "my token\n", name);
      assert.equal(yield* repo.read(at("new/.env")), "staged token\n");
      assert.equal(yield* repo.read(at("loose/.env")), "loose token\n");
      assert.equal(yield* repo.read(at("staged-away/.env")), "only copy\n");
      assert.equal(yield* repo.read("outside/.env"), "outside\n");
      assert.equal(yield* repo.read(at("code.ts")), "old\n");
      assert.isNull(yield* repo.read(at("new/other.ts")));
      assert.equal(yield* repo.git("diff", "--cached", "--name-only", "--", folder), "");
    }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("a rewind keeps a private file that the checkpoint does not have", () =>
  Effect.gen(function* () {
    const repo = yield* makeRepo();
    yield* repo.write("code.ts", "old\n");
    yield* repo.git("add", "-A");
    yield* repo.git("commit", "-m", "first");
    yield* repo.capture;
    yield* repo.write(".npmrc", "token\n");
    yield* repo.write("code.ts", "new\n");
    yield* repo.git("add", "-A");
    yield* repo.git("commit", "-m", "second");

    assert.isTrue(yield* repo.restore);

    assert.equal(yield* repo.read(".npmrc"), "token\n");
    assert.equal(yield* repo.read("code.ts"), "old\n");
    assert.equal(yield* repo.git("status", "--porcelain"), " M code.ts\n");
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect(
  "a rewind still removes new source files in a folder with the name of a private file",
  () =>
    Effect.gen(function* () {
      const repo = yield* makeRepo();
      yield* repo.write("code.ts", "one");
      yield* repo.git("add", "-A");
      yield* repo.git("commit", "-m", "first");
      yield* repo.capture;
      yield* repo.write("aws/credentials", "key");
      yield* repo.write("src/credentials/index.ts", "new");
      yield* repo.restore;
      assert.equal(yield* repo.read("aws/credentials"), "key");
      assert.isNull(yield* repo.read("src/credentials/index.ts"));
    }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("a rewind brings back a private file that is not in the folder any more", () =>
  Effect.gen(function* () {
    const repo = yield* makeRepo();
    yield* repo.write("a/.env", "saved\n");
    yield* repo.git("add", "-A");
    yield* repo.git("commit", "-m", "first");
    yield* repo.capture;
    yield* repo.git("rm", "-r", "a");

    assert.isTrue(yield* repo.restore);

    assert.equal(yield* repo.read("a/.env"), "saved\n");
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("a rewind keeps private files that Git hides or that a file would replace", () =>
  Effect.gen(function* () {
    const repo = yield* makeRepo();
    yield* repo.write("config", "a file\n");
    yield* repo.write("credentials/readme.md", "a folder\n");
    yield* repo.write("flagged/.env", "committed\n");
    yield* repo.write("hidden/.env", "committed\n");
    yield* repo.write("code.ts", "old\n");
    yield* repo.git("add", "-A");
    yield* repo.git("commit", "-m", "first");
    yield* repo.capture;
    yield* repo.git("rm", "-r", "config", "credentials", "hidden/.env");
    yield* repo.git("update-index", "--assume-unchanged", "flagged/.env");
    yield* repo.write("flagged/.env", "flagged token\n");
    yield* repo.write(".gitignore", ".env\n");
    yield* repo.write("config/deep/.env", "deep token\n");
    yield* repo.write("credentials", "a token\n");
    yield* repo.write("hidden/.env", "hidden token\n");
    yield* repo.write("later/.gitignore", "id_rsa\n");
    yield* repo.write("later/id_rsa", "later token\n");
    yield* repo.write("code.ts", "new\n");

    assert.isTrue(yield* repo.restore);

    assert.equal(yield* repo.read("flagged/.env"), "flagged token\n");
    assert.equal(yield* repo.read("config/deep/.env"), "deep token\n");
    assert.equal(yield* repo.read("credentials"), "a token\n");
    assert.equal(yield* repo.read("hidden/.env"), "hidden token\n");
    assert.equal(yield* repo.read("later/id_rsa"), "later token\n");
    assert.isNull(yield* repo.read(".gitignore"));
    assert.equal(yield* repo.read("code.ts"), "old\n");
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect.each(["ls-files --others", "restore", "clean"])(
  "a rewind whose %s step fails leaves private files as they are",
  (step) =>
    Effect.gen(function* () {
      const repo = yield* makeRepo();
      yield* repo.write(".npmrc", "committed\n");
      yield* repo.write("code.ts", "old\n");
      yield* repo.git("add", "-A");
      yield* repo.git("commit", "-m", "first");
      yield* repo.capture;
      yield* repo.write(".npmrc", "token\n");
      yield* repo.write("code.ts", "new\n");
      yield* repo.write("new/.env", "new token\n");
      yield* repo.git("add", "-A");
      repo.refuse((args) => step.split(" ").every((word) => args.includes(word)));

      yield* Effect.exit(repo.restore);
      repo.refuse(null);

      assert.equal(yield* repo.read(".npmrc"), "token\n");
      assert.equal(yield* repo.read("new/.env"), "new token\n");
      if (step === "clean") assert.equal(yield* repo.read("code.ts"), "old\n");
      else assert.equal(yield* repo.read("code.ts"), "new\n");
    }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect(
  "a rewind reads more than 16 MB of new file names",
  () =>
    Effect.gen(function* () {
      const repo = yield* makeRepo();
      yield* repo.write("code.ts", "old\n");
      yield* repo.git("add", "-A");
      yield* repo.git("commit", "-m", "first");
      yield* repo.capture;
      yield* repo.write("code.ts", "new\n");
      const deep = `node_modules/${Array.from({ length: 3 }, () => "p".repeat(240)).join("/")}`;
      yield* repo.write(`${deep}/.npmrc`, "token\n");
      const fs = yield* FileSystem.FileSystem;
      yield* Effect.forEach(
        Array.from({ length: 18_000 }, (_, index) => `${"f".repeat(200)}${index}`),
        (name) => fs.writeFileString(`${repo.root}/${deep}/${name}`, ""),
        { concurrency: 64, discard: true },
      );

      assert.isTrue(yield* repo.restore);

      assert.equal(yield* repo.read(`${deep}/.npmrc`), "token\n");
      assert.deepEqual(yield* fs.readDirectory(`${repo.root}/${deep}`), [".npmrc"]);
      assert.equal(yield* repo.read("code.ts"), "old\n");
      const changes = repo.calls.findIndex((args) => args.includes("restore"));
      const lists = repo.calls.findIndex(
        (args) => args.includes("--others") && args.includes("-z"),
      );
      assert.isTrue(lists !== -1 && lists < changes);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  60_000,
);
