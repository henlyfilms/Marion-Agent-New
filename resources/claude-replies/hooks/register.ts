import type { EngineInterface, Register } from "claude-code";

const POLL_MS = 1_000;
const INBOX = "marion-agent-replies";
const REPLY = /^[0-9a-f-]{36}\.reply$/u;

async function inboxRoot($: EngineInterface): Promise<string> {
  const config = (await $.env.get("CLAUDE_CONFIG_DIR")) ?? `${await $.env.get("HOME")}/.claude`;
  return `${config}/${INBOX}`;
}

async function openInbox($: EngineInterface): Promise<string | null> {
  const root = await inboxRoot($);
  const folder = `${root}/${await $.session.id()}`;
  const entries = await $.fs.list(root).catch(() => null);
  if (entries === null) return null;
  await $.fs.write(`${folder}/ready`, String(await $.clock.now()));
  return folder;
}

async function deliver($: EngineInterface, folder: string): Promise<void> {
  const entries = await $.fs.list(folder).catch(() => []);
  const replies = entries
    .filter((entry) => entry.kind === "file" && !entry.isLink && REPLY.test(entry.name))
    .sort((left, right) => left.mtimeMs - right.mtimeMs);
  for (const { name } of replies) {
    const path = `${folder}/${name}`;
    const taken = `${path.slice(0, -".reply".length)}.taken`;
    await $.fs.rename(path, taken);
    await $.prompt.submit({ text: await $.fs.read(taken), asUser: true });
    await $.fs.remove(taken);
  }
}

export const register: Register = (on) => {
  on("session.start", async ($, e, next) => {
    const started = await next(e);
    const folder = await openInbox($);
    if (folder === null) return started;
    let busy = false;
    $.clock.every(POLL_MS, () => {
      if (busy) return;
      busy = true;
      void deliver($, folder)
        .catch((error: unknown) => $.ui.log(`Marion Agent reply: ${String(error)}`))
        .finally(() => {
          busy = false;
        });
    });
    return started;
  });
  on("session.end", async ($, e, next) => {
    const folder = `${await inboxRoot($)}/${await $.session.id()}`;
    await $.fs.remove(`${folder}/ready`).catch(() => undefined);
    return next(e);
  });
};
