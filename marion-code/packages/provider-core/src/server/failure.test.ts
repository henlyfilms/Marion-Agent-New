import { assert, it } from "@effect/vitest";
import {
  NodeId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderSetupError,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  ThreadId,
} from "@marion-code/contracts";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import {
  knownProviderFailureMessage,
  makeProviderFailure,
  makeProviderFailureTurnItem,
  MAX_PROVIDER_FAILURE_MESSAGE_LENGTH,
  ContextHandoffBudgetError,
  ContextHandoffBackgroundWorkError,
} from "./failure.ts";
import * as IdAllocator from "./IdAllocator.ts";
import * as ProviderAdapter from "@marion-code/provider-core/server/ProviderAdapter";

it("redacts credentials and URL secrets from provider failures", () => {
  const failure = makeProviderFailure({
    message:
      'request failed: Authorization: Bearer bearer-secret https://user:pass@example.test/path?access_token=url-secret#fragment {"token":"json-secret"} api_key=key-secret sk-abcdefghijklmnop',
    code: "provider_rejected",
    class: "provider_error",
  });

  assert.equal(failure.class, "provider_error");
  assert.equal(failure.code, "provider_rejected");
  assert.include(failure.message, "[REDACTED]");
  assert.include(failure.message, "https://example.test/path");
  assert.notInclude(failure.message, "bearer-secret");
  assert.notInclude(failure.message, "user:pass");
  assert.notInclude(failure.message, "url-secret");
  assert.notInclude(failure.message, "json-secret");
  assert.notInclude(failure.message, "key-secret");
  assert.notInclude(failure.message, "sk-abcdefghijklmnop");
});

it("redacts credentials whose key names end in a credential word", () => {
  const failure = makeProviderFailure({
    code: '{"refresh_token":"code value"}',
    message:
      'oauth refresh failed: client_secret=client-value refresh_token=refresh-value {"client_secret":"json-value"} clientSecret: camel-value X-Auth-Token: header-value max_tokens=4096',
  });

  assert.equal(failure.code, '{"refresh_token":"[REDACTED]"}');
  assert.equal(
    failure.message,
    'oauth refresh failed: client_secret=[REDACTED] refresh_token=[REDACTED] {"client_secret":"[REDACTED]"} clientSecret: [REDACTED] X-Auth-Token: [REDACTED] max_tokens=4096',
  );
});

it("reports an oversized provider request as not retryable instead of the gateway's error page", () => {
  for (const message of [
    "413 <html>\n<head><title>413 Request Entity Too Large</title></head>\n<body>\n<center><h1>413 Request Entity Too Large</h1></center>\n<hr><center>nginx</center>\n</body>\n</html>",
    "unexpected status 413 Payload Too Large: request body exceeds the limit",
    'API Error: 413 {"type":"error","error":{"type":"request_too_large"}}',
  ]) {
    const failure = makeProviderFailure({ message, class: "provider_error", retryable: true });

    assert.equal(failure.class, "provider_error");
    assert.equal(failure.retryable, false);
    assert.equal(
      failure.message,
      "This thread's request is too large for the provider (HTTP 413), so retrying fails the same way. Start a fresh session with /clear, or continue in a new thread.",
    );
  }
  for (const message of [
    "Request too large for gpt-4o on tokens per min (TPM): Limit 30000, Requested 41300.",
    "Rate limited after 413 requests.",
    "Tool result content too large to return.",
  ]) {
    const failure = makeProviderFailure({ message, retryable: true });
    assert.equal(failure.message, message);
    assert.equal(failure.retryable, true);
  }
});

it("does not expose arbitrary cause messages and preserves explicit messages", () => {
  const cause = new Error("Adapter failed", {
    cause: new Error("Session expired. Sign in again."),
  });
  for (const value of [
    cause,
    Cause.fail(cause),
    "Session expired. Sign in again.",
    { message: "Session expired. Sign in again." },
  ]) {
    assert.equal(makeProviderFailure({ cause: value }).message, "Provider turn failed.");
    assert.equal(
      makeProviderFailure({ cause: value, message: "Provider connection closed." }).message,
      "Provider connection closed.",
    );
  }
});

