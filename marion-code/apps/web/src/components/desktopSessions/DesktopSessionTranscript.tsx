import { part, plural, T, useGT, useMessages } from "gt-react";
import {
  CheckIcon,
  ChevronRightIcon,
  CircleDashedIcon,
  CircleIcon,
  MessageCircleQuestionIcon,
} from "lucide-react";
import { memo, useEffect, useState, type ReactNode } from "react";

import { formatDuration } from "@marion-code/shared/orchestrationTimingCopy";
import type {
  ExternalPlanItem,
  ExternalQuestion,
  ExternalSessionMessage,
  ExternalSessionStep,
  ExternalStepKind,
} from "~/lib/externalSessions";
import { cn } from "~/lib/utils";

import ChatMarkdown from "../ChatMarkdown";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Spinner } from "../ui/spinner";
import { changedLines, runningStep, stepCounts, stepSubject } from "./desktopSessions.logic";

const CARD = "rounded-[10px] border bg-card/40 px-3.5 py-3 text-sm";

export const TranscriptMessage = memo(function TranscriptMessage({
  message,
}: {
  readonly message: ExternalSessionMessage;
}) {
  const gt = useGT();
  switch (message.type) {
    case "user":
      return <PersonBubble text={message.text} images={message.images} />;
    case "assistant":
      return <ChatMarkdown text={message.text} cwd={undefined} />;
    case "steps":
      return <Steps steps={message.steps} />;
    case "plan":
      return <Plan intro={message.intro} items={message.items} />;
    case "report":
      return (
        <Fold
          label={
            message.title === null
              ? gt`Report from a helper`
              : message.text === ""
                ? message.title
                : gt`Report from ${{ name: message.title }}`
          }
        >
          {message.text === "" ? null : (
            <div className={cn(CARD, "mt-2")}>
              <ChatMarkdown text={message.text} cwd={undefined} />
            </div>
          )}
        </Fold>
      );
    case "question":
      return (
        <section aria-label={gt`Question`} className={cn(CARD, "flex flex-col gap-4")}>
          {message.questions.map((entry) => (
            <Question key={entry.question} entry={entry} />
          ))}
        </section>
      );
    case "recap":
      return (
        <section aria-label={gt`Summary`} className={cn(CARD, "text-muted-foreground")}>
          <p className="wrap-anywhere">{message.text}</p>
          {message.ask === null ? null : (
            <p className="mt-2 font-medium wrap-anywhere text-foreground">{message.ask}</p>
          )}
        </section>
      );
    case "notice":
      return (
        <Divider className={message.notice === "error" ? "text-destructive-foreground" : undefined}>
          {message.text ??
            (message.notice === "compacted"
              ? gt`Conversation compacted`
              : message.notice === "interrupted"
                ? gt`Stopped by you`
                : gt`An error stopped this turn`)}
        </Divider>
      );
  }
});

export function NewDivider() {
  return (
    <Divider className="font-medium text-primary">
      <T context="messages that the person did not read yet">New</T>
    </Divider>
  );
}

function Divider({
  className,
  children,
}: {
  readonly className?: string | undefined;
  readonly children: ReactNode;
}) {
  return (
    <p
      className={cn(
        "flex items-center gap-3 text-xs text-muted-foreground before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border",
        className,
      )}
    >
      <span className="max-w-[80%] wrap-anywhere">{children}</span>
    </p>
  );
}

function PersonBubble({ text, images }: { readonly text: string; readonly images: number }) {
  const gt = useGT();
  return (
    <div className="flex min-w-0 justify-end">
      <div className="min-w-0 max-w-[80%] rounded-2xl bg-message p-3 text-message-foreground">
        {text === "" ? null : (
          <ChatMarkdown
            text={text}
            cwd={undefined}
            lineBreaks
            parseRawHtml={false}
            className="user-message-markdown text-message-foreground"
          />
        )}
        {images === 0 ? null : (
          <p className={cn("text-xs opacity-70", text !== "" && "mt-1")}>
            {gt`${plural(
              { count: images },
              {
                one: part`${{ count: images }} picture`,
                other: part`${{ count: images }} pictures`,
              },
            )}`}
          </p>
        )}
      </div>
    </div>
  );
}

/** One quiet line that opens to show more. Without children it is only the line. */
function Fold({
  label,
  meta,
  compact = false,
  children,
}: {
  readonly label: string;
  readonly meta?: ReactNode;
  readonly compact?: boolean;
  readonly children?: ReactNode;
}) {
  const text = compact ? "text-xs leading-5" : "text-sm leading-5";
  if (children === null || children === undefined) {
    return (
      <p className={cn("flex min-w-0 items-center gap-1.5 text-muted-foreground", text)}>
        <span className="min-w-0 truncate">{label}</span>
        {meta}
      </p>
    );
  }
  return (
    <Collapsible className="min-w-0">
      <CollapsibleTrigger
        className={cn(
          "group -mx-1 flex max-w-full min-w-0 items-center gap-1.5 rounded-md px-1 text-start text-muted-foreground outline-none transition-colors duration-150 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset data-panel-open:text-foreground motion-reduce:transition-none",
          text,
        )}
      >
        <span className="min-w-0 truncate">{label}</span>
        {meta}
        <ChevronRightIcon
          aria-hidden
          className="size-3.5 shrink-0 transition-transform duration-200 group-data-panel-open:rotate-90 motion-reduce:transition-none"
        />
      </CollapsibleTrigger>
      <CollapsiblePanel>{children}</CollapsiblePanel>
    </Collapsible>
  );
}

