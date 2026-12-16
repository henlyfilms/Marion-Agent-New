import type { QuestionPromptComposerAnswer } from "@marion/ui/components/QuestionPromptBubble";
import { createMemo, Loading, Show } from "solid-js";
import { deviceSendShortcut } from "../../send-shortcut-preference";
import { QuestionPromptBubble, UiBlockPrompt } from "./conversation-cards";
import { useConversationViewScope } from "./conversation-scope";
import type { ConversationProps, PromptAnswerOptions } from "./conversation-types";

export function ConversationQuestionPrompt(props: {
  elementRef?: (element: HTMLElement | undefined) => void;
  onAnswer?: (answers: Record<string, string[]>, options?: PromptAnswerOptions) => Promise<boolean>;
  registerComposerAnswer?: ((answer: QuestionPromptComposerAnswer) => () => void) | undefined;
}) {
  const { props: view, openExternalMessageUrl, keepUnsentPromptAnswer } = useConversationViewScope();
  let cachedPrompt: { key: string; prompt: NonNullable<ConversationProps["prompt"]> } | null = null;
  const keyedPrompt = createMemo(() => {
    const prompt = view.prompt;
    if (!prompt) {
      cachedPrompt = null;
      return null;
    }
    const key = JSON.stringify([prompt.turnId, String(prompt.requestId)]);
    if (cachedPrompt?.key === key) return cachedPrompt;
    cachedPrompt = { key, prompt };
    return cachedPrompt;
  });
  const pendingPromptBlock = createMemo(() => (keyedPrompt() ? view.promptUiBlock : undefined));
  const answer = (answers: Record<string, string[]>, options?: PromptAnswerOptions) =>
    (props.onAnswer ?? view.onAnswerPrompt)(answers, options);
  return (
    <Show when={keyedPrompt()} keyed>
      {(entry) => {
        const presentResolution = () =>
          view.onPromptResolutionPresented?.(entry.prompt.agentId, entry.prompt.turnId, entry.prompt.requestId);
        return (
          <div data-card-id={`prompt:${entry.prompt.agentId}:${entry.key}`} style={{ display: "contents" }}>
            <Loading>
              <Show
                when={pendingPromptBlock()}
                fallback={
                  <QuestionPromptBubble
                    questions={entry.prompt.questions}
                    elementRef={(element) => props.elementRef?.(element)}
                    registerComposerAnswer={props.registerComposerAnswer}
                    sendShortcut={deviceSendShortcut(view.platform)}
                    onSubmit={answer}
                    onResolutionPresented={presentResolution}
                    onOpenLink={(url) => void openExternalMessageUrl(url)}
                  />
                }
              >
                {(block) => (
                  <UiBlockPrompt
                    block={block()}
                    agents={view.agents}
                    agentId={entry.prompt.agentId}
                    onSelectAgent={view.onSelectAgent}
                    onOpenLink={(url) => void openExternalMessageUrl(url)}
                    elementRef={(element) => props.elementRef?.(element)}
                    onAnswer={answer}
                    canEditPreview={true}
                    onUnsentPreviewChange={keepUnsentPromptAnswer}
                    onAnswered={presentResolution}
                  />
                )}
              </Show>
            </Loading>
          </div>
        );
      }}
    </Show>
  );
}
