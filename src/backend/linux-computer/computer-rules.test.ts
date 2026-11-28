import { describe, expect, it } from "vitest";
import {
  agentIdOfComputer,
  backgroundJob,
  backgroundScript,
  browserUrl,
  COMPUTER_LIMITS,
  computerName,
  dockerRunArgs,
  engineDown,
  execArgs,
  linuxShellApproval,
  newJobId,
  normalizedKeys,
  openBrowserScript,
  outputTail,
  SHELL_OUTPUT_TAIL,
  shellCommandArgs,
  shellTimeoutSeconds,
  stopArgs,
  typeChunks,
} from "./computer-rules";

const AGENT = "agent-1f0c";

function mountsOf(args: readonly string[]): string[] {
  return args.flatMap((arg, index) => (args[index - 1] === "--mount" ? [arg] : []));
}

describe("computerName", () => {
  it("names the container, volume and network from the agent id", () => {
    expect(computerName(AGENT)).toBe("marion-agent-agent-1f0c");
    expect(agentIdOfComputer("marion-agent-agent-1f0c")).toBe(AGENT);
    expect(agentIdOfComputer("other-agent-1f0c")).toBeNull();
  });

  it.each(["", "-agent", "agent/1", "agent 1", "agent;rm", "../agent", "a".repeat(101)])(
    "refuses the agent id %j",
    (agentId) => {
      expect(() => computerName(agentId)).toThrow();
    },
  );
});

describe("dockerRunArgs", () => {
  const args = dockerRunArgs({
    agentId: AGENT,
    image: "marion-agent-desktop:1",
    shareFolder: "/Users/me/Agents/A/Linux computer share",
  });

  it("sets the resource limits and drops privileges", () => {
    expect(args).toContain(`--memory=${COMPUTER_LIMITS.memory}`);
    expect(args).toContain(`--memory-swap=${COMPUTER_LIMITS.memory}`);
    expect(args).toContain(`--cpus=${COMPUTER_LIMITS.cpus}`);
    expect(args).toContain(`--pids-limit=${COMPUTER_LIMITS.pids}`);
    expect(args).toContain("--cap-drop=ALL");
    expect(args).toContain("--security-opt=no-new-privileges");
    expect(args).toContain("--pull=never");
    expect(args.join(" ")).not.toMatch(/--privileged|--cap-add|--device|--pid=host|--network=host|--ipc=host/u);
  });

  it("uses its own network and passes no host environment or ports", () => {
    expect(args[args.indexOf("--network") + 1]).toBe(computerName(AGENT));
    for (const flag of ["-e", "--env", "--env-file", "-p", "--publish", "-P", "--publish-all", "-v", "--volume"])
      expect(args).not.toContain(flag);
  });

  it("mounts only the agent volume and the share folder", () => {
    expect(mountsOf(args)).toEqual([
      `type=volume,source=${computerName(AGENT)},target=/workspace`,
      'type=bind,"source=/Users/me/Agents/A/Linux computer share",target=/share',
    ]);
    expect(args.join(" ")).not.toContain("docker.sock");
  });

  it("has no bind mount without a share folder", () => {
    const plain = dockerRunArgs({ agentId: AGENT, image: "img", shareFolder: null });
    expect(mountsOf(plain)).toEqual([`type=volume,source=${computerName(AGENT)},target=/workspace`]);
    expect(plain.at(-1)).toBe("img");
  });

  it.each(["relative/share", '/Users/me/"x"', "/Users/me/../../etc", "/Users/me\n/x"])(
    "refuses the share folder %j",
    (shareFolder) => {
      expect(() => dockerRunArgs({ agentId: AGENT, image: "img", shareFolder })).toThrow();
    },
  );
});

describe("command arguments", () => {
  it("runs exec commands in /workspace of the named container", () => {
    expect(execArgs(AGENT, ["xdotool", "getdisplaygeometry"])).toEqual([
      "exec",
      "--workdir",
      "/workspace",
      computerName(AGENT),
      "xdotool",
      "getdisplaygeometry",
    ]);
  });

  it("stops with a grace time", () => {
    expect(stopArgs(["a", "b"])).toEqual(["stop", "--time", "5", "a", "b"]);
  });

  it("wraps shell commands in timeout with the clamped seconds", () => {
    expect(shellCommandArgs("echo ok", 500)).toEqual(["timeout", "--kill-after=5s", "290s", "bash", "-c", "echo ok"]);
  });
});

describe("shellTimeoutSeconds", () => {
  it.each([
    [undefined, 120],
    [0, 1],
    [-5, 1],
    [1, 1],
    [290, 290],
    [291, 290],
    [Number.NaN, 120],
    [12.6, 13],
  ])("maps %s to %s", (value, expected) => {
    expect(shellTimeoutSeconds(value)).toBe(expected);
  });
});

