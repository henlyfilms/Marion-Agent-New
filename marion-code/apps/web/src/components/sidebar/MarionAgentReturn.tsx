import { T, useGT } from "gt-react";
import { ArrowLeftIcon } from "lucide-react";
import { isMarionAgentEmbedded, postToMarionAgentHost } from "~/lib/marionAgentHostBridge";
import { cn } from "~/lib/utils";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem, useSidebar } from "../ui/sidebar";

const returnToMarionAgent = () => postToMarionAgentHost({ type: "marion-code:toggle-host" });

function ReturnMark() {
  return (
    <>
      <ArrowLeftIcon className="marion-agent-return-arrow" />
      <img
        src="/marion-agent-logo.svg"
        alt=""
        aria-hidden="true"
        className="marion-agent-return-logo"
        draggable={false}
      />
    </>
  );
}

export function MarionAgentReturn({ className }: { className?: string }) {
  if (!isMarionAgentEmbedded()) return null;
  return (
    <SidebarMenu className={className}>
      <SidebarMenuItem>
        <SidebarMenuButton
          className="marion-agent-return"
          data-marion-agent-return=""
          onClick={returnToMarionAgent}
        >
          <ReturnMark />
          <span>
            <T>Back to Marion Agent</T>
          </span>
        </SidebarMenuButton>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}

export function MarionAgentReturnCompact({ className }: { className?: string }) {
  const gt = useGT();
  if (!isMarionAgentEmbedded()) return null;
  const label = gt`Back to Marion Agent`;
  return (
    <SharedTooltipTrigger
      render={
        <button
          type="button"
          aria-label={label}
          className={cn("marion-agent-return-compact inline-flex", className)}
          data-slot="button"
          data-marion-agent-return="compact"
          onClick={returnToMarionAgent}
        />
      }
      label={label}
      side="right"
    >
      <ReturnMark />
    </SharedTooltipTrigger>
  );
}

export function CollapsedSidebarReturn({ showSidebar }: { showSidebar: boolean }) {
  const { isMobile, open, openMobile, mobileSheetMounted } = useSidebar();
  const sidebarShown = showSidebar && (isMobile ? openMobile || mobileSheetMounted : open);
  return (
    <div
      className="marion-agent-return-collapsed"
      data-visible={!sidebarShown}
      inert={sidebarShown}
    >
      <MarionAgentReturnCompact />
    </div>
  );
}
