import { ChannelMark, type ChannelPicture } from "@marion/ui/features/channels/ChannelAvatar";
import { render } from "@solidjs/testing-library";
import { createSignal, flush } from "solid-js";
import { describe, expect, it } from "vitest";

const PICTURE: ChannelPicture = { members: [{ agentId: "chief" }, { agentId: "builder" }] };

describe("channel picture", () => {
  it("shows the faces of the members before the agents are loaded", () => {
    const { container } = render(() => <ChannelMark channel={PICTURE} agents={[]} />);
    expect(container.querySelectorAll("[data-avatar]")).toHaveLength(2);
  });

  it("changes to the chosen icon, and back to the faces, when the channel changes", () => {
    const [picture, setPicture] = createSignal<ChannelPicture>(PICTURE);
    const { container } = render(() => <ChannelMark channel={picture()} agents={[]} />);
    setPicture({ ...PICTURE, icon: { name: "megaphone", hue: 25 } });
    flush();
    expect(container.querySelectorAll("[data-avatar]")).toHaveLength(0);
    setPicture(PICTURE);
    flush();
    expect(container.querySelectorAll("[data-avatar]")).toHaveLength(2);
  });
});
