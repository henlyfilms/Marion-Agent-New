import {
  SidebarDesktopThreadPlacement,
  SidebarProjectSortOrder,
} from "@marion-code/contracts/settings";
import { msg, T, useGT, useMessages } from "gt-react";
import { ArrowDownUpIcon } from "lucide-react";

import { updateClientSettings, useClientSettings } from "~/hooks/useSettings";

import {
  Menu,
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { SidebarHeaderIconButton } from "./SidebarThreadHeader";

const PLACEMENT_LABELS: Record<SidebarDesktopThreadPlacement, string> = {
  mixed: msg("In the thread list"),
  group: msg("In their own group"),
};

const PROJECT_SORT_LABELS: Record<SidebarProjectSortOrder, string> = {
  updated_at: msg("Last user message"),
  created_at: msg("Created at"),
  manual: msg("Manual"),
};

export function SidebarSortMenu() {
  const gt = useGT();
  const m = useMessages();
  const desktop = useClientSettings((settings) => settings.sidebarDesktopThreadsShown);
  const terminal = useClientSettings((settings) => settings.sidebarTerminalThreadsShown);
  const placement = useClientSettings((settings) => settings.sidebarDesktopThreadPlacement);
  const projectSort = useClientSettings((settings) => settings.sidebarProjectSortOrder);
  const byProject = useClientSettings((settings) => settings.boringSidebarEnabled);
  return (
    <Menu>
      <MenuTrigger render={<SidebarHeaderIconButton label={gt`Sort and show threads`} />}>
        <ArrowDownUpIcon />
      </MenuTrigger>
      <MenuPopup align="end" className="w-64">
        {byProject ? (
          <>
            <MenuRadioGroup
              value={projectSort}
              onValueChange={(value) => {
                const next = SidebarProjectSortOrder.literals.find((order) => order === value);
                if (next) void updateClientSettings({ sidebarProjectSortOrder: next });
              }}
            >
              <MenuGroupLabel>
                <T>Sort projects by</T>
              </MenuGroupLabel>
              {SidebarProjectSortOrder.literals.map((order) => (
                <MenuRadioItem key={order} value={order} closeOnClick={false}>
                  {m(PROJECT_SORT_LABELS[order])}
                </MenuRadioItem>
              ))}
            </MenuRadioGroup>
            <MenuSeparator />
          </>
        ) : null}
        <MenuGroup>
          <MenuGroupLabel>
            <T>Show</T>
          </MenuGroupLabel>
          <MenuCheckboxItem
            variant="switch"
            checked={desktop}
            closeOnClick={false}
            onCheckedChange={(checked) =>
              void updateClientSettings({ sidebarDesktopThreadsShown: checked })
            }
          >
            <T>Desktop app threads</T>
          </MenuCheckboxItem>
          <MenuCheckboxItem
            variant="switch"
            checked={terminal}
            closeOnClick={false}
            onCheckedChange={(checked) =>
              void updateClientSettings({ sidebarTerminalThreadsShown: checked })
            }
          >
            <T>Terminal threads</T>
          </MenuCheckboxItem>
        </MenuGroup>
        <MenuSeparator />
        <MenuRadioGroup
          value={placement}
          onValueChange={(value) => {
            const next = SidebarDesktopThreadPlacement.literals.find((place) => place === value);
            if (next) void updateClientSettings({ sidebarDesktopThreadPlacement: next });
          }}
        >
          <MenuGroupLabel>
            <T>Place of these threads</T>
          </MenuGroupLabel>
          {SidebarDesktopThreadPlacement.literals.map((place) => (
            <MenuRadioItem
              key={place}
              value={place}
              disabled={!desktop && !terminal}
              closeOnClick={false}
            >
              {m(PLACEMENT_LABELS[place])}
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
        <p className="px-2 pt-1.5 pb-1 text-xs text-muted-foreground">
          <T>Cloud chats (claude.ai, chatgpt.com, the Gemini app) are not here.</T>
        </p>
      </MenuPopup>
    </Menu>
  );
}
