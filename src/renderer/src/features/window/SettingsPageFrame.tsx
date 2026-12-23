import type { OwnerProfile } from "@marion/contracts/ipc";
import { Button, ChevronLeft, ChevronRight, Input, Search, UserAvatar, UserRound, X } from "@marion/ui";
import type { SettingsPagePlacement } from "@marion/ui/features/settings/SettingsDialogShell";
import { useText } from "@marion/ui/text";
import type { JSX } from "@solidjs/web";
import { createSignal, onSettled, Show } from "solid-js";

const OPEN_DIALOG = ".ui-dialog-content[data-expanded]";

function hasDialogAbove(page: HTMLElement): boolean {
  return [...document.querySelectorAll(OPEN_DIALOG)].some((dialog) => !dialog.contains(page));
}

export function SettingsPageFrame(props: {
  heading: JSX.Element;
  children?: JSX.Element;
  sectionsHidden?: boolean;
  footer?: JSX.Element;
  onMounts: (mounts: SettingsPagePlacement | undefined) => void;
  onEscape: () => void;
  onClose: () => void;
}) {
  const { t } = useText();
  let nav!: HTMLDivElement;
  let content!: HTMLDivElement;
  let path!: HTMLDivElement;
  let root!: HTMLDivElement;
  const phone = document.documentElement.dataset.marionPhone !== undefined;
  const [phoneView, setPhoneView] = createSignal<"list" | "detail">("list");
  const [phoneReturned, setPhoneReturned] = createSignal(false);
  const openPhoneDetail = (event: MouseEvent) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!phone || !target?.closest(".settings-page-sections [role=tab], .settings-page-result")) return;
    setPhoneReturned(false);
    setPhoneView("detail");
  };
  const backToPhoneList = () => {
    setPhoneReturned(true);
    setPhoneView("list");
    requestAnimationFrame(() =>
      root.querySelector<HTMLElement>(".settings-page-sections [role=tab][aria-selected=true]")?.focus(),
    );
  };

  onSettled(() => {
    props.onMounts({ nav, content, path });
    if (!content.contains(document.activeElement)) {
      root.querySelector<HTMLElement>(".settings-page-title")?.focus({ preventScroll: true });
    }
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      const target = event.target instanceof Element ? event.target : null;
      if (event.defaultPrevented && !target?.closest(".settings-modal-nav")) return;
      const layer = target?.closest("[role=dialog], [role=alertdialog], [role=menu], [role=listbox]");
      if (layer && !layer.contains(root)) return;
      if (hasDialogAbove(root)) return;
      if (target && !root.contains(target) && target.closest("input, textarea, select, [contenteditable]")) return;
      event.preventDefault();
      props.onEscape();
    };
    document.addEventListener("keydown", closeOnEscape);
    root.addEventListener("click", openPhoneDetail);
    return () => {
      document.removeEventListener("keydown", closeOnEscape);
      root.removeEventListener("click", openPhoneDetail);
      props.onMounts(undefined);
    };
  });

  return (
    <div
      class="settings-page"
      ref={root}
      data-phone-view={phone ? phoneView() : undefined}
      data-phone-returned={phone && phoneReturned() ? "" : undefined}
    >
      <div class="settings-page-nav">
        {props.heading}
        {props.children}
        <div class="settings-page-sections" ref={nav} hidden={props.sectionsHidden} />
        <div class="settings-page-footer">{props.footer}</div>
      </div>
      <Show when={phone && phoneView() === "detail"}>
        <Button variant="ghost" size="sm" type="button" class="settings-page-phone-back" onClick={backToPhoneList}>
          <ChevronLeft aria-hidden="true" />
          {t("common.back")}
        </Button>
      </Show>
      <div class="settings-page-path-row" ref={path} />
      <Button
        variant="ghost"
        size="icon-sm"
        class="settings-page-close"
        aria-label={t("common.close")}
        data-cuelume-tap="close"
        onClick={() => props.onClose()}
      >
        <X aria-hidden="true" />
      </Button>
      <div class="settings-page-content" ref={content} />
    </div>
  );
}

export function SettingsSearchField(props: { value: string; onInput: (value: string) => void; onEnter: () => void }) {
  const { t } = useText();
  return (
    <label class="search-field settings-page-search">
      <Search aria-hidden="true" />
      <Input
        type="search"
        aria-label={t("app.settingsPage.search")}
        placeholder={t("app.settingsPage.searchPlaceholder")}
        spellcheck={false}
        value={props.value}
        onInput={(event) => props.onInput(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || !props.value.trim()) return;
          event.preventDefault();
          props.onEnter();
        }}
      />
    </label>
  );
}

export function PersonalSettingsLink(props: {
  account: Pick<OwnerProfile, "name" | "avatarUrl"> | null;
  onOpen: () => void;
}) {
  const { t } = useText();
  return (
    <Button
      variant="ghost"
      type="button"
      class="settings-modal-nav-item settings-page-switch"
      onClick={() => props.onOpen()}
    >
      <Show when={props.account?.avatarUrl ? props.account : null} fallback={<UserRound aria-hidden="true" />}>
        {(account) => <UserAvatar user={account()} class="settings-page-switch-avatar" decorative />}
      </Show>
      <span class="settings-page-switch-label">{t("app.settingsPage.title")}</span>
      <ChevronRight class="settings-page-switch-chevron" aria-hidden="true" />
    </Button>
  );
}
