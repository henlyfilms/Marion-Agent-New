import type { MacAccessItem } from "@marion/contracts/ipc";
import type { AppTextKey } from "@marion/i18n";
import { Image, LogIn, Mic, Monitor, MousePointerClick, PermissionPromptDialog, Workflow } from "@marion/ui";
import { useText } from "@marion/ui/text";
import type { JSX } from "@solidjs/web";
import { createMemo } from "solid-js";
import { type PermissionContext, type PermissionGate, type PermissionPrompt, permissionGate } from "./permission-gate";

const AUTOMATION_APP: Partial<Record<MacAccessItem, AppTextKey>> = {
  calendar: "marketplace.app.automation.app.calendar",
  contacts: "marketplace.app.automation.app.contacts",
  mail: "marketplace.app.automation.app.mail",
  notes: "marketplace.app.automation.app.notes",
  reminders: "marketplace.app.automation.app.reminders",
  messages: "marketplace.app.automation.app.messages",
  safari: "marketplace.app.automation.app.safari",
};

interface PromptCopy {
  title: string;
  what: string;
  why: string;
  icon: JSX.Element;
  allow: string;
  skip: string;
}

export function PermissionPromptHost(props: { gate?: PermissionGate }) {
  const { t } = useText();
  const gate = () => props.gate ?? permissionGate;

  function appName(item: MacAccessItem): string {
    const key = AUTOMATION_APP[item];
    return key ? t(key) : item;
  }

  function why(context: PermissionContext, item: MacAccessItem): string {
    if (context.kind === "voice") return t("settings.permissionPrompt.why.voice");
    if (context.kind === "app")
      return t("settings.permissionPrompt.why.app", { plugin: context.plugin, app: appName(item) });
    if (context.kind === "screenshots") return t("settings.permissionPrompt.why.screenshots");
    return t("settings.permissionPrompt.why.settings");
  }

  function macAccessCopy(item: MacAccessItem, context: PermissionContext): PromptCopy {
    const shared = {
      why: why(context, item),
      allow: t("settings.permissionPrompt.allow"),
      skip: t("settings.permissionPrompt.skip"),
    };
    if (item === "microphone")
      return {
        ...shared,
        title: t("settings.permissionPrompt.title.microphone"),
        what: t("settings.permissionPrompt.what.microphone"),
        icon: <Mic />,
      };
    if (item === "accessibility")
      return {
        ...shared,
        title: t("settings.permissionPrompt.title.accessibility"),
        what: t("settings.permissionPrompt.what.accessibility"),
        icon: <MousePointerClick />,
      };
    if (item === "screen-recording")
      return {
        ...shared,
        title: t("settings.permissionPrompt.title.screenRecording"),
        what: t("settings.permissionPrompt.what.screenRecording"),
        icon: <Monitor />,
      };
    return {
      ...shared,
      title: t("settings.permissionPrompt.title.automation", { app: appName(item) }),
      what: t("settings.permissionPrompt.what.automation", { app: appName(item) }),
      icon: <Workflow />,
    };
  }

  function copy(prompt: PermissionPrompt): PromptCopy {
    if (prompt.kind === "mac-access") return macAccessCopy(prompt.item, prompt.context);
    if (prompt.kind === "screenshots-folder")
      return {
        title: t("settings.permissionPrompt.title.screenshotsFolder"),
        what: t("settings.permissionPrompt.what.screenshotsFolder"),
        why: t("settings.permissionPrompt.why.screenshots"),
        icon: <Image />,
        allow: t("settings.permissionPrompt.allow"),
        skip: t("settings.permissionPrompt.skip"),
      };
    return {
      title: t("settings.signInPrompt.title", { provider: prompt.provider }),
      what: t("settings.signInPrompt.what", { provider: prompt.provider }),
      why: t("settings.signInPrompt.why", { provider: prompt.provider }),
      icon: <LogIn />,
      allow: t("settings.signInPrompt.allow"),
      skip: t("settings.signInPrompt.skip"),
    };
  }

  const shown = createMemo(() => {
    const prompt = gate().shown();
    return prompt ? copy(prompt) : null;
  });

  return (
    <PermissionPromptDialog
      open={gate().current() !== null}
      title={shown()?.title}
      what={shown()?.what}
      why={shown()?.why}
      icon={shown()?.icon}
      allowLabel={shown()?.allow ?? ""}
      skipLabel={shown()?.skip ?? ""}
      onAllow={() => gate().answer(true)}
      onSkip={() => gate().answer(false)}
    />
  );
}
