import {
  defaultInstanceIdForDriver,
  ProviderDriverKind,
  type ProviderInstanceConfig,
  type ProviderInstanceId,
  type ServerSettings,
} from "@marion-code/contracts";

const DRIVER_DEPENDENCIES: Readonly<Record<string, ReadonlyArray<string>>> = {
  ollama: ["opencode"],
};

export function effectiveHostDisabledDrivers(
  switchedOff: ReadonlySet<string>,
): ReadonlySet<ProviderDriverKind> {
  const disabled = new Set<ProviderDriverKind>();
  for (const driver of switchedOff) disabled.add(ProviderDriverKind.make(driver));
  for (const [driver, dependencies] of Object.entries(DRIVER_DEPENDENCIES)) {
    if (dependencies.some((dependency) => switchedOff.has(dependency))) {
      disabled.add(ProviderDriverKind.make(driver));
    }
  }
  return disabled;
}

const driverOf = (
  settings: Pick<ServerSettings, "providerInstances">,
  instanceId: string,
): ProviderDriverKind =>
  settings.providerInstances[instanceId as ProviderInstanceId]?.driver ??
  ProviderDriverKind.make(instanceId);

export function applyHostDriverSwitches(
  settings: ServerSettings,
  disabled: ReadonlySet<ProviderDriverKind>,
): ServerSettings {
  if (disabled.size === 0) return settings;
  const providerInstances: Record<string, ProviderInstanceConfig> = {
    ...settings.providerInstances,
  };
  for (const driver of disabled) {
    const instanceId = defaultInstanceIdForDriver(driver);
    if (providerInstances[instanceId] === undefined) providerInstances[instanceId] = { driver };
  }
  for (const [instanceId, instance] of Object.entries(providerInstances)) {
    if (disabled.has(instance.driver)) {
      providerInstances[instanceId] = { ...instance, enabled: false };
    }
  }
  const projectSettingsOverrides = Object.fromEntries(
    Object.entries(settings.projectSettingsOverrides).map(([projectId, overrides]) => {
      const instances = overrides.providerInstances;
      if (instances === undefined) return [projectId, overrides];
      return [
        projectId,
        {
          ...overrides,
          providerInstances: Object.fromEntries(
            Object.entries(instances).map(([instanceId, override]) => [
              instanceId,
              disabled.has(driverOf(settings, instanceId)) && override.enabled === true
                ? { ...override, enabled: false }
                : override,
            ]),
          ),
        },
      ];
    }),
  ) as ServerSettings["projectSettingsOverrides"];
  return {
    ...settings,
    providerInstances: providerInstances as ServerSettings["providerInstances"],
    projectSettingsOverrides,
  };
}

export function keepStoredHostDriverSwitches(
  current: ServerSettings,
  next: ServerSettings,
  disabled: ReadonlySet<ProviderDriverKind>,
): ServerSettings {
  if (disabled.size === 0) return next;
  const providerInstances: Record<string, ProviderInstanceConfig> = {};
  for (const [instanceId, instance] of Object.entries(next.providerInstances)) {
    if (!disabled.has(instance.driver)) {
      providerInstances[instanceId] = instance;
      continue;
    }
    const stored = current.providerInstances[instanceId as ProviderInstanceId];
    if (stored === undefined) {
      const { enabled: _hostEnabled, ...rest } = instance;
      if (
        Object.keys(rest).length === 1 &&
        instanceId === defaultInstanceIdForDriver(instance.driver)
      ) {
        continue;
      }
      providerInstances[instanceId] = rest;
      continue;
    }
    const { enabled: _hostEnabled, ...rest } = instance;
    providerInstances[instanceId] =
      stored.enabled === undefined ? rest : { ...rest, enabled: stored.enabled };
  }
  const projectSettingsOverrides = Object.fromEntries(
    Object.entries(next.projectSettingsOverrides).map(([projectId, overrides]) => {
      const instances = overrides.providerInstances;
      if (instances === undefined) return [projectId, overrides];
      const storedInstances =
        current.projectSettingsOverrides[projectId as keyof typeof current.projectSettingsOverrides]
          ?.providerInstances;
      return [
        projectId,
        {
          ...overrides,
          providerInstances: Object.fromEntries(
            Object.entries(instances).map(([instanceId, override]) => {
              if (!disabled.has(driverOf(next, instanceId))) return [instanceId, override];
              const stored = storedInstances?.[instanceId as ProviderInstanceId];
              return [instanceId, stored === undefined ? override : { ...override, ...stored }];
            }),
          ),
        },
      ];
    }),
  ) as ServerSettings["projectSettingsOverrides"];
  return {
    ...next,
    providerInstances: providerInstances as ServerSettings["providerInstances"],
    projectSettingsOverrides,
  };
}

export const hostDisabledDriverMessage = (driver: ProviderDriverKind) =>
  `Marion Agent turned the ${driver} provider off. Turn it on in Marion Agent, then try again.`;
