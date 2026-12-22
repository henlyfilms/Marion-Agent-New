import { describe, expect, it } from "vite-plus/test";

import { expandPromptCommand, parsePromptCommand, PROMPT_COMMANDS } from "./promptCommands.ts";

describe("prompt commands", () => {
  it("expands each command and keeps the whole request", () => {
    for (const name of PROMPT_COMMANDS) {
      const text = expandPromptCommand(`/${name} First line\nSecond line`);
      expect(text.startsWith("/")).toBe(false);
      expect(text.endsWith("First line\nSecond line")).toBe(true);
      expect(parsePromptCommand(`/${name}`)).toEqual({ name, request: "" });
    }
  });

  it("leaves provider commands, paths and other text as they are", () => {
    for (const text of ["/compact", "/councils x", "/check/file.ts", "use /council", "/clear"]) {
      expect(expandPromptCommand(text)).toBe(text);
    }
  });
});
