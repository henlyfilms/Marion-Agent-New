import type { AgentReasoningEffort, BillingPlanProvider } from "@marion/contracts/ipc";
import { OWNER_COMMAND_ALIASES, OWNER_COMMANDS, type OwnerCommandName } from "@marion/contracts/owner-commands";
import type { AppTextKey } from "@marion/i18n";
import {
  AudioLines,
  Brain,
  CircleCheck,
  CreditCard,
  Eraser,
  File,
  Gauge,
  History,
  Image,
  Layers,
  Lightbulb,
  ListChecks,
  MessageCircleQuestionMark,
  MessagesSquare,
  MousePointerClick,
  Puzzle,
  Repeat,
  ScrollText,
  Search,
  Settings,
  Split,
  Square,
  Store,
  TextQuote,
  toast,
  Zap,
} from "@marion/ui";
import type { ComposerCommand, ComposerCommandChoice } from "@marion/ui/features/conversation/composer-commands";
import type { TextValue } from "@marion/ui/text";

export interface ComposerCommandActions {
  text: Pick<TextValue, "t" | "errorMessage">;
  clearContext?: (() => Promise<void>) | undefined;
  compactContext?: (() => Promise<void>) | undefined;
  compactionRunning: boolean;
  stop?: (() => void) | undefined;
  working: boolean;
  ownerCommands: boolean;
  sideQuestion?: ((question: string) => void) | undefined;
  newThread?: (() => void) | undefined;
  search?: ((query: string) => void) | undefined;
  openModel?: (() => void) | undefined;
  efforts: readonly AgentReasoningEffort[];
  effort: AgentReasoningEffort | undefined;
  effortLabel: (effort: AgentReasoningEffort) => string;
  setEffort?: ((effort: AgentReasoningEffort) => Promise<void>) | undefined;
  fastMode?: { on: boolean; set: (on: boolean) => void } | undefined;
  openMemories?: (() => void) | undefined;
  openSkills?: (() => void) | undefined;
  openInstructions?: (() => void) | undefined;
  openRoutines?: (() => void) | undefined;
  openSettings?: (() => void) | undefined;
  openMarketplace?: (() => void) | undefined;
  openUsage?: (() => void) | undefined;
  openBilling?: ((account: BillingPlanProvider | null) => void) | undefined;
  attach?: (() => void) | undefined;
  screenshots?: (() => void) | undefined;
  voice?: (() => void) | undefined;
  teach?: (() => void) | undefined;
}

const OWNER_COMMAND_ICONS = {
  council: MessagesSquare,
  second: Lightbulb,
  plan: ListChecks,
  recap: ScrollText,
  check: CircleCheck,
} as const satisfies Record<OwnerCommandName, ComposerCommand["icon"]>;

const COMMAND_TEXT = {
  council: {
    title: "composer.command.council.title",
    description: "composer.command.council.description",
    hint: "composer.command.council.hint",
  },
  second: { title: "composer.command.second.title", description: "composer.command.second.description" },
  plan: {
    title: "composer.command.plan.title",
    description: "composer.command.plan.description",
    hint: "composer.command.plan.hint",
  },
  recap: { title: "composer.command.recap.title", description: "composer.command.recap.description" },
  check: { title: "composer.command.check.title", description: "composer.command.check.description" },
  clear: { title: "composer.command.clear.title", description: "composer.command.clear.description" },
  compact: { title: "composer.command.compact.title", description: "composer.command.compact.description" },
  stop: { title: "composer.command.stop.title", description: "composer.command.stop.description" },
  btw: {
    title: "composer.command.btw.title",
    description: "composer.command.btw.description",
    hint: "composer.command.btw.hint",
  },
  thread: { title: "composer.command.thread.title", description: "composer.command.thread.description" },
  search: {
    title: "composer.command.search.title",
    description: "composer.command.search.description",
    hint: "composer.command.search.hint",
  },
  model: { title: "composer.command.model.title", description: "composer.command.model.description" },
  effort: { title: "composer.command.effort.title", description: "composer.command.effort.description" },
  fast: { title: "composer.command.fast.title", description: "composer.command.fast.descriptionOn" },
  memory: { title: "composer.command.memory.title", description: "composer.command.memory.description" },
  skills: { title: "composer.command.skills.title", description: "composer.command.skills.description" },
  instructions: {
    title: "composer.command.instructions.title",
    description: "composer.command.instructions.description",
  },
  routines: { title: "composer.command.routines.title", description: "composer.command.routines.description" },
  settings: { title: "composer.command.settings.title", description: "composer.command.settings.description" },
  usage: { title: "composer.command.usage.title", description: "composer.command.usage.description" },
  billing: { title: "composer.command.billing.title", description: "composer.command.billing.description" },
  attach: { title: "composer.command.attach.title", description: "composer.command.attach.description" },
  screenshot: { title: "composer.command.screenshot.title", description: "composer.command.screenshot.description" },
  voice: { title: "composer.command.voice.title", description: "composer.command.voice.description" },
  teach: { title: "composer.command.teach.title", description: "composer.command.teach.description" },
  marketplace: { title: "composer.command.marketplace.title", description: "composer.command.marketplace.description" },
} as const satisfies Record<string, { title: AppTextKey; description: AppTextKey; hint?: AppTextKey }>;

