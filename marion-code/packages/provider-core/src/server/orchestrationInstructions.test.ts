import { assert, describe, it } from "@effect/vitest";

import {
  MARION_CODE_BROWSER_TOOL_INSTRUCTIONS,
  MARION_CODE_DEVICE_TOOL_INSTRUCTIONS,
  MARION_CODE_ORCHESTRATION_INSTRUCTIONS,
  marionCodeAcpPromptWithInstructions,
  marionCodeOrchestrationPrompt,
  marionCodeOrchestrationSystemPrompt,
} from "./orchestrationInstructions.ts";

describe("Marion Code device instructions", () => {
  it.each([
    ["device", "## Marion Code devices"],
    ["browser", "## Marion Code browser"],
  ] as const)(
    "reach OpenCode and Cursor only when the session holds %s access",
    (tool, heading) => {
      const prompt = (input: {
        readonly granted: boolean;
        readonly orchestrationDelivered: boolean;
        readonly delivered: boolean;
      }) =>
        marionCodeOrchestrationPrompt({
          prompt: "Check the login screen.",
          hasMarionCodeMcp: true,
          hasDeviceTools: tool === "device" && input.granted,
          hasBrowserTools: tool === "browser" && input.granted,
          orchestrationDelivered: input.orchestrationDelivered,
          deviceInstructionsDelivered: tool === "device" && input.delivered,
          browserInstructionsDelivered: tool === "browser" && input.delivered,
        });
      const block =
        tool === "device"
          ? MARION_CODE_DEVICE_TOOL_INSTRUCTIONS
          : MARION_CODE_BROWSER_TOOL_INSTRUCTIONS.trim();
      assert.include(
        marionCodeOrchestrationSystemPrompt(true, tool === "device", tool === "browser"),
        block,
      );
      assert.notInclude(marionCodeOrchestrationSystemPrompt(true, false, false), heading);
      assert.isUndefined(marionCodeOrchestrationSystemPrompt(false, true, true));

      assert.include(
        prompt({ granted: true, orchestrationDelivered: false, delivered: false }),
        block,
      );
      assert.notInclude(
        prompt({ granted: false, orchestrationDelivered: false, delivered: false }),
        heading,
      );

      const late = prompt({ granted: true, orchestrationDelivered: true, delivered: false });
      assert.include(late, block);
      assert.notInclude(late, MARION_CODE_ORCHESTRATION_INSTRUCTIONS.trim());
      assert.equal(
        prompt({ granted: true, orchestrationDelivered: true, delivered: true }),
        "Check the login screen.",
      );
    },
  );

  it("send a provider's own guidance to a conversation that already had the rest", () => {
    const providerRun = (providerInstructionsDelivered: boolean) =>
      marionCodeOrchestrationPrompt({
        prompt: "Check the login screen.",
        hasMarionCodeMcp: true,
        hasDeviceTools: false,
        hasBrowserTools: false,
        orchestrationDelivered: true,
        deviceInstructionsDelivered: false,
        browserInstructionsDelivered: false,
        providerInstructions: "Mark awaited shells.",
        providerInstructionsDelivered,
      });
    assert.include(providerRun(false), "Mark awaited shells.");
    assert.notInclude(providerRun(false), MARION_CODE_ORCHESTRATION_INSTRUCTIONS.trim());
    assert.equal(providerRun(true), "Check the login screen.");
  });

  it("reach ACP agents again when device access changes mid-thread", () => {
    const state = {
      interactionMode: "default",
      hasMarionCodeMcp: true,
      hasDeviceTools: false,
      hasBrowserTools: false,
    } as const;
    const withDevices = marionCodeAcpPromptWithInstructions({
      prompt: "Check the login screen.",
      state: { ...state, hasDeviceTools: true },
      previousState: state,
    });
    for (const hasBrowserTools of [false, true]) {
      const next = { ...state, hasBrowserTools };
      const text = marionCodeAcpPromptWithInstructions({
        prompt: "Hi.",
        state: next,
        previousState: state,
      });
      assert.equal(text.includes("## Marion Code browser"), hasBrowserTools);
      assert.equal(
        marionCodeAcpPromptWithInstructions({ prompt: "Again.", state: next, previousState: next }),
        "Again.",
      );
      assert.notInclude(
        marionCodeAcpPromptWithInstructions({
          prompt: "No browser.",
          state,
          previousState: { ...state, hasBrowserTools: true },
        }),
        "## Marion Code browser",
      );
    }
    assert.include(withDevices, MARION_CODE_DEVICE_TOOL_INSTRUCTIONS);
    assert.equal(
      marionCodeAcpPromptWithInstructions({ prompt: "Again.", state, previousState: state }),
      "Again.",
    );
    assert.notInclude(
      marionCodeAcpPromptWithInstructions({ prompt: "Hi.", state }),
      "## Marion Code devices",
    );
    const withProxy = marionCodeAcpPromptWithInstructions({
      prompt: "Render a chart.",
      state: { ...state, toolExposure: "deferred-proxy" },
    });
    assert.include(withProxy, "including `delegate_task`");
    assert.include(withProxy, "tool_call({ name, arguments })");
    assert.notInclude(marionCodeAcpPromptWithInstructions({ prompt: "Hi.", state }), "tool_call(");
  });
});
