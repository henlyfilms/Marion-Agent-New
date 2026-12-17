const fs = require("node:fs");
const { randomUUID } = require("node:crypto");

const args = process.argv.slice(2);
const logPath = process.env.BUILDER_FAKE_LOG;
const log = (entry) => {
  if (logPath) fs.appendFileSync(logPath, `${JSON.stringify({ fake: "claude", pid: process.pid, ...entry })}\n`);
};
const LOGGED_ENV = ["CLAUDE_CONFIG_DIR"];
log({
  argv: args,
  env: Object.fromEntries(LOGGED_ENV.flatMap((name) => (process.env[name] ? [[name, process.env[name]]] : []))),
  apiKey: Boolean(process.env.ANTHROPIC_API_KEY),
});
if (args.includes("--version")) {
  process.stdout.write("2.1.337 (Claude Code)\n");
  process.exit(0);
}
if (!args.includes("--input-format")) {
  process.stdout.write("{}\n");
  process.exit(0);
}

const option = (name) => {
  const joined = args.find((arg) => arg.startsWith(`${name}=`));
  if (joined) return joined.slice(name.length + 1);
  const index = args.indexOf(name);
  return index < 0 ? null : (args[index + 1] ?? null);
};
const sessionId = option("--resume") ?? option("--session-id") ?? randomUUID();
const model = option("--model") ?? "claude-opus-5-5";
const write = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const frame = (message) => ({ ...message, parent_tool_use_id: null, session_id: sessionId });

function assistant(uuid, text, usage, extra) {
  write(
    frame({
      type: "assistant",
      uuid,
      ...extra,
      message: {
        id: `msg_${uuid}`,
        type: "message",
        role: "assistant",
        model,
        content: [{ type: "text", text }],
        stop_reason: "end_turn",
        usage,
      },
    }),
  );
}

function result(text, failed, usage, cost, modelUsage) {
  write(
    frame({
      type: "result",
      subtype: "success",
      is_error: failed,
      result: text,
      uuid: randomUUID(),
      terminal_reason: failed ? "api_error" : "completed",
      duration_ms: 1,
      duration_api_ms: 1,
      num_turns: 1,
      total_cost_usd: cost,
      usage,
      ...(modelUsage ? { modelUsage } : {}),
      permission_denials: [],
    }),
  );
}

function init() {
  write(
    frame({
      type: "system",
      subtype: "init",
      uuid: randomUUID(),
      cwd: process.cwd(),
      model,
      tools: ["Bash", "Read", "Edit", "Write"],
      mcp_servers: [],
      permissionMode: option("--permission-mode") ?? "default",
      apiKeySource: "none",
      claude_code_version: "2.1.337",
      slash_commands: [],
      output_style: "default",
    }),
  );
}

function toolUse(id, name, input) {
  const uuid = randomUUID();
  write(
    frame({
      type: "assistant",
      uuid,
      message: {
        id: `msg_${uuid}`,
        type: "message",
        role: "assistant",
        model,
        content: [{ type: "tool_use", id, name, input }],
        stop_reason: "tool_use",
        usage: { input_tokens: 20, output_tokens: 6 },
      },
    }),
  );
}

function toolResult(id, content, failed) {
  write(
    frame({
      type: "user",
      uuid: randomUUID(),
      message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content, is_error: failed }] },
    }),
  );
}

function showActivity() {
  toolUse("toolu_command", "Bash", { command: "npm test", description: "Run the tests" });
  toolResult("toolu_command", "Exit code 1\n1 test failed", true);
  const path = require("node:path").join(process.cwd(), "notes.md");
  fs.writeFileSync(path, "fixed\n");
  toolUse("toolu_edit", "Write", { file_path: path, content: "fixed\n" });
  toolResult("toolu_edit", `File created successfully at: ${path}`, false);
}

function turn(message) {
  const text = JSON.stringify(message.message);
  log({ prompt: text.slice(0, 600) });
  init();
  const uuid = randomUUID();
  const limit = /FAKE:LIMIT:([^\s"\\]+)/u.exec(text)?.[1];
  if (limit) {
    fs.appendFileSync(limit, "first change\n");
    const failure = "You hit your usage limit. Try again later.";
    assistant(uuid, failure, { input_tokens: 12, output_tokens: 4 }, { error: "rate_limit" });
    result(failure, true, { input_tokens: 12, output_tokens: 4 }, 0);
    return;
  }
  if (text.includes("FAKE:ACTIVITY")) {
    showActivity();
    const usage = { input_tokens: 30, output_tokens: 9 };
    assistant(randomUUID(), "Fixed the notes.", usage);
    result("Fixed the notes.", false, usage, 0);
    return;
  }
  if (text.includes("FAKE:USAGE")) {
    const usage = {
      input_tokens: 15,
      cache_creation_input_tokens: 24_000,
      cache_read_input_tokens: 80_000,
      output_tokens: 1_300,
    };
    assistant(uuid, "Claude done", usage);
    result("Claude done", false, usage, 1.234, {
      [model]: {
        inputTokens: usage.input_tokens,
        outputTokens: usage.output_tokens,
        cacheReadInputTokens: usage.cache_read_input_tokens,
        cacheCreationInputTokens: usage.cache_creation_input_tokens,
        webSearchRequests: 0,
        costUSD: 1.234,
        contextWindow: 1_000_000,
        maxOutputTokens: 64_000,
      },
    });
    return;
  }
  const usage = { input_tokens: 12, output_tokens: 4 };
  assistant(uuid, "OK from fake Claude", usage);
  result("OK from fake Claude", false, usage, 0);
}

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let newline = buffer.indexOf("\n");
  while (newline >= 0) {
    const line = buffer.slice(0, newline).trim();
    buffer = buffer.slice(newline + 1);
    newline = buffer.indexOf("\n");
    if (!line) continue;
    const message = JSON.parse(line);
    if (message.type === "control_request") {
      const servers = message.request?.servers;
      log({ control: message.request?.subtype, ...(servers ? { mcpServers: Object.keys(servers) } : {}) });
      const response = message.request?.subtype === "mcp_set_servers" ? { added: [], removed: [], errors: {} } : {};
      write({ type: "control_response", response: { subtype: "success", request_id: message.request_id, response } });
    } else if (message.type === "user") turn(message);
  }
});
process.stdin.on("end", () => process.exit(0));
