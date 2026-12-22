import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { COUNCIL_PROVIDERS, type CouncilProvider } from "@marion/contracts/ipc";
import { Effect } from "effect";
import { councilReport, runCouncil } from "../src/backend/agent/council";
import { generateTextWithoutTools } from "../src/backend/agent/profile-generation";
import { NO_PROVIDER_CREDENTIALS, requireProviderDriver } from "../src/backend/provider-drivers";

const OUT = resolve(import.meta.dirname, "../.marion-build/council-live");
const REQUEST_TIMEOUT_MS = 60_000;
const SMALL_MODELS = {
  claude: "claude-haiku-5-5",
  codex: "gpt-6-luna",
  antigravity: "gemini-4-neon",
} as const satisfies Record<CouncilProvider, string>;

const names = process.argv.slice(2);
const members = names.length > 0 ? COUNCIL_PROVIDERS.filter((provider) => names.includes(provider)) : COUNCIL_PROVIDERS;
const input = {
  question: "A two-person team starts a small internal web tool. Should it use SQLite or PostgreSQL first?",
  context: "One server, fewer than 50 users, daily backups are required. Answer in 60 words or fewer.",
  members: [...members],
};
const startedAt = Date.now();
const seconds = () => `${((Date.now() - startedAt) / 1000).toFixed(1)}s`;

const council = await Effect.runPromise(
  runCouncil({
    runId: "council-live",
    input,
    seat: (provider) =>
      Effect.succeed({
        provider,
        model: {
          provider,
          id: SMALL_MODELS[provider],
          name: SMALL_MODELS[provider],
          description: "",
          defaultReasoningEffort: "low",
          supportedReasoningEfforts: ["low"],
        },
      }),
    ask: ({ provider, model }, prompt) =>
      Effect.gen(function* () {
        const driver = requireProviderDriver(provider);
        const bundledExecutable = process.env[`MARION_${provider.toUpperCase()}_PATH`] ?? null;
        const cli = yield* driver.resolveCli({ bundledExecutable });
        const client = (driver.createProfileClient ?? driver.createClient)(
          cli,
          REQUEST_TIMEOUT_MS,
          NO_PROVIDER_CREDENTIALS,
        );
        return yield* generateTextWithoutTools(client, model, prompt);
      }).pipe(
        Effect.mapError((failure) => (failure.cause instanceof Error ? failure.cause : new Error(String(failure)))),
      ),
    show: (run) => {
      const states = run.council?.members.map((member) => `${member.provider}=${member.status}`).join(" ");
      process.stdout.write(`${seconds()} ${run.status} ${states}\n`);
    },
  }),
);
mkdirSync(OUT, { recursive: true });
writeFileSync(
  resolve(OUT, "report.json"),
  `${JSON.stringify({ council, report: JSON.parse(councilReport(input, council)) }, null, 2)}\n`,
);
process.stdout.write(`${JSON.stringify(council, null, 2)}\n`);
process.exit(council.members.every((member) => member.answer !== null) ? 0 : 1);
