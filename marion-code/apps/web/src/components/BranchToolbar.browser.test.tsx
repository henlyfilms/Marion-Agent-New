import { EnvironmentId, ProjectId, ThreadId } from "@marion-code/contracts";
import { beforeEach, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

const mocks = vi.hoisted(() => ({ environments: [] as unknown[], withoutMoves: [] as string[] }));
vi.mock(import("~/state/entities"), async (original) => ({
  ...(await original()),
  useProject: (() => ({
    id: "project",
    environmentId: "mac",
    title: "Project",
    workspaceRoot: "/work",
    scripts: [],
  })) as never,
  useThreadShellsForProjectRefs: (() => []) as never,
}));
vi.mock("~/hooks/useAddProjectTargets", () => ({
  useAddProjectTargets: () => [
    { environmentId: "cloud", label: "Cloud", machine: "server", pinned: false },
  ],
}));
vi.mock(import("~/state/environments"), async (original) => ({
  ...(await original()),
  useEnvironments: (() => ({ environments: mocks.environments })) as never,
  usePrimaryEnvironmentId: (() => "mac") as never,
}));
vi.mock(import("~/state/chatMove"), async (original) => ({
  ...(await original()),
  readChatMoveEnd: ((id: string) =>
    mocks.withoutMoves.includes(id) ? null : { end: null }) as never,
}));

import "~/index.css";
import { render } from "../../test/render";
import { DraftId } from "../composerDraftStore";
import { BranchToolbar } from "./BranchToolbar";
import type { EnvironmentOption, StartElsewhere } from "./BranchToolbar.logic";
import { useNewChatComputers } from "./chat/useChatComputers";

const option = (id: string, label: string, projectId: string | null): EnvironmentOption => ({
  environmentId: EnvironmentId.make(id),
  label,
  projectId: projectId === null ? null : ProjectId.make(projectId),
  isPrimary: id === "mac",
  machine: "server",
});
const projectOptions = [option("mac", "Mac", "project"), option("paired", "Paired", "project")];
const choose = vi.fn();
const change = vi.fn();
const auto = vi.fn();

function Toolbar({
  layout,
  startElsewhere,
}: {
  readonly layout: "composer" | "panel";
  readonly startElsewhere: StartElsewhere | null;
}) {
  return (
    <div className="@container/composer-surface w-[60rem]">
      <BranchToolbar
        layout={layout}
        panelSection="workspace"
        environmentId={EnvironmentId.make("mac")}
        threadId={ThreadId.make("thread")}
        projectId={ProjectId.make("project")}
        draftId={DraftId.make("draft")}
        worktreePath={null}
        isServerThread={false}
        showGitControls={false}
        onEnvModeChange={vi.fn()}
        envMode="local"
        startFromOrigin={false}
        onStartFromOriginChange={vi.fn()}
        envLocked={false}
        availableEnvironments={projectOptions}
        onEnvironmentChange={change}
        onAutoEnvironment={auto}
        startElsewhere={startElsewhere}
      />
    </div>
  );
}

beforeEach(() => {
  for (const mock of [choose, change, auto]) mock.mockReset();
  mocks.withoutMoves = [];
});

for (const layout of ["composer", "panel"] as const) {
  it(`offers a computer without the project next to all usual choices in the ${layout}`, async () => {
    const role = layout === "composer" ? "option" : "menuitemradio";
    const open = async () => {
      await page
        .getByRole(layout === "composer" ? "combobox" : "button")
        .first()
        .click();
      await expect.element(page.getByRole(role, { name: "Laptop" })).toBeVisible();
    };
    await render(
      <Toolbar
        layout={layout}
        startElsewhere={{ options: [option("laptop", "Laptop", null)], choose }}
      />,
    );
    await open();
    await expect.element(page.getByRole(role, { name: "Mac" })).toBeVisible();
    await expect.element(page.getByRole(role, { name: "Auto balance" })).toBeVisible();
    const action = layout === "composer" ? "option" : "menuitem";
    await expect.element(page.getByRole(action, { name: "Add to another machine" })).toBeVisible();
    await page.getByRole(role, { name: "Laptop" }).click();
    expect(choose).toHaveBeenCalledExactlyOnceWith("laptop");
    expect(change).not.toHaveBeenCalled();
    await open();
    await page.getByRole(role, { name: "Paired" }).click();
    expect(change).toHaveBeenCalledExactlyOnceWith("paired");
    expect(choose).toHaveBeenCalledOnce();
  });
}

function Extras() {
  const extras = useNewChatComputers({
    draftId: DraftId.make("draft"),
    draft: { environmentId: EnvironmentId.make("mac") } as never,
    project: null,
    readModelSelection: () => undefined,
    title: "",
    worktree: null,
    linkPullRequest: async () => {},
    projectEnvironments: projectOptions,
  });
  return <p>{extras === null ? "none" : extras.options.map(({ label }) => label).join(", ")}</p>;
}
const computer = (environmentId: string, label: string, phase = "connected") => ({
  environmentId,
  label,
  connection: { phase },
  pinned: false,
  serverConfig: null,
});

it("adds only connected computers that chats move to and that lack the project", async () => {
  mocks.environments = [
    computer("mac", "Mac"),
    computer("paired", "Paired", "offline"),
    computer("laptop", "Laptop"),
    computer("away", "Away", "offline"),
    computer("address", "By address"),
  ];
  mocks.withoutMoves = ["address"];
  const screen = await render(<Extras />);
  expect(screen.container.textContent).toBe("Laptop");
  mocks.environments = mocks.environments.slice(0, 2);
  await screen.rerender(<Extras />);
  expect(screen.container.textContent).toBe("none");
});
