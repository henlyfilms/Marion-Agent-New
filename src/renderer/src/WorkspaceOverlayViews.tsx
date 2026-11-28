import type { AddedAgent, McpSignInState, ServerSummary } from "@openbot/contracts/ipc";
import type { MarketplaceListingLink } from "@openbot/contracts/marketplace-links";
import type { ComponentProps } from "@solidjs/web";
import { createEffect, createMemo, createSignal, Loading, omit, Show } from "solid-js";
import type { AgentTemplateInstallCalls } from "./features/agent-templates/agent-templates-port";
import { ChannelCreateDialog } from "./features/channels/ChannelCreateDialog";
import { useChannels } from "./features/channels/channels-context";
import type { ConnectorRegistry } from "./features/connectors/connector-registry";
import { useConversationController } from "./features/conversation/conversation-controller-context";
import type { ServerStorageOptions } from "./features/files/ServerStoragePanel";
import { serverHasStorage } from "./features/files/storage-usage";
import type { ServerSettingsModalProps } from "./features/servers/ServerSettingsModal";
import { serverCanAdminister } from "./features/servers/server-capabilities";
import type { MarketplaceCalls } from "./features/settings/marketplace-calls";
import { desktopMarketplaceCalls } from "./features/settings/marketplace-calls";
import type { MarketplaceAgentRow } from "./features/settings/marketplace-controller";
import {
  loadMarketplacePlugins,
  marketplacePlugins,
  marketplacePluginsForServer,
} from "./features/settings/marketplace-plugin-source";
import { AgentTemplateInstall, GlobalSearch, MarketplaceModal, ServerSettingsModal } from "./lazy-views";

export function MarketplaceOverlay(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  server: ServerSummary | undefined;
  agents: readonly MarketplaceAgentRow[];
  activeAgentId: string;
  composerAvailable: boolean;
  onOpenAgent: (agentId: string) => void;
  onAgentInstalled: (agent: AddedAgent, serverId?: string) => void | Promise<void>;
  pluginSlug?: string | null | undefined;
  pluginConnect?: boolean | undefined;
  onPluginSlugConsumed: () => void;
  marketplaceListing?: MarketplaceListingLink | null | undefined;
  onMarketplaceListingConsumed?: (() => void) | undefined;
  connectors?: ConnectorRegistry | undefined;
  calls?: MarketplaceCalls | undefined;
  macOS?: boolean | undefined;
  mcpToolRuntimeNote?: string | null | undefined;
  mcpSignInRequest?: string | null | undefined;
  onMcpSignInRequestHandled?: (() => void) | undefined;
  onMcpSignIns?: ((serverId: string, states: Readonly<Record<string, McpSignInState>>) => void) | undefined;
}) {
  const controller = useConversationController();
  const manage = createMemo(() => serverCanAdminister(props.server));
  const pluginServerId = createMemo(() => (serverCanAdminister(props.server) ? props.server.id : undefined));
  const composerFree = createMemo(
    () =>
      manage() &&
      props.composerAvailable &&
      !controller.submitting() &&
      controller.voicePhase() === "idle" &&
      !controller.editingDeliveryId(),
  );
  const [pluginCatalogSettled, setPluginCatalogSettled] = createSignal(false);
  createEffect(
    () => props.open,
    (open) => {
      if (!open) return;
      setPluginCatalogSettled(false);
      void loadMarketplacePlugins((props.calls ?? desktopMarketplaceCalls()).pluginCatalog).then(() =>
        setPluginCatalogSettled(true),
      );
    },
  );
  const plugins = createMemo(() => marketplacePluginsForServer());
  const initialPluginSlug = createMemo(() => {
    const slug = props.pluginSlug ?? undefined;
    if (!slug || pluginCatalogSettled()) return slug;
    return marketplacePlugins().some((plugin) => plugin.slug === slug) ? slug : undefined;
  });
  const appendExample = (agentId: string, append: (target: { serverId: string; agentId: string }) => void) => {
    const server = props.server;
    if (!serverCanAdminister(server) || !props.agents.some((agent) => agent.id === agentId)) return;
    props.onOpenAgent(agentId);
    append({ serverId: server.id, agentId });
    props.onOpenChange(false);
  };

  return (
    <Show when={props.open}>
      <Loading>
        <MarketplaceModal
          open={true}
          calls={props.calls}
          macOS={props.macOS}
          macAppsUnavailable={props.macOS === false}
          connectors={props.connectors}
          agents={manage() ? props.agents : []}
          activeAgentId={manage() ? props.activeAgentId : ""}
          githubSkills={manage() && serverCanAdminister(props.server)}
          onOpenChange={(open) => {
            if (!open) {
              props.onPluginSlugConsumed();
              props.onMarketplaceListingConsumed?.();
            }
            props.onOpenChange(open);
          }}
          onTrySkill={
            composerFree()
              ? (agentId, skill) => appendExample(agentId, (target) => controller.appendSkillExample(target, skill))
              : undefined
          }
          onCreateSkill={
            composerFree()
              ? (agentId) => appendExample(agentId, (target) => controller.startSkillCreation(target))
              : undefined
          }
          onAgentInstalled={props.onAgentInstalled}
          plugins={plugins()}
          initialPluginSlug={initialPluginSlug()}
          initialPluginConnect={props.pluginConnect}
          onInitialPluginSlugConsumed={props.onPluginSlugConsumed}
          initialListing={props.marketplaceListing ?? undefined}
          onInitialListingConsumed={props.onMarketplaceListingConsumed}
          pluginServerId={pluginServerId()}
          pluginSignInApp={true}
          mcpToolRuntimeNote={props.mcpToolRuntimeNote}
          mcpSignInRequest={props.mcpSignInRequest}
          onMcpSignInRequestHandled={props.onMcpSignInRequestHandled}
          onMcpSignIns={props.onMcpSignIns}
          pluginAccounts={true}
          pluginAccess={serverCanAdminister(props.server)}
          onRunPluginPrompt={
            composerFree()
              ? (agentId, prompt) =>
                  appendExample(agentId, (target) => controller.appendPluginPrompt(target, prompt.text))
              : undefined
          }
        />
      </Loading>
    </Show>
  );
}

