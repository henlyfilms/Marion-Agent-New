import type { ClientAgentSummary, HostAnalytics, OwnerProfile } from "@marion/contracts/ipc";
import { type ProfileStats, profileStats } from "@marion/team-client/profile-stats";
import { Button, Pencil, Upload, UserAvatar } from "@marion/ui";
import { createMemo, createSignal, Show } from "solid-js";
import { useText } from "../../text";
import { ProfileActivity, type ProfileActivityPhase } from "./ProfileActivity";
import { ProfileEditDialog } from "./ProfileEditDialog";
import { ProfileShareDialog } from "./ProfileShareDialog";
import type { SettingsProfileStore } from "./stores/profile-store";

export interface ProfileActivityState {
  phase: ProfileActivityPhase;
  report: HostAnalytics | null;
  agents: readonly ClientAgentSummary[];
  errorReference: string | null;
  modelName?: ((provider: string, model: string) => string) | undefined;
  onRetry: () => void;
  onCreateShareImage?: ((stats: ProfileStats) => Promise<Blob>) | undefined;
}

interface SettingsProfileTabProps {
  store: SettingsProfileStore;
  account: OwnerProfile;
  activity?: ProfileActivityState | undefined;
}

export function SettingsProfileTab(props: SettingsProfileTabProps) {
  const { t } = useText();
  const [editing, setEditing] = createSignal(false);
  const [sharing, setSharing] = createSignal(false);
  const accountName = () => props.account.name?.trim() || t("settings.profile.header.label");
  const stats = createMemo(() => {
    const activity = props.activity;
    return activity?.report ? profileStats(activity.report, activity.agents) : null;
  });
  const shareImage = () => {
    const current = stats();
    const create = props.activity?.onCreateShareImage;
    return current && current.tokens > 0 && create ? () => create(current) : undefined;
  };
  function editProfile() {
    props.store.resetName();
    props.store.clearAvatarError();
    setEditing(true);
  }
  return (
    <>
      <section class="profile-hero" aria-label={t("settings.profile.header.label")}>
        <UserAvatar user={props.account} class="profile-hero-avatar" decorative />
        <div class="profile-hero-text">
          <h3>{accountName()}</h3>
        </div>
        <div class="profile-hero-actions">
          <Show when={shareImage()}>
            <Button variant="outline" size="sm" onClick={() => setSharing(true)}>
              <Upload size={14} class="profile-icon-share" aria-hidden="true" />
              {t("settings.profile.share.action")}
            </Button>
          </Show>
          <Button variant="outline" size="sm" onClick={editProfile}>
            <Pencil size={14} class="profile-icon-edit" aria-hidden="true" />
            {t("settings.profile.edit.action")}
          </Button>
        </div>
      </section>
      <ProfileEditDialog open={editing()} onOpenChange={setEditing} store={props.store} account={props.account} />
      <Show when={shareImage()}>
        {(createImage) => <ProfileShareDialog open={sharing()} onOpenChange={setSharing} createImage={createImage()} />}
      </Show>
      <Show when={props.activity && props.activity.phase !== "unsupported" ? props.activity : null}>
        {(activity) => (
          <ProfileActivity
            phase={activity().phase}
            stats={stats()}
            errorReference={activity().errorReference}
            modelName={activity().modelName}
            onRetry={activity().onRetry}
          />
        )}
      </Show>
    </>
  );
}
