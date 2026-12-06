import type { AppAppearance } from "@marion/contracts/app-appearance";
import { Button, LabelTooltip, LabelTooltipTrigger, Moon, Sun } from "@marion/ui";
import { useText } from "@marion/ui/text";
import { createSignal, onCleanup } from "solid-js";
import { changeThemeWithCrossfade } from "../../appearance-choice";
import { useSettings } from "../settings/settings-context";

type LightAppearance = Extract<AppAppearance, "light" | "soft">;

const LAST_LIGHT_APPEARANCE_KEY = "marion.lastLightAppearance";

function readScheme(): "light" | "dark" {
  return document.documentElement.dataset.marionColorScheme === "light" ? "light" : "dark";
}

function readLightTone(): LightAppearance {
  return document.documentElement.dataset.marionTone === "soft" ? "soft" : "light";
}

function lastLightAppearance(): LightAppearance {
  try {
    return window.localStorage.getItem(LAST_LIGHT_APPEARANCE_KEY) === "soft" ? "soft" : "light";
  } catch {
    return "light";
  }
}

function rememberLightAppearance(appearance: LightAppearance): void {
  try {
    window.localStorage.setItem(LAST_LIGHT_APPEARANCE_KEY, appearance);
  } catch {}
}

export function ThemeToggleButton(props: {
  class: string;
  tooltipPlacement: "top" | "right";
  size?: "icon-sm";
  onOpenSettings?: () => void;
}) {
  const { t } = useText();
  const { openAppSettingRow } = useSettings();
  const [scheme, setScheme] = createSignal(readScheme());
  let requested: "light" | "dark" | null = null;
  const observer = new MutationObserver(() => {
    const next = readScheme();
    if (next === requested) requested = null;
    setScheme(next);
  });
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-marion-color-scheme"] });
  onCleanup(() => observer.disconnect());

  const label = () => (scheme() === "dark" ? t("app.theme.switchToLight") : t("app.theme.switchToDark"));

  const toggle = () => {
    const current = requested ?? scheme();
    if (current === "light") {
      if (requested === null) rememberLightAppearance(readLightTone());
      requested = "dark";
      void changeThemeWithCrossfade("dark");
      return;
    }
    requested = "light";
    void changeThemeWithCrossfade(lastLightAppearance());
  };

  const openThemeSettings = (event: MouseEvent) => {
    event.preventDefault();
    const target = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
    openAppSettingRow("appearance", "settings.appearance.theme.title", target);
    props.onOpenSettings?.();
  };

  return (
    <LabelTooltip content={label()} placement={props.tooltipPlacement}>
      <LabelTooltipTrigger
        as={Button}
        type="button"
        variant="ghost"
        size={props.size}
        class={`${props.class} theme-toggle-btn`}
        aria-label={label()}
        data-scheme={scheme()}
        onClick={toggle}
        onContextMenu={openThemeSettings}
      >
        <span class="theme-toggle-glyph" aria-hidden="true">
          <Sun class="theme-toggle-sun" />
          <Moon class="theme-toggle-moon" />
        </span>
      </LabelTooltipTrigger>
    </LabelTooltip>
  );
}
