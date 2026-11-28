import { Puzzle } from "@openbot/ui";
import { bundledImageUrl } from "@openbot/ui/utils";
import { createSignal, Show } from "solid-js";

export function SkillGlyph(props: { iconUrl: string | null }) {
  const [failedUrl, setFailedUrl] = createSignal<string | null>(null);
  const iconUrl = () => {
    const local = bundledImageUrl(props.iconUrl);
    return local && failedUrl() !== local ? local : null;
  };

  return (
    <span class="agent-skill-icon" aria-hidden="true">
      <Show when={iconUrl()} fallback={<Puzzle />} keyed>
        {(url) => <img src={url} alt="" onError={() => setFailedUrl(url)} />}
      </Show>
    </span>
  );
}