export function SharedAgentInstallOverlay(props: {
  templateId: string | null | undefined;
  server: ServerSummary | undefined;
  calls?: AgentTemplateInstallCalls | undefined;
  onOpenLink: (url: string) => void;
  onClose: () => void;
  onInstalled: (agent: AddedAgent, serverId?: string) => Promise<void>;
}) {
  return (
    <Show when={props.templateId}>
      {(templateId) => (
        <Loading>
          <AgentTemplateInstall
            templateId={templateId()}
            server={undefined}
            calls={props.calls}
            onOpenLink={props.onOpenLink}
            onClose={props.onClose}
            onInstalled={props.onInstalled}
          />
        </Loading>
      )}
    </Show>
  );
}

export function ServerSettingsOverlay(
  props: Omit<ServerSettingsModalProps, "storage"> & {
    storage: Omit<ServerStorageOptions, "canManage">;
  },
) {
  const modal = omit(props, "storage");
  return (
    <Loading>
      <ServerSettingsModal
        {...modal}
        storage={
          serverHasStorage(props.server)
            ? {
                ...props.storage,
                canManage: true,
                backgroundProcesses: true,
              }
            : undefined
        }
      />
    </Loading>
  );
}

export function GlobalSearchOverlay(props: ComponentProps<typeof GlobalSearch>) {
  const search = omit(props, "open");
  return (
    <Show when={props.open}>
      <Loading>
        <GlobalSearch open={true} {...search} />
      </Loading>
    </Show>
  );
}

export function ChannelCreateOverlay() {
  const channels = useChannels();
  return (
    <Show when={channels.state.editing === "create"}>
      <ChannelCreateDialog />
    </Show>
  );
}
