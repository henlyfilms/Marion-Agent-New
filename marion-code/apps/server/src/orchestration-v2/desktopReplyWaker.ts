import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as SqlClient from "effect/sql/SqlClient";

import * as DesktopSessionGate from "./desktopSessionGate.ts";
import * as Orchestrator from "./Orchestrator.ts";

const CHECK_EVERY = "2 seconds";

/** When the last reply of each Claude session ended. A session with a reply that runs is left out. */
export const readLastWrites = Effect.fn("desktopReplyWaker.readLastWrites")(function* (
  sql: SqlClient.SqlClient,
  sessionIds: ReadonlyArray<string>,
) {
  const rows = yield* sql<{ readonly sessionId: string; readonly writtenAt: string }>`
    SELECT
      json_extract(provider_thread.payload_json, '$.nativeThreadRef.nativeId') AS "sessionId",
      MAX(run.completed_at) AS "writtenAt"
    FROM orchestration_v2_projection_provider_threads AS provider_thread
    JOIN orchestration_v2_projection_runs AS run
      ON run.provider_thread_id = provider_thread.provider_thread_id
    WHERE provider_thread.driver = 'claudeAgent'
      AND (provider_thread.thread_id LIKE 'desktop-session:%' OR provider_thread.thread_id LIKE 'import:%')
      AND json_extract(provider_thread.payload_json, '$.nativeThreadRef.nativeId') IN ${sql.in(sessionIds)}
      AND json_extract(run.payload_json, '$.startedAt') IS NOT NULL
    GROUP BY "sessionId"
    HAVING COUNT(*) = COUNT(run.completed_at)
  `;
  return new Map(rows.map(({ sessionId, writtenAt }) => [sessionId, Date.parse(writtenAt)]));
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const gate = yield* DesktopSessionGate.DesktopSessionGate;
    const sql = yield* SqlClient.SqlClient;
    yield* orchestrator.resumeDesktopReplies.pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not check the waiting replies of desktop threads.", { cause }),
      ),
      Effect.andThen(
        gate
          .refresh((sessionIds) => readLastWrites(sql, sessionIds))
          .pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("Could not refresh the sessions of the Claude app.", { cause }),
            ),
          ),
      ),
      Effect.repeat(Schedule.spaced(CHECK_EVERY)),
      Effect.forkScoped,
    );
  }),
);
