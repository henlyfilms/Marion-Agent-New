/** Codex waits for its sign-in on the first of these ports, or on the second when that one is taken. */
const CODEX_PORTS: ReadonlyArray<number> = [1455, 1457];
/** Claude Code asks the system for a free port, and Linux gives none below this one. */
const FIRST_FREE_PORT = 32_768;

export const isCodexSignInPort = (port: number) => CODEX_PORTS.includes(port);

export const isClaudeSignInPort = (port: number) =>
  Number.isInteger(port) && port >= FIRST_FREE_PORT && port <= 65_535;

/** The ports on which a known provider can wait for its sign-in page. */
export const isProviderSignInPort = (port: number) =>
  isCodexSignInPort(port) || isClaudeSignInPort(port);
