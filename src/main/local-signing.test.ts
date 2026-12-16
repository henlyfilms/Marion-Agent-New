import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  appBundlePath,
  type CommandOutput,
  designatedRequirement,
  type LocalSigningContext,
  parseSignerState,
  type RunCommand,
  readLocalSigningStatus,
  runCommand,
  setUpLocalSigning,
  signatureKindFromCodesign,
  signingFailureFromOutput,
} from "./local-signing";

function output(partial: Partial<CommandOutput>): CommandOutput {
  return { code: 0, stdout: "", stderr: "", timedOut: false, ...partial };
}

const READY_STATUS = [
  "state=ready",
  "identity=Marion Agent Local Signer",
  "fingerprint=8C239AF7E9F57E516EE22967BDB334232CC53D49",
].join("\n");

function context(run: RunCommand, platform: NodeJS.Platform = "darwin", exists = true): LocalSigningContext {
  return {
    platform,
    scriptPath: "/app/Resources/signing/setup-local-signing.sh",
    scriptExists: () => exists,
    executablePath: "/Applications/Marion Agent.app/Contents/MacOS/Marion Agent",
    run,
  };
}

describe("local signing parsing", () => {
  it("reads the signer state from the script status", () => {
    expect(parseSignerState(READY_STATUS)).toBe("ready");
    expect(parseSignerState("state=untrusted\n")).toBe("untrusted");
    expect(parseSignerState("state=missing\n")).toBe("missing");
    expect(parseSignerState("state=strange\n")).toBe("unknown");
    expect(parseSignerState("")).toBe("unknown");
  });

  it("names the signature of an app copy", () => {
    expect(
      signatureKindFromCodesign(
        output({ stderr: "Identifier=x\nAuthority=Marion Agent Local Signer\nTeamIdentifier=not set" }),
      ),
    ).toBe("local-signer");
    expect(
      signatureKindFromCodesign(
        output({
          stderr:
            "Authority=Developer ID Application: Owner (ABCDE12345)\nAuthority=Developer ID Certification Authority",
        }),
      ),
    ).toBe("developer-id");
    expect(signatureKindFromCodesign(output({ stderr: "Signature=adhoc\nTeamIdentifier=not set" }))).toBe("ad-hoc");
    expect(signatureKindFromCodesign(output({ stderr: "Authority=Marion Agent Local Signing" }))).toBe("other");
    expect(signatureKindFromCodesign(output({ code: 1, stderr: "/x.app: code object is not signed at all" }))).toBe(
      "unsigned",
    );
    expect(signatureKindFromCodesign(output({ code: 1, stderr: "No such file" }))).toBe("unknown");
  });

  it("finds the bundle of the running executable", () => {
    expect(appBundlePath("/Applications/Marion Agent.app/Contents/MacOS/Marion Agent")).toBe(
      "/Applications/Marion Agent.app",
    );
    expect(appBundlePath("/usr/local/bin/electron")).toBeNull();
  });

  it("reads the designated requirement", () => {
    expect(designatedRequirement('Executable=/x\ndesignated => identifier "app.marion.agent.next"\n')).toBe(
      'identifier "app.marion.agent.next"',
    );
    expect(designatedRequirement("nothing")).toBeNull();
  });

  it("classifies a failed setup", () => {
    expect(signingFailureFromOutput(output({ stdout: READY_STATUS }))).toBeNull();
    expect(signingFailureFromOutput(output({ code: 1, stderr: 'More than one "Marion Agent Local Signer"' }))).toBe(
      "duplicate-certificate",
    );
    expect(
      signingFailureFromOutput(
        output({ code: 1, stderr: "SecTrustSettingsSetTrustSettings: The authorization was canceled by the user." }),
      ),
    ).toBe("trust-declined");
    expect(signingFailureFromOutput(output({ code: null, timedOut: true }))).toBe("timed-out");
    expect(
      signingFailureFromOutput(output({ code: 1, stderr: "The local signing certificate is for macOS only." })),
    ).toBe("unsupported-platform");
    expect(signingFailureFromOutput(output({ code: 0, stdout: "state=untrusted" }))).toBe("failed");
  });
});

describe("local signing setup", () => {
  it("reports each step and the final state", async () => {
    const calls: string[][] = [];
    const run: RunCommand = async (command, args, options) => {
      calls.push([command, ...args]);
      if (args[1] === "setup") {
        options.onStdoutLine?.("macOS now asks you to confirm the certificate trust change (Touch ID or password).");
        options.onStdoutLine?.(
          "macOS may now ask to let codesign use the key. Type the login password and select Always Allow.",
        );
        options.onStdoutLine?.("state=ready");
        return output({ stdout: READY_STATUS });
      }
      if (args[1] === "status") return output({ stdout: READY_STATUS });
      return output({ stderr: "Authority=Marion Agent Local Signer" });
    };
    const steps: string[] = [];
    const result = await setUpLocalSigning(context(run), (step) => steps.push(step));
    expect(steps).toEqual(["starting", "trusting", "key-access", "finishing"]);
    expect(result).toEqual({
      status: { signer: "ready", appSignature: "local-signer", canSetUp: true },
      failure: null,
    });
    expect(calls[0]).toEqual(["/bin/bash", "/app/Resources/signing/setup-local-signing.sh", "setup"]);
  });

  it("does not run anything when the script is missing", async () => {
    const calls: string[][] = [];
    const run: RunCommand = async (command, args) => {
      calls.push([command, ...args]);
      return output({ stderr: "Signature=adhoc" });
    };
    const result = await setUpLocalSigning(context(run, "darwin", false), () => undefined);
    expect(result.failure).toBe("script-missing");
    expect(calls.some((call) => call.includes("setup"))).toBe(false);
  });

  it("does not read the keychain off macOS", async () => {
    const run: RunCommand = async () => {
      throw new Error("must not run");
    };
    await expect(readLocalSigningStatus(context(run, "linux"))).resolves.toEqual({
      signer: "unknown",
      appSignature: "unknown",
      canSetUp: false,
    });
  });
});

describe("runCommand", () => {
  it("stops the whole command at the deadline and lets it clean up", async () => {
    const folder = mkdtempSync(join(tmpdir(), "marion-signing-"));
    const marker = join(folder, "work");
    const script = `trap 'rm -f "$0"' EXIT; trap 'exit 143' TERM; touch "$0"; sleep 30; echo late`;
    const started = Date.now();
    const result = await runCommand("/bin/bash", ["-c", script, marker], { deadlineMs: 500 });
    expect(result).toMatchObject({ code: null, timedOut: true, stdout: "" });
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(existsSync(marker)).toBe(false);
    rmSync(folder, { recursive: true, force: true });
  });

  it("returns the output and the exit code", async () => {
    const lines: string[] = [];
    const result = await runCommand("/bin/sh", ["-c", "echo one; echo two >&2; exit 3"], {
      deadlineMs: 5_000,
      onStdoutLine: (line) => lines.push(line),
    });
    expect(result).toEqual({ code: 3, stdout: "one\n", stderr: "two\n", timedOut: false });
    expect(lines).toEqual(["one"]);
  });
});