const BILLING_CHOICES = {
  claude: { provider: "claude", label: "billing.service.claude" },
  chatgpt: { provider: "chatgpt", label: "billing.service.chatgpt" },
  gemini: { provider: "google", label: "composer.command.billing.gemini" },
} as const satisfies Record<string, { provider: BillingPlanProvider; label: AppTextKey }>;

type CommandKey = keyof typeof COMMAND_TEXT;

type CommandSpec = Omit<ComposerCommand, "title" | "description" | "argumentHint"> & {
  key: CommandKey;
};

function present<T>(value: T | undefined | false): value is T {
  return value !== undefined && value !== false;
}

export function composerCommands(actions: ComposerCommandActions): ComposerCommand[] {
  const { t, errorMessage } = actions.text;
  const failed = (error: unknown) => toast.error(errorMessage(error, t("composer.command.failed")));
  const settle = (work: Promise<void>, done: AppTextKey) =>
    work.then(
      () => {
        toast.success(t(done));
      },
      (error: unknown) => {
        failed(error);
      },
    );
  const effortChoices: ComposerCommandChoice[] = actions.efforts.map((effort) => ({
    id: effort,
    label: actions.effortLabel(effort),
    current: effort === actions.effort,
  }));
  const { clearContext, compactContext, stop, sideQuestion, search, setEffort, fastMode, openBilling } = actions;
  const ownerCommands = OWNER_COMMANDS.map(
    (name): CommandSpec => ({
      key: name,
      name,
      aliases: OWNER_COMMAND_ALIASES[name],
      icon: OWNER_COMMAND_ICONS[name],
      group: "chat",
      sendsText: true,
      run: () => undefined,
    }),
  );
  const specs: (CommandSpec | false | undefined)[] = [
    ...(actions.ownerCommands ? ownerCommands : []),
    clearContext && {
      key: "clear",
      name: "clear",
      aliases: ["new", "reset"],
      icon: Eraser,
      group: "chat",
      run: () => {
        if (actions.working) {
          toast.info(t("composer.command.clear.busy"));
          return;
        }
        return settle(clearContext(), "composer.command.clear.done");
      },
    },
    compactContext && {
      key: "compact",
      name: "compact",
      aliases: ["summarize"],
      icon: Layers,
      group: "chat",
      run: () => {
        if (actions.compactionRunning) {
          toast.info(t("composer.command.compact.running"));
          return;
        }
        return settle(compactContext(), "composer.command.compact.started");
      },
    },
    stop && {
      key: "stop",
      name: "stop",
      aliases: ["cancel"],
      icon: Square,
      group: "chat",
      run: () => {
        if (!actions.working) {
          toast.info(t("composer.command.stop.idle"));
          return;
        }
        stop();
        toast.success(t("composer.command.stop.done"));
      },
    },
    sideQuestion && {
      key: "btw",
      name: "btw",
      aliases: ["side", "ask"],
      icon: MessageCircleQuestionMark,
      group: "chat",
      multiline: true,
      run: (question) => sideQuestion(question),
    },
    actions.newThread && {
      key: "thread",
      name: "thread",
      aliases: ["task"],
      icon: Split,
      group: "chat",
      run: actions.newThread,
    },
    search && {
      key: "search",
      name: "search",
      aliases: ["find"],
      icon: Search,
      group: "chat",
      run: (query) => search(query),
    },
    actions.openModel && {
      key: "model",
      name: "model",
      icon: Brain,
      group: "agent",
      run: actions.openModel,
    },
    setEffort &&
      effortChoices.length > 0 && {
        key: "effort",
        name: "effort",
        aliases: ["reasoning", "think"],
        icon: Gauge,
        group: "agent",
        choices: effortChoices,
        run: (argument) => {
          const effort = actions.efforts.find((option) => option === argument);
          const choice = effortChoices.find((option) => option.id === argument);
          if (!choice || !effort) {
            toast.error(
              t("composer.command.effort.unknown", {
                value: argument,
                choices: effortChoices.map((option) => option.id).join(", "),
              }),
            );
            return;
          }
          if (choice.current) {
            toast.info(t("composer.command.effort.same", { effort: choice.label }));
            return;
          }
          return setEffort(effort).then(
            () => {
              toast.success(t("composer.command.effort.done", { effort: choice.label }));
            },
            (error: unknown) => {
              failed(error);
            },
          );
        },
      },
    fastMode && {
      key: "fast",
      name: "fast",
      aliases: ["speed"],
      icon: Zap,
      group: "agent",
      run: () => fastMode.set(!fastMode.on),
    },
    actions.openMemories && {
      key: "memory",
      name: "memory",
      aliases: ["memories"],
      icon: History,
      group: "agent",
      run: actions.openMemories,
    },
    actions.openSkills && {
      key: "skills",
      name: "skills",
      icon: Puzzle,
      group: "agent",
      run: actions.openSkills,
    },
    actions.openInstructions && {
      key: "instructions",
      name: "instructions",
      aliases: ["rules", "agents"],
      icon: TextQuote,
      group: "agent",
      run: actions.openInstructions,
    },
    actions.openRoutines && {
      key: "routines",
      name: "routines",
      aliases: ["schedule"],
      icon: Repeat,
      group: "agent",
      run: actions.openRoutines,
    },
    actions.openSettings && {
      key: "settings",
      name: "settings",
      aliases: ["config"],
      icon: Settings,
      group: "agent",
      run: actions.openSettings,
    },
    actions.openUsage && {
      key: "usage",
      name: "usage",
      aliases: ["limits", "cost"],
      icon: Gauge,
      group: "agent",
      run: actions.openUsage,
    },
    openBilling && {
      key: "billing",
      name: "billing",
      aliases: ["paid", "payments", "subscriptions"],
      icon: CreditCard,
      group: "agent",
      choices: Object.entries(BILLING_CHOICES).map(([id, choice]) => ({ id, label: t(choice.label) })),
      run: (argument) => {
        const choice = Object.entries(BILLING_CHOICES).find(([id]) => id === argument);
        openBilling(choice?.[1].provider ?? null);
      },
    },
    actions.attach && {
      key: "attach",
      name: "attach",
      aliases: ["file", "upload"],
      icon: File,
      group: "tools",
      run: actions.attach,
    },
    actions.screenshots && {
      key: "screenshot",
      name: "screenshot",
      aliases: ["screenshots"],
      icon: Image,
      group: "tools",
      run: actions.screenshots,
    },
    actions.voice && {
      key: "voice",
      name: "voice",
      aliases: ["talk"],
      icon: AudioLines,
      group: "tools",
      run: actions.voice,
    },
    actions.teach && {
      key: "teach",
      name: "teach",
      icon: MousePointerClick,
      group: "tools",
      run: actions.teach,
    },
    actions.openMarketplace && {
      key: "marketplace",
      name: "marketplace",
      aliases: ["store", "install"],
      icon: Store,
      group: "tools",
      run: actions.openMarketplace,
    },
  ];
  return specs.filter(present).map(({ key, ...command }) => {
    const text: { title: AppTextKey; description: AppTextKey; hint?: AppTextKey } = COMMAND_TEXT[key];
    return {
      ...command,
      title: t(text.title),
      description: t(key === "fast" && fastMode?.on ? "composer.command.fast.descriptionOff" : text.description),
      argumentHint: text.hint ? t(text.hint) : undefined,
    };
  });
}