it("preserves actionable Marion Code errors wrapped by turn startup", () => {
  for (const error of [
    new ContextHandoffBudgetError(),
    new ContextHandoffBackgroundWorkError(),
    new ProviderSetupError({
      instanceId: ProviderInstanceId.make("codex"),
      operation: "runtime",
      detail: "Codex 0.144.3 does not work with this Marion Code release.",
    }),
  ]) {
    const cause = new ProviderAdapter.ProviderAdapterTurnStartError({
      driver: ProviderDriverKind.make("codex"),
      threadId: ThreadId.make("thread:handoff-error"),
      providerThreadId: ProviderThreadId.make("provider-thread:handoff-error"),
      runId: RunId.make("run:handoff-error"),
      cause: error,
    });
    assert.equal(makeProviderFailure({ cause: Cause.fail(cause) }).message, error.message);
  }
  const unanswered = {
    _tag: "CodexAppServerUnresponsiveError",
    message: "Codex app-server did not answer turn/start within 2 minutes.",
  };
  assert.equal(
    makeProviderFailure({
      cause: Cause.fail({ _tag: "ProviderAdapterEventStreamError", cause: unanswered }),
    }).message,
    unanswered.message,
  );
});

it("tells the user to sign in only when an ACP agent answers auth_required", () => {
  const providerSessionId = ProviderSessionId.make("provider-session:private-id");
  const sessionOpenFailure = (code: number) => ({
    _tag: "ProviderSessionOpenError",
    cause: new ProviderAdapter.ProviderAdapterOpenSessionError({
      driver: ProviderDriverKind.make("acpRegistry"),
      providerSessionId,
      cause: Cause.fail({ _tag: "AcpRequestError", code, errorMessage: "Private agent text" }),
    }),
  });

  assert.equal(
    makeProviderFailure({ cause: Cause.fail(sessionOpenFailure(-32000)) }).message,
    "The provider needs you to sign in. Sign in from its provider settings or with its own CLI or app, then retry the turn.",
  );
  assert.isUndefined(knownProviderFailureMessage(sessionOpenFailure(-32603)));
});

it("surfaces Codex managed requirements rejections for simple and compound policy variants", () => {
  const codexRejection = (message: string) =>
    new ProviderAdapter.ProviderAdapterTurnStartError({
      driver: ProviderDriverKind.make("codex"),
      threadId: ThreadId.make("thread:codex-requirements"),
      providerThreadId: ProviderThreadId.make("provider-thread:codex-requirements"),
      runId: RunId.make("run:codex-requirements"),
      cause: {
        _tag: "CodexAppServerRequestError",
        method: "turn/start",
        message,
      },
    });

  assert.equal(
    makeProviderFailure({
      cause: Cause.fail(
        codexRejection(
          "invalid thread settings override: invalid value for `approval_policy`: `Never` is not in the allowed set [OnRequest, UnlessTrusted]",
        ),
      ),
    }).message,
    "Codex's managed requirements do not allow `approval_policy` `Never`, which this thread's access mode uses. Switch the thread to an access mode the policy allows.",
  );

  assert.equal(
    makeProviderFailure({
      cause: Cause.fail(
        codexRejection(
          "invalid thread settings override: invalid value for `approval_policy`: `Granular(GranularApprovalConfig { sandbox_approval: false, rules: false, skill_approval: false, request_permissions: false, mcp_elicitations: true })` is not in the allowed set [Never, OnRequest, UnlessTrusted]",
        ),
      ),
    }).message,
    "Codex's managed requirements do not allow `approval_policy` `Granular`, which this thread's access mode uses. Switch the thread to an access mode the policy allows.",
  );

  const sandboxFailure = makeProviderFailure({
    cause: Cause.fail(
      codexRejection(
        'invalid thread settings override: invalid value for `sandbox_mode`: `WorkspaceWrite { writable_roots: ["/private/secret"] }` is not in the allowed set [ReadOnly]',
      ),
    ),
  });
  assert.equal(
    sandboxFailure.message,
    "Codex's managed requirements do not allow `sandbox_mode` `WorkspaceWrite`, which this thread's access mode uses. Switch the thread to an access mode the policy allows.",
  );
  assert.notInclude(sandboxFailure.message, "/private/secret");

  assert.isUndefined(
    knownProviderFailureMessage(codexRejection("unrelated internal codex error with secret=xyz")),
  );
});

it("does not expose defect text nested inside a known error category", () => {
  const failure = makeProviderFailure({
    cause: {
      _tag: "ProviderAdapterEventStreamError",
      cause: new Error(
        `Session rejected: Bearer nested-secret https://user:pass@example.test/path?token=secret ${"x".repeat(5000)}`,
      ),
    },
  });
  assert.include(failure.message, "provider event stream closed unexpectedly");
  assert.notInclude(failure.message, "Session rejected:");
  assert.notInclude(failure.message, "nested-secret");
  assert.notInclude(failure.message, "user:pass");
  assert.notInclude(failure.message, "token=secret");
  assert.isBelow(failure.message.length, MAX_PROVIDER_FAILURE_MESSAGE_LENGTH);
});

