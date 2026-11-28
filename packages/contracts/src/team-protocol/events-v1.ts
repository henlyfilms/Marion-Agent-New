import { fields, identifier, oneOf, variant } from "./admin-wire";

export const EVENTS_CAPABILITY = "events-v1";

const owner = variant({
  agent: fields({ kind: oneOf("agent"), id: identifier }),
  channel: fields({ kind: oneOf("channel"), id: identifier }),
});

export { owner as routineOwner };
