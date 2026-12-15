import type {
  LocalSigningFailure,
  LocalSigningStatus,
  LocalSigningStep,
  MacHealthTarget,
  MacPermissionHealth,
} from "@marion/contracts/ipc";
import { Heading, ItemGroup } from "@marion/ui";
import {
  LocalSigningRow,
  MacPermissionsHealthRows,
  macHealthTargetKey,
} from "@marion/ui/features/settings/MacPermissionsHealth";
import { createSignal } from "solid-js";
import type { Meta, StoryObj } from "storybook-solidjs-vite";
import { sampleMacPermissionHealth } from "../src/preview/mock-mac-permissions";

const meta = {
  title: "Settings/Permissions health",
  parameters: { layout: "fullscreen", a11y: { test: "error" } },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

const CHECKED_AT = "2026-12-15T10:42:00.000Z";

function failedHealth(): MacPermissionHealth {
  const sample = sampleMacPermissionHealth(new Set(), CHECKED_AT);
  return {
    checkedAt: CHECKED_AT,
    checks: sample.checks.map((check) =>
      check.capability === "automation" ? { ...check, state: "failed", reason: "probe-error" } : check,
    ),
  };
}

function HealthStory(props: {
  health: MacPermissionHealth | null;
  checking?: boolean;
  failed?: boolean;
  signing: LocalSigningStatus | null;
  step?: LocalSigningStep | null;
  failure?: LocalSigningFailure | null;
}) {
  const [asking, setAsking] = createSignal<string | null>(null);
  return (
    <main class="foundation-story settings-modal">
      <Heading as="h1" size="lg">
        Permissions
      </Heading>
      <div class="settings-story-panel">
        <ItemGroup class="settings-modal-card">
          <MacPermissionsHealthRows
            health={props.health}
            checking={props.checking ?? false}
            failed={props.failed ?? false}
            asking={asking()}
            onCheck={() => undefined}
            onAsk={(target: MacHealthTarget) => setAsking(macHealthTargetKey(target))}
            onOpenSettings={() => undefined}
          />
          <LocalSigningRow
            status={props.signing}
            step={props.step ?? null}
            busy={props.step !== undefined && props.step !== null}
            failure={props.failure ?? null}
            done={false}
            loadFailed={false}
            onSetUp={() => undefined}
          />
        </ItemGroup>
      </div>
    </main>
  );
}

export const Healthy: Story = {
  render: () => (
    <HealthStory
      health={sampleMacPermissionHealth(new Set(["terminal"]), CHECKED_AT)}
      signing={{ signer: "ready", appSignature: "local-signer", canSetUp: true }}
    />
  ),
};

export const NeedsAttention: Story = {
  render: () => (
    <HealthStory
      health={sampleMacPermissionHealth(new Set(), CHECKED_AT)}
      signing={{ signer: "missing", appSignature: "ad-hoc", canSetUp: true }}
    />
  ),
};

export const Checking: Story = {
  render: () => <HealthStory health={null} checking signing={null} />,
};

export const ProbeFailed: Story = {
  render: () => (
    <HealthStory
      health={failedHealth()}
      failed
      signing={{ signer: "untrusted", appSignature: "other", canSetUp: true }}
      failure="trust-declined"
    />
  ),
};

export const SigningInProgress: Story = {
  render: () => (
    <HealthStory
      health={sampleMacPermissionHealth(new Set(), CHECKED_AT)}
      signing={{ signer: "missing", appSignature: "ad-hoc", canSetUp: true }}
      step="trusting"
    />
  ),
};
