import { AGENT_TASKS_CODECS, AGENT_TASKS_ROUTES } from "./agent-tasks-v1";

export const AGENT_THREAD_PAGES_CAPABILITY = "agent-thread-pages-v1";

const read = AGENT_TASKS_CODECS.get(AGENT_TASKS_ROUTES.read)?.response;
if (!read) throw new Error(`No agent-tasks-v1 codec for ${AGENT_TASKS_ROUTES.read}.`);
