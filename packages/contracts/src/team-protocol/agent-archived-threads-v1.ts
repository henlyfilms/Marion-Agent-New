import { AGENT_TASKS_CODECS, AGENT_TASKS_ROUTES } from "./agent-tasks-v1";

export const AGENT_ARCHIVED_THREADS_CAPABILITY = "agent-archived-threads-v1";

const start = AGENT_TASKS_CODECS.get(AGENT_TASKS_ROUTES.start)?.response;
if (!start) throw new Error(`No agent-tasks-v1 codec for ${AGENT_TASKS_ROUTES.start}.`);