function useStepLabel(): (step: ExternalSessionStep) => string {
  const gt = useGT();
  return (step) => {
    const name = stepSubject(step);
    switch (step.kind) {
      case "read":
        return gt`Read ${{ name }}`;
      case "edit":
        return gt`Edited ${{ name }}`;
      case "write":
        return gt`Wrote ${{ name }}`;
      case "search":
        return gt`Searched for ${{ name }}`;
      case "web":
        return gt`Searched the web: ${{ name }}`;
      case "message":
        return gt`Message: ${{ name }}`;
      case "skill":
        return gt`Used the skill ${{ name }}`;
      case "image":
        return name === "" ? gt`Picture` : gt`Picture: ${{ name }}`;
      case "thought":
        return gt`Thought`;
      case "command":
      case "agent":
      case "tool":
        return name === "" ? gt`Step` : name;
    }
  };
}

function useStepCount(): (kind: ExternalStepKind, count: number) => string {
  const gt = useGT();
  return (kind, count) => {
    const n = { count };
    switch (kind) {
      case "command":
        return gt`${plural(n, { one: part`ran ${n} command`, other: part`ran ${n} commands` })}`;
      case "read":
        return gt`${plural(n, { one: part`read ${n} file`, other: part`read ${n} files` })}`;
      case "edit":
        return gt`${plural(n, { one: part`edited ${n} file`, other: part`made ${n} edits` })}`;
      case "write":
        return gt`${plural(n, { one: part`wrote ${n} file`, other: part`wrote ${n} files` })}`;
      case "search":
        return gt`${plural(n, { one: part`searched ${n} time`, other: part`searched ${n} times` })}`;
      case "web":
        return gt`${plural(n, {
          one: part`searched the web ${n} time`,
          other: part`searched the web ${n} times`,
        })}`;
      case "agent":
        return gt`${plural(n, { one: part`started ${n} helper`, other: part`started ${n} helpers` })}`;
      case "message":
        return gt`${plural(n, { one: part`sent ${n} message`, other: part`sent ${n} messages` })}`;
      case "skill":
        return gt`${plural(n, { one: part`used ${n} skill`, other: part`used ${n} skills` })}`;
      case "image":
        return gt`${plural(n, { one: part`used ${n} picture`, other: part`used ${n} pictures` })}`;
      case "thought":
        return gt`${plural(n, { one: part`${n} thought`, other: part`${n} thoughts` })}`;
      case "tool":
        return gt`${plural(n, { one: part`used ${n} tool`, other: part`used tools ${n} times` })}`;
    }
  };
}

function Steps({ steps }: { readonly steps: readonly ExternalSessionStep[] }) {
  const gt = useGT();
  const countLabel = useStepCount();
  const [first, ...more] = steps;
  if (first === undefined) return null;
  if (more.length === 0) return <Step step={first} />;
  const summary = stepCounts(steps)
    .map(({ kind, count }) => countLabel(kind, count))
    .join(", ");
  const failed = steps.filter((step) => step.state === "failed").length;
  return (
    <Fold
      label={summary.charAt(0).toUpperCase() + summary.slice(1)}
      meta={
        <>
          <ChangedLines steps={steps} />
          {failed === 0 ? null : (
            <span className="shrink-0 text-xs text-destructive-foreground">
              {gt`${{ count: failed }} failed`}
            </span>
          )}
        </>
      }
    >
      <ul className="ms-1 mt-1.5 flex flex-col gap-1 border-s ps-3.5">
        {steps.map((step) => (
          <li key={step.id} className="min-w-0">
            <Step step={step} compact />
          </li>
        ))}
      </ul>
    </Fold>
  );
}

function ChangedLines({ steps }: { readonly steps: readonly ExternalSessionStep[] }) {
  const gt = useGT();
  const lines = changedLines(steps);
  if (lines === null) return null;
  return (
    <span
      role="img"
      aria-label={gt`${{ added: lines.added }} lines added, ${{ removed: lines.removed }} lines removed`}
      className="flex shrink-0 gap-1 text-xs tabular-nums"
    >
      <span className="text-success-foreground">+{lines.added}</span>
      <span className="text-destructive-foreground">−{lines.removed}</span>
    </span>
  );
}

