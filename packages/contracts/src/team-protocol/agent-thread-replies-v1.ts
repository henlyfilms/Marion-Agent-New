import { AGENT_TASKS_CODECS, AGENT_TASKS_ROUTES } from "./agent-tasks-v1";

export const AGENT_THREAD_REPLIES_CAPABILITY = "agent-thread-replies-v1";

const receipt = AGENT_TASKS_CODECS.get(AGENT_TASKS_ROUTES.send)?.response;
if (!receipt) throw new Error(`No agent-tasks-v1 codec for ${AGENT_TASKS_ROUTES.send}.`);