it("keeps only trusted Google account verification URLs on provider failures", () => {
  const validUrls = [
    "https://accounts.google.com/v3/signin/continue?plt=fixture&flowName=GlifWebSignIn",
    "https://accounts.google.com/signin/continue?sarp=1&scc=1&plt=fixture",
  ];
  for (const url of validUrls) {
    assert.equal(makeProviderFailure({ verificationUrl: url }).verificationUrl, url);
  }
  for (const invalid of [
    undefined,
    "",
    "http://accounts.google.com/v3/signin/continue?plt=fixture",
    "https://accounts.google.com/v3/signin/continue?",
    "https://accounts.google.com/logout?continue=https://example.invalid",
    "https://accounts.google.com.example.invalid/v3/signin/continue?plt=fixture",
    "https://accounts.google.com/v3/signin/continue?plt=fixture#frag",
    "https://accounts.google.com/v3/signin/continue?plt=fixture\u0007",
  ]) {
    assert.isUndefined(makeProviderFailure({ verificationUrl: invalid }).verificationUrl);
  }
});

it.effect("keys terminal failure items by provider turn across retries and fallback paths", () =>
  Effect.gen(function* () {
    const idAllocator = yield* IdAllocator.IdAllocatorV2;
    const driver = ProviderDriverKind.make("codex");
    const runId = RunId.make("run:provider-failure-id");
    const base = {
      idAllocator,
      driver,
      threadId: ThreadId.make("thread:provider-failure-id"),
      runId,
      nodeId: NodeId.make("node:provider-failure-id"),
      providerThreadId: ProviderThreadId.make("provider-thread:provider-failure-id"),
      itemOrdinal: 101,
      failure: makeProviderFailure({ message: "Provider failed" }),
      occurredAt: DateTime.makeUnsafe("2026-06-22T12:00:00.000Z"),
    } as const;
    const firstTurnId = ProviderTurnId.make("provider-turn:provider-failure-id:first");
    const secondTurnId = ProviderTurnId.make("provider-turn:provider-failure-id:second");

    const firstAttempt = makeProviderFailureTurnItem({
      ...base,
      providerTurnId: firstTurnId,
    });
    const retriedAttempt = makeProviderFailureTurnItem({
      ...base,
      providerTurnId: secondTurnId,
    });
    const ingestorFallback = makeProviderFailureTurnItem({
      ...base,
      runId: null,
      nodeId: null,
      providerTurnId: firstTurnId,
    });

    assert.notEqual(firstAttempt.id, retriedAttempt.id);
    assert.equal(firstAttempt.id, ingestorFallback.id);
    assert.equal(firstAttempt.ordinal, 101);
  }).pipe(Effect.provide(IdAllocator.layer)),
);

it("keeps the provider's own error text as a redacted detail beside a curated message", () => {
  const failure = makeProviderFailure({
    cause: {
      _tag: "ProviderAdapterTurnStartError",
      cause: {
        _tag: "AcpProcessExitedError",
        code: 1,
        stderr: "fatal: model gateway refused api_key=key-secret\nBearer bearer-secret",
      },
    },
    class: "provider_error",
  });

  assert.include(failure.message, "provider process exited with code 1");
  assert.include(failure.detail ?? "", "model gateway refused");
  assert.notInclude(failure.detail ?? "", "key-secret");
  assert.notInclude(failure.detail ?? "", "bearer-secret");
  assert.equal(failure.kind, "other");
});

it("keeps cause text out of the detail when the caller chose the message", () => {
  const failure = makeProviderFailure({
    cause: { _tag: "GitCommandError", detail: "fatal: private git diagnostic" },
    message: "The thread's worktree is missing.",
    class: "provider_error",
  });

  assert.isUndefined(failure.detail);
});

it("bounds the provider error detail", () => {
  const failure = makeProviderFailure({
    message: "Provider failed.",
    detail: "x".repeat(10_000),
    class: "provider_error",
  });
  assert.isAtMost(failure.detail?.length ?? 0, 2_000);
});

it("omits the detail when it repeats the message", () => {
  const failure = makeProviderFailure({ message: "Model not found.", detail: "Model not found." });
  assert.isUndefined(failure.detail);
});