describe("outputTail", () => {
  it("keeps the last 20,000 characters", () => {
    const output = `head${"x".repeat(SHELL_OUTPUT_TAIL)}`;
    expect(outputTail(output)).toHaveLength(SHELL_OUTPUT_TAIL);
    expect(outputTail(output).startsWith("head")).toBe(false);
    expect(outputTail("short")).toBe("short");
  });
});

describe("typeChunks", () => {
  it("splits text into 1500-character chunks", () => {
    const chunks = typeChunks("a".repeat(3200));
    expect(chunks.map((chunk) => chunk.length)).toEqual([1500, 1500, 200]);
    expect(chunks.join("")).toBe("a".repeat(3200));
  });

  it("does not split a character outside the basic plane", () => {
    const text = "😀".repeat(1501);
    const chunks = typeChunks(text);
    expect(chunks).toHaveLength(2);
    expect(Array.from(chunks[1] ?? "")).toEqual(["😀"]);
    expect(chunks.join("")).toBe(text);
  });
});

describe("normalizedKeys", () => {
  it.each([
    ["Return", "Return"],
    ["ctrl+L", "ctrl+l"],
    ["ctrl+shift+t", "ctrl+shift+t"],
    ["Page_Down", "Page_Down"],
  ])("accepts %s", (keys, expected) => {
    expect(normalizedKeys(keys)).toBe(expected);
  });

  it.each(["", "ctrl+", "ctrl l", "a;b", "$(reboot)", "x".repeat(101)])("refuses %j", (keys) => {
    expect(normalizedKeys(keys)).toBeNull();
  });
});

describe("browserUrl", () => {
  it.each(["https://example.com/a?b=c", "http://localhost:3000/"])("accepts %s", (url) => {
    expect(browserUrl(url)).toBe(new URL(url).href);
  });

  it.each(["file:///etc/passwd", "javascript:alert(1)", "chrome://settings", "data:text/html,x", "example.com", ""])(
    "refuses %s",
    (url) => {
      expect(browserUrl(url)).toBeNull();
      expect(() => openBrowserScript(url)).toThrow();
    },
  );

  it("quotes the address for the shell", () => {
    const script = openBrowserScript("https://example.com/it's");
    expect(script).toContain("'https://example.com/it'\\''s'");
    expect(script).toContain("--user-data-dir=/workspace/profiles/browser");
  });
});

describe("background jobs", () => {
  it("names the log and exit files in /workspace/.jobs", () => {
    const job = newJobId(1_700_000_000_000, () => 0.5);
    expect(job).toMatch(/^job-[a-z0-9]+-[a-z0-9]{4}$/u);
    expect(backgroundJob(job)).toEqual({
      job,
      log: `/workspace/.jobs/${job}.log`,
      exitFile: `/workspace/.jobs/${job}.exit`,
    });
  });

  it("detaches the command and quotes it once", () => {
    const script = backgroundScript("job-a-0001", "echo 'hi' && sleep 5");
    expect(script).toContain("/workspace/.jobs/job-a-0001.log");
    expect(script).toContain("echo $? > /workspace/.jobs/job-a-0001.exit");
    expect(script).toContain("echo '\\''hi'\\'' && sleep 5");
  });

  it("refuses a job id that could change the path", () => {
    expect(() => backgroundScript("job-../../x", "true")).toThrow();
  });
});

describe("linuxShellApproval", () => {
  it.each([
    "echo ok",
    "ls -la /workspace",
    "rm -rf /workspace/build",
    "rm -rf build",
    "rm /tmp/x",
    "npm install && npm test",
    "git commit -m 'x'",
  ])("lets %s run without a card", (command) => {
    expect(linuxShellApproval(command)).toBeNull();
  });

  it.each([
    ["git push origin main", "publishing"],
    ["cd repo && git push", "publishing"],
    ["npm publish", "publishing"],
    ["vercel deploy --prod", "publishing"],
    ["bash -c 'git push'", "publishing"],
    ["echo hi | sendmail someone@example.com", "external-send"],
    ["rm -rf /etc", "deletion"],
    ["rm -rf /share/old", "deletion"],
    ["echo 'unclosed", "unreadable"],
  ])("asks the owner for %s", (command, reason) => {
    expect(linuxShellApproval(command)).toBe(reason);
  });
});

describe("engineDown", () => {
  it("knows the Docker and Colima engine messages", () => {
    expect(
      engineDown(
        "failed to connect to the docker API at unix:///var/run/docker.sock; check if the path is correct and if the daemon is running",
      ),
    ).toBe(true);
    expect(engineDown("Cannot connect to the Docker daemon at unix:///Users/me/.colima/default/docker.sock.")).toBe(
      true,
    );
    expect(engineDown("curl: (7) Failed to connect to localhost port 80: Connection refused")).toBe(false);
  });
});
