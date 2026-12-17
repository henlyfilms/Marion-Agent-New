import {
  type AccountUsage,
  type AccountUsageLimit,
  type AvatarColor,
  type AvatarImageInput,
  keepModelWindows,
  keepUsageCredits,
  LOCAL_OWNER_ID,
  type OwnerProfile,
  withReadCredits,
} from "@marion/contracts/ipc";
import { createSignal, createStore, flush, onSettled } from "solid-js";
import { createSimpleContext } from "../../simple-context";
import { accountPort } from "./account-port";
import {
  createUsageHoverRefreshGuard,
  DEFAULT_USAGE_HOVER_COOLDOWN_MS,
  hasSuccessfulUsageReading,
} from "./usage-hover-refresh";

const UNREADABLE_PROFILE: OwnerProfile = { id: LOCAL_OWNER_ID, name: null, avatarUrl: null, chatColor: null };

const Auth = createSimpleContext({
  name: "Auth",
  init: () => {
    const [owner, setOwner] = createSignal<OwnerProfile | null>(null);
    const [accountUsageState, setAccountUsageState] = createStore<{
      targetKey: string | null;
      data: AccountUsage | null;
      refreshRevision: number;
      lastRefreshedAt: number | null;
    }>({ targetKey: null, data: null, refreshRevision: 0, lastRefreshedAt: null });
    let accountUsageRequestGeneration = 0;
    let accountUsageTarget: string | null = null;
    let accountUsageEventIds = new Set<string>();

    onSettled(() => {
      const unsubscribe = accountPort().profile.onChanged((profile) => {
        flush(() => setOwner(profile));
      });
      void accountPort()
        .profile.get()
        .then(setOwner)
        .catch(() => setOwner(UNREADABLE_PROFILE));
      return unsubscribe;
    });

    async function updateOwnerAvatar(image: AvatarImageInput | null): Promise<void> {
      setOwner(await accountPort().profile.updateAvatar(image));
    }

    async function updateOwnerName(name: string): Promise<void> {
      setOwner(await accountPort().profile.updateName(name));
    }

    async function setChatColor(color: AvatarColor | null): Promise<void> {
      setOwner(await accountPort().profile.updateChatColor(color));
    }

    const accountUsage = () => accountUsageState.data;
    const accountUsageRefreshRevision = () => accountUsageState.refreshRevision;
    const accountUsageTargetKey = () => accountUsageState.targetKey;
    const accountUsageLastRefreshedAt = () => accountUsageState.lastRefreshedAt;

    const hoverRefresh = createUsageHoverRefreshGuard({
      refresh: (targetKey) => refreshAccountUsage(targetKey),
      cooldownMs: DEFAULT_USAGE_HOVER_COOLDOWN_MS,
      onRefreshed: (timestamp) => {
        setAccountUsageState((state) => {
          state.lastRefreshedAt = timestamp;
        });
      },
    });

    function selectAccountUsageTarget(targetKey: string | null): void {
      if (accountUsageTarget === targetKey) return;
      accountUsageTarget = targetKey;
      accountUsageRequestGeneration += 1;
      hoverRefresh.reset();
      setAccountUsageState((state) => {
        state.targetKey = targetKey;
        state.lastRefreshedAt = null;
      });
    }

    function invalidateAccountUsage(): void {
      accountUsageRequestGeneration += 1;
      hoverRefresh.reset();
      setAccountUsageState((state) => {
        state.data = null;
        state.refreshRevision += 1;
        state.lastRefreshedAt = null;
      });
    }

    function applyAccountUsage(usage: AccountUsage): void {
      if (usage.limits.length === 0) {
        accountUsageRequestGeneration += 1;
        setAccountUsageState((state) => {
          state.data = usage;
        });
        return;
      }
      for (const limit of usage.limits) accountUsageEventIds.add(usageLimitKey(limit));
      setAccountUsageState((state) => {
        const byId = new Map((state.data?.limits ?? []).map((limit) => [usageLimitKey(limit), limit]));
        for (const limit of usage.limits) {
          const key = usageLimitKey(limit);
          byId.set(key, keepModelWindows(byId.get(key), keepUsageCredits(byId.get(key), limit), Date.now()));
        }
        state.data = { limits: [...byId.values()] };
      });
      if (hasSuccessfulUsageReading(usage)) hoverRefresh.markRefreshed();
    }

    async function refreshAccountUsage(targetKey: string, fresh = false): Promise<AccountUsage> {
      selectAccountUsageTarget(targetKey);
      const generation = ++accountUsageRequestGeneration;
      accountUsageEventIds = new Set();
      const usage = await accountPort().agent.getUsage(fresh ? { fresh: true } : undefined);
      if (generation === accountUsageRequestGeneration && accountUsageTarget === targetKey) {
        setAccountUsageState((state) => {
          const shown = new Map((state.data?.limits ?? []).map((limit) => [usageLimitKey(limit), limit]));
          const now = Date.now();
          const byId = new Map(
            usage.limits.map((limit) => {
              const key = usageLimitKey(limit);
              return [key, keepModelWindows(shown.get(key), limit, now)];
            }),
          );
          for (const [key, limit] of shown) {
            if (accountUsageEventIds.has(key)) byId.set(key, withReadCredits(byId.get(key), limit));
          }
          state.data = { limits: [...byId.values()] };
        });
        if (hasSuccessfulUsageReading(usage)) hoverRefresh.markRefreshed();
      }
      return usage;
    }

    function refreshAccountUsageIfStale(cooldownMs = DEFAULT_USAGE_HOVER_COOLDOWN_MS): Promise<boolean> {
      return hoverRefresh.trigger(accountUsageState.targetKey, cooldownMs);
    }

    return {
      owner,
      accountUsage,
      accountUsageRefreshRevision,
      accountUsageTargetKey,
      accountUsageLastRefreshedAt,
      selectAccountUsageTarget,
      invalidateAccountUsage,
      applyAccountUsage,
      refreshAccountUsage,
      refreshAccountUsageIfStale,
      updateOwnerName,
      updateOwnerAvatar,
      setChatColor,
    };
  },
});

export const AuthProvider = Auth.provider;
export const useAuth = Auth.use;

function usageLimitKey(limit: AccountUsageLimit): string {
  return `${limit.id}\n${limit.accountId ?? ""}`;
}
