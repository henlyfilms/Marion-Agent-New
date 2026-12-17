// @vitest-environment node
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CodexOutsideHomeUnavailable, modelSettings, prepareCodexOutsideHome } from "./codex-outside-home";

const roots: string[] = [];

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "codex-outside-home-"));
  roots.push(root);
  const source = join(root, "source");
  mkdirSync(join(source, "skills", "private"), { recursive: true });
  writeFileSync(join(source, "auth.json"), "{}", { mode: 0o600 });
  writeFileSync(join(source, "auth.lock"), "");
  writeFileSync(join(source, "AGENTS.md"), "private");
  writeFileSync(join(source, "AGENTS.override.md"), "private");
  writeFileSync(join(source, "skills", "private", "SKILL.md"), "private");
  return { root, source, homes: join(root, "homes") };
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("the Codex home of outside chats", () => {
  it("shares only the sign-in files and keeps instructions, skills and other settings out", () => {
    const { source, homes } = fixture();
    writeFileSync(
      join(source, "config.toml"),
      [
        'model = "gpt-test"',
        'model_provider = "local"',
        'profile = "work"',
        'developer_instructions = "private"',
        "[model_providers.local]",
        'base_url = "http://127.0.0.1:1/v1"',
        'experimental_bearer_token = "secret"',
        "[profiles.work]",
        'model = "gpt-work"',
        'developer_instructions = "private"',
        "[mcp_servers.private]",
        'command = "private"',
        "",
      ].join("\n"),
    );
    const home = prepareCodexOutsideHome(homes, source);
    expect(readdirSync(home).sort()).toEqual(["auth.json", "auth.lock", "config.toml"]);
    for (const name of ["auth.json", "auth.lock"]) {
      expect(lstatSync(join(home, name)).isSymbolicLink()).toBe(true);
      expect(readlinkSync(join(home, name))).toBe(join(source, name));
    }
    expect(statSync(home).mode & 0o777).toBe(0o700);
    expect(statSync(join(home, "config.toml")).mode & 0o777).toBe(0o600);
    const config = readFileSync(join(home, "config.toml"), "utf8");
    expect(config).toContain('model = "gpt-work"');
    expect(config).toContain("base_url");
    expect(config).not.toContain("private");
    expect(config).not.toContain("secret");
  });

  it("removes instruction files that appear later and keeps one home per source", () => {
    const { source, homes } = fixture();
    const home = prepareCodexOutsideHome(homes, source);
    writeFileSync(join(home, "AGENTS.md"), "x");
    writeFileSync(join(home, "AGENTS.override.md"), "x");
    mkdirSync(join(home, "skills"));
    expect(prepareCodexOutsideHome(homes, source)).toBe(home);
    expect(readdirSync(home).sort()).toEqual(["auth.json", "auth.lock", "config.toml"]);
  });

  it("refuses a source without a file sign-in and writes nothing in it", () => {
    const { source, homes } = fixture();
    rmSync(join(source, "auth.lock"));
    const before = readdirSync(source).sort();
    expect(() => prepareCodexOutsideHome(homes, source)).toThrow(CodexOutsideHomeUnavailable);
    expect(readdirSync(source).sort()).toEqual(before);
  });

  it("keeps only model and sign-in settings", () => {
    expect(
      modelSettings({ model: "m", hooks: { x: 1 }, features: { shell_tool: true }, forced_login_method: "chatgpt" }),
    ).toEqual({
      model: "m",
      forced_login_method: "chatgpt",
    });
  });
});