it("sorts failures into usage limit, sign-in, missing CLI and other", () => {
  assert.equal(
    makeProviderFailure({ class: "usage_limit", message: "Limit reached." }).kind,
    "usage_limit",
  );
  assert.equal(
    makeProviderFailure({ class: "provider_error", message: "You have hit your usage limit." })
      .kind,
    "usage_limit",
  );
  assert.equal(
    makeProviderFailure({
      class: "provider_error",
      cause: { _tag: "AcpRequestError", code: -32000, errorMessage: "Authentication required" },
    }).kind,
    "auth",
  );
  assert.equal(
    makeProviderFailure({
      class: "provider_error",
      code: "-32000",
      message: "Missing Authentication header",
    }).kind,
    "auth",
  );
  assert.equal(
    makeProviderFailure({ class: "provider_error", message: "Invalid API key · Please run /login" })
      .kind,
    "auth",
  );
  assert.equal(
    makeProviderFailure({
      class: "transport_error",
      cause: {
        _tag: "AcpSpawnError",
        command: "opencode",
        cause: { code: "ENOENT", syscall: "spawn opencode", message: "spawn opencode ENOENT" },
      },
    }).kind,
    "missing_cli",
  );
  assert.equal(
    makeProviderFailure({ class: "provider_error", message: "The model returned no answer." }).kind,
    "other",
  );
});

it("sorts real provider failure texts and refuses bare status numbers", () => {
  const byMessage: ReadonlyArray<readonly [string, string, string]> = [
    ["claudeAgent", "Claude AI usage limit reached|1767225600", "usage_limit"],
    [
      "claudeAgent",
      'API Error: 429 {"type":"error","error":{"type":"rate_limit_error","message":"Number of request tokens has exceeded your per-minute limit"}}',
      "usage_limit",
    ],
    [
      "claudeAgent",
      'API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"OAuth token has expired."}}',
      "auth",
    ],
    ["claudeAgent", "Invalid API key · Please run /login", "auth"],
    [
      "codex",
      "You've hit your usage limit. Upgrade to Pro or try again in 2 days 3 hours.",
      "usage_limit",
    ],
    ["codex", "exceeded retry limit, last status: 429 Too Many Requests", "usage_limit"],
    ["codex", "unexpected status 401 Unauthorized: Missing bearer authentication", "auth"],
    ["antigravity", "[429 Too Many Requests] You exceeded your current quota", "usage_limit"],
    ["antigravity", "RESOURCE_EXHAUSTED: Quota exceeded for quota metric", "usage_limit"],
    ["opencode", "AI_APICallError: Rate limit reached for requests", "usage_limit"],
    ["opencode", "Request failed with status code 401", "auth"],
    ["ollama", 'model "llama9" not found, try pulling it first', "other"],
    ["ollama", "Request failed with status code 429", "usage_limit"],
    ["ollama", "listen tcp 127.0.0.1:4290: bind: address already in use", "other"],
  ];
  for (const [provider, message, kind] of byMessage) {
    assert.equal(
      makeProviderFailure({ class: "provider_error", message }).kind,
      kind,
      `${provider}: ${message}`,
    );
  }

  const crash = (stderr: string) =>
    makeProviderFailure({
      class: "transport_error",
      cause: { _tag: "AcpProcessExitedError", code: 1, stderr },
    }).kind;
  assert.equal(
    crash("TypeError: x is undefined\n    at Object.<anonymous> (/opt/agent/dist/cli.js:429:17)"),
    "other",
  );
  assert.equal(crash("Error\n    at run (/opt/agent/dist/cli.js:401:9)"), "other");

  const acpError = (errorMessage: string) => ({
    _tag: "AcpRequestError",
    code: -32000,
    errorMessage,
  });
  const unknownModel = makeProviderFailure({
    class: "provider_error",
    cause: acpError("Unknown model: claude-sonnet-9"),
  });
  assert.equal(unknownModel.kind, "other");
  assert.notInclude(unknownModel.message, "sign in");
  assert.equal(
    makeProviderFailure({
      class: "provider_error",
      cause: acpError("Quota exceeded for this month"),
    }).kind,
    "usage_limit",
  );
  assert.equal(
    makeProviderFailure({ class: "provider_error", cause: acpError("Session s-41 not found") })
      .kind,
    "other",
  );
  assert.equal(makeProviderFailure({ class: "provider_error", cause: acpError("") }).kind, "auth");
  assert.equal(
    makeProviderFailure({ class: "provider_error", code: "-32000", message: "Session not found" })
      .kind,
    "other",
  );
});
