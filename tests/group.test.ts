import { describe, expect, it } from "vitest";
import { autoGroup, groupFor } from "../src/server/group.js";
import { defaultConfig, type Config } from "../src/server/config.js";

describe("autoGroup", () => {
  it("names a checkout by its directory", () => {
    expect(autoGroup("/Users/someone/GitHub/Org/my-repo")).toBe("my-repo");
  });

  it("looks past generic container directories", () => {
    expect(autoGroup("/var/agents/task-00309d4b6083/workdir/api-server")).toBe("api-server");
  });

  it("looks past opaque generated ids", () => {
    // An ephemeral workspace whose leaf is a task id has no repo below it; the label
    // should fall back to the first ancestor that actually names something.
    expect(autoGroup("/Users/someone/agent_workspaces.example.com/task-00309d4b6083/workdir")).toBe(
      "agent_workspaces.example.com",
    );
    expect(autoGroup("/Users/someone/agent_workspaces.example.com/yig-1965-cbcebe39c7f9/workdir")).toBe(
      "agent_workspaces.example.com",
    );
  });

  it("keeps real names that merely contain digits or hex letters", () => {
    expect(autoGroup("/srv/patient360")).toBe("patient360");
    expect(autoGroup("/srv/coding-agent-configs")).toBe("coding-agent-configs");
    expect(autoGroup("/srv/ace")).toBe("ace");
  });

  it("gives the same label whether a repo sits in a checkout or a throwaway workspace", () => {
    expect(autoGroup("/Users/someone/GitHub/Org/infra-utils")).toBe(
      autoGroup("/tmp/ws/e06e9cea-3b5c/task-01a0/workdir/infra-utils"),
    );
  });
});

describe("groupFor", () => {
  const cfg: Config = {
    ...defaultConfig,
    groups: [{ label: "{org}/{repo}", match: "/GitHub/(?<org>[^/]+)/(?<repo>[^/]+)" }],
  };

  it("prefers a configured rule over auto-derivation", () => {
    expect(groupFor("/Users/someone/GitHub/Org/my-repo", cfg)).toBe("Org/my-repo");
  });

  it("falls back to auto-derivation when no rule matches", () => {
    expect(groupFor("/srv/other-repo", cfg)).toBe("other-repo");
  });

  it("ignores a malformed rule rather than failing the index", () => {
    const broken: Config = { ...defaultConfig, groups: [{ label: "x", match: "([unclosed" }] };
    expect(groupFor("/srv/other-repo", broken)).toBe("other-repo");
  });

  it("handles a missing cwd", () => {
    expect(groupFor(null, cfg)).toBe("unknown");
  });
});
