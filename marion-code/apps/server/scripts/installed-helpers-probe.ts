import { readFileSync, writeFileSync } from "node:fs";
import * as HostProcess from "@marion-code/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { runSelfHelper } from "../src/process/SelfHelper.ts";
import { InputSchema } from "./installed-helpers-input.ts";

const decodeInput = Schema.decodeUnknownSync(Schema.fromJsonString(InputSchema));

interface ProbeRun {
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly error: string | null;
}

interface ProbeOutcome {
  readonly name: string;
  readonly legacy: ProbeRun;
  readonly current: ProbeRun;
}

interface ProbeReport {
  readonly canRunSelf: boolean;
  readonly electron: string | undefined;
  readonly processType: string | undefined;
  readonly outcomes: readonly ProbeOutcome[];
}

const TEXT_LIMIT = 4000;

const run = (effect: ReturnType<typeof runSelfHelper>): Promise<ProbeRun> =>
  Effect.runPromise(
    effect.pipe(
      Effect.timeout("60 seconds"),
      Effect.match({
        onSuccess: (result) => ({
          exitCode: result.exitCode,
          stdout: result.stdout.slice(0, TEXT_LIMIT),
          stderr: result.stderr.slice(-TEXT_LIMIT),
          error: null,
        }),
        onFailure: (error) => ({ exitCode: null, stdout: "", stderr: "", error: String(error) }),
      }),
    ),
  );

async function main(): Promise<void> {
  const input = decodeInput(readFileSync(process.argv[2] ?? "", "utf8"));
  const outcomes: ProbeOutcome[] = [];
  for (const probe of input.cases) {
    const legacy = await run(
      runSelfHelper(probe.legacy).pipe(Effect.provideService(HostProcess.CanRunSelf, true)),
    );
    const current = await run(runSelfHelper(probe.current));
    outcomes.push({ name: probe.name, legacy, current });
  }
  const report: ProbeReport = {
    canRunSelf: HostProcess.CanRunSelf.defaultValue(),
    electron: process.versions.electron,
    processType: "type" in process && typeof process.type === "string" ? process.type : undefined,
    outcomes,
  };
  writeFileSync(input.outputPath, JSON.stringify(report, null, 2));
  process.exit(0);
}

main().catch((error: unknown) => {
  process.stderr.write(
    `${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
  );
  process.exit(1);
});
