import type { OwnerProfile } from "@openbot/contracts/ipc";
import type { JSX } from "@solidjs/web";
import { createEffect, createMemo, createSignal, Show } from "solid-js";

export interface UserAvatarProps {
  user: Pick<OwnerProfile, "name" | "avatarUrl">;
  class?: JSX.HTMLAttributes<HTMLSpanElement>["class"];
  decorative?: boolean;
}

export function userInitials(user: Pick<OwnerProfile, "name">): string {
  const accountName = user.name?.trim() || "You";
  const parts = accountName.split(/[._\-\s]+/).filter(Boolean);
  return (parts.length > 1 ? `${parts[0]?.[0]}${parts[1]?.[0]}` : accountName.slice(0, 2)).toUpperCase();
}

export function UserAvatar(props: UserAvatarProps): JSX.Element {
  const [imageFailed, setImageFailed] = createSignal(false);
  const initials = createMemo(() => userInitials(props.user));

  createEffect(
    () => props.user.avatarUrl,
    () => {
      setImageFailed(false);
    },
  );

  return (
    <span class={props.class} aria-hidden={props.decorative ? "true" : undefined}>
      <Show when={props.user.avatarUrl && !imageFailed() ? props.user.avatarUrl : null} fallback={initials()}>
        {(avatarUrl) => <img src={avatarUrl()} alt="" onError={() => setImageFailed(true)} />}
      </Show>
    </span>
  );
}