function Step({
  step,
  compact = false,
}: {
  readonly step: ExternalSessionStep;
  readonly compact?: boolean;
}) {
  const label = useStepLabel()(step);
  const detail = step.detail === label ? null : step.detail;
  return (
    <Fold
      compact={compact}
      label={label}
      meta={
        <>
          <ChangedLines steps={[step]} />
          {step.state === "failed" ? (
            <span className="shrink-0 text-xs text-destructive-foreground">
              <T context="state of a step">Failed</T>
            </span>
          ) : null}
        </>
      }
    >
      {detail === null && step.output === null ? null : step.kind === "thought" ? (
        <div className={cn(CARD, "mt-1.5 text-muted-foreground")}>
          <ChatMarkdown text={step.output ?? ""} cwd={undefined} />
        </div>
      ) : (
        <div className="mt-1.5 mb-1 divide-y overflow-hidden rounded-[10px] border bg-card/40 font-mono text-xs leading-[1.125rem] text-muted-foreground">
          {detail === null ? null : <StepText text={detail} />}
          {step.output === null ? null : (
            <StepText text={step.output} diff={step.added !== null || step.removed !== null} />
          )}
        </div>
      )}
    </Fold>
  );
}

function StepText({ text, diff = false }: { readonly text: string; readonly diff?: boolean }) {
  return (
    <pre
      dir="ltr"
      className="max-h-70 overflow-auto overscroll-y-contain px-3 py-2 wrap-anywhere whitespace-pre-wrap"
    >
      {diff
        ? text.split("\n").map((line, index) => (
            <span
              key={index}
              className={cn(
                "block min-h-[1lh]",
                line.startsWith("+") && "bg-success/10 text-success-foreground",
                line.startsWith("-") && "bg-destructive/10 text-destructive-foreground",
              )}
            >
              {line}
            </span>
          ))
        : text}
    </pre>
  );
}

function PlanMark({ state }: { readonly state: ExternalPlanItem["state"] }) {
  if (state === "active") return <Spinner size="sm" aria-hidden className="text-foreground" />;
  return state === "done" ? (
    <span className="flex size-4 items-center justify-center rounded-full bg-muted-foreground text-background">
      <CheckIcon className="size-2.5" strokeWidth={3.5} />
    </span>
  ) : (
    <CircleDashedIcon className="size-4 text-muted-foreground/60" />
  );
}

function Plan({
  intro,
  items,
}: {
  readonly intro: string | null;
  readonly items: readonly ExternalPlanItem[];
}) {
  const gt = useGT();
  const label = {
    done: gt({ context: "state of a task" })`Done`,
    active: gt({ context: "state of a task" })`In progress`,
    pending: gt({ context: "state of a task" })`Not started`,
  } as const;
  return (
    <section aria-label={gt`Tasks`} className={cn(CARD, "py-3.5")}>
      <p className="mb-2.5 wrap-anywhere text-foreground">{intro ?? gt`Tasks`}</p>
      <ol className="flex flex-col gap-1.5">
        {items.map((item, index) => (
          <li
            key={index}
            className={cn(
              "flex min-w-0 items-start gap-2.5",
              item.state === "active" ? "text-foreground" : "text-muted-foreground",
            )}
          >
            <span aria-hidden className="flex h-5 w-4 shrink-0 items-center justify-center">
              <PlanMark state={item.state} />
            </span>
            <span className="min-w-0 flex-1 wrap-anywhere">
              <span className="sr-only">{label[item.state]}: </span>
              {item.text}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}

function Question({ entry }: { readonly entry: ExternalQuestion }) {
  const gt = useGT();
  const chosen = (option: string) =>
    entry.answer === option || (entry.answer?.split(", ").includes(option) ?? false);
  return (
    <div>
      <p className="flex gap-2 font-medium wrap-anywhere">
        <MessageCircleQuestionIcon aria-hidden className="mt-0.5 size-4 shrink-0 opacity-60" />
        {entry.question}
      </p>
      <ul className="mt-2 flex flex-col gap-1.5 text-muted-foreground">
        {entry.options.map((option) => (
          <li key={option} className={cn("flex gap-2", chosen(option) && "text-foreground")}>
            <span aria-hidden className="flex h-5 w-4 shrink-0 items-center justify-center">
              {chosen(option) ? (
                <PlanMark state="done" />
              ) : (
                <CircleIcon className="size-4 text-muted-foreground/60" />
              )}
            </span>
            <span className="min-w-0 wrap-anywhere">
              {chosen(option) ? <span className="sr-only">{gt`Chosen`}: </span> : null}
              {option}
            </span>
          </li>
        ))}
      </ul>
      {entry.answer === null || entry.options.some(chosen) ? null : (
        <p className="mt-2 wrap-anywhere">{entry.answer}</p>
      )}
    </div>
  );
}

export function Working({
  since,
  messages,
}: {
  readonly since: number | null;
  readonly messages: readonly ExternalSessionMessage[];
}) {
  const gt = useGT();
  const resolve = useMessages();
  const stepLabel = useStepLabel();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, []);
  const step = runningStep(messages);
  const seconds = since === null ? null : Math.max(1, Math.floor((now - since) / 1_000));
  return (
    <p role="status" className="flex min-w-0 items-center gap-2 text-sm text-muted-foreground">
      <Spinner size="sm" aria-hidden />
      <span className="min-w-0 truncate">{step === null ? gt`Thinking` : stepLabel(step)}</span>
      {seconds === null ? null : (
        <span aria-hidden className="shrink-0 tabular-nums">
          {formatDuration(seconds * 1_000, resolve)}
        </span>
      )}
    </p>
  );
}
