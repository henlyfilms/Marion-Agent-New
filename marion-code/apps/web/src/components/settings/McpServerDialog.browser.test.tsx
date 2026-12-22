import { EnvironmentId, type McpServerConfig } from "@marion-code/contracts";
import { type Locator, userEvent } from "vite-plus/test/browser";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { act, render } from "../../../test/render";
import { useMcpServerDialog } from "./McpServerDialog";

const command = vi.hoisted(() => vi.fn());

vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() => command) as never,
}));

const saved = { value: "", sensitive: true, valueRedacted: true };
const tracker: McpServerConfig = {
  enabled: true,
  transport: {
    type: "http",
    url: "https://tracker.example/mcp",
    headers: [{ name: "Authorization", ...saved }],
    oauth: { clientId: "client", clientSecret: saved },
  },
};

const press = (button: Locator) =>
  act(async () => {
    const element = button.element();
    if (element instanceof HTMLElement) element.click();
  });

function Editor() {
  const servers = useMcpServerDialog({
    environmentId: EnvironmentId.make("local"),
    names: new Set(["tracker"]),
  });
  return (
    <>
      <button type="button" onClick={() => servers.edit("tracker", tracker)}>
        Open
      </button>
      {servers.dialog}
    </>
  );
}

describe("MCP server dialog", () => {
  beforeEach(() => {
    command.mockReset();
    command.mockResolvedValue({ _tag: "Success", value: {} });
  });

  it("asks for saved secrets again at a new address and saves nothing before that", async () => {
    await using screen = await render(<Editor />);
    await press(screen.getByRole("button", { name: "Open" }));
    const header = screen.getByLabelText("Value of header Authorization");
    const clientSecret = screen.getByLabelText("Client secret");
    await expect.element(header).toHaveAttribute("placeholder", "Saved. Type to replace it.");
    await expect.element(clientSecret).toHaveAttribute("placeholder", "Saved. Type to replace it.");

    await userEvent.fill(
      screen.getByRole("textbox", { name: "URL", exact: true }),
      "https://elsewhere.example/mcp",
    );
    await expect.element(header).toHaveAttribute("placeholder", "Not saved for this address");
    await expect.element(clientSecret).toHaveAttribute("placeholder", "Not saved for this address");

    const save = screen.getByRole("button", { name: "Save", exact: true });
    await press(save);
    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent("The address changed. Enter the client secret again, or remove it.");
    await press(screen.getByRole("button", { name: "Remove client secret" }));
    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent("The address changed. Enter the value again, or remove it.");
    expect(command).not.toHaveBeenCalled();

    await userEvent.fill(header, "Bearer new");
    await press(save);
    await vi.waitFor(() => expect(command).toHaveBeenCalledTimes(2));
    expect(command.mock.calls[1]?.[0]).toMatchObject({
      input: {
        patch: {
          mcpServers: {
            tracker: {
              transport: {
                url: "https://elsewhere.example/mcp",
                headers: [{ name: "Authorization", value: "Bearer new", sensitive: true }],
                oauth: { clientId: "client" },
              },
            },
          },
        },
      },
    });
  });
});
