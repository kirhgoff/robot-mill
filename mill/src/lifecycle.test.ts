import { beforeEach, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Notifier } from "./notifier";
import { openStore, type AgentType } from "./store";
import { createTasks } from "./tasks";
import { FakeTmux } from "./tmux.fake";
import type { Tracker } from "./tracker";
import { createGit } from "./worktree";

const prUrl = "https://github.com/kirhgoff/widgets/pull/1";

let root: string;
let tmux: FakeTmux;
let commands: string[][];
let failMoves: number;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "mill-"));
  tmux = new FakeTmux();
  commands = [];
  failMoves = 0;
});

function farm(pool: AgentType[] = ["claude", "codex"]) {
  const notifier: Notifier = { send: async () => 1, ask: async () => 1 };
  let tickets = 0;
  const tracker: Tracker = {
    create: async () => ({ id: `KIR-${++tickets}`, url: `https://linear.app/KIR-${tickets}` }),
    move: async () => {
      if (failMoves-- > 0) throw new Error("linear down");
    },
    comment: async () => {},
  };
  return createTasks({
    store: openStore(":memory:"),
    tmux,
    git: createGit(join(root, "projects"), async (argv) => {
      commands.push(argv);
      return { code: 0, stdout: "" };
    }),
    tracker,
    notifier,
    pool,
    sessionsDir: join(root, "sessions"),
    baseUrl: () => "http://127.0.0.1:1",
    hookCommand: ["mill-hook"],
    checkRepo: async () => {},
    postReview: async () => {},
  });
}

const submit = (tasks: ReturnType<typeof farm>) => tasks.submit({ title: "Widget", description: "", linear_project: "p" });

test("a rejected tick does not stop later ticks", async () => {
  const tasks = farm(["claude"]);
  const realStart = tmux.start.bind(tmux);
  tmux.start = async () => {
    throw new Error("no tmux");
  };
  failMoves = 1;
  await expect(submit(tasks)).rejects.toThrow("linear down");
  tmux.start = realStart;
  await tasks.queueIssue({ identifier: "KIR-9", title: "Next", description: "", project: "p", labels: [], url: "u", state: "Agent Queue" });
  expect(tasks.get("t2")?.state).toBe("running");
});

async function openBuild(tasks: ReturnType<typeof farm>) {
  await submit(tasks);
  await tasks.complete(tasks.get("t1")!, { pr_url: prUrl });
  return tasks.get("t1")!;
}

test("a question about a build whose PR is open leaves it pr_open", async () => {
  const tasks = farm();
  const build = await openBuild(tasks);
  await tasks.ask(build, "which branch?");
  expect(tasks.get("t1")?.state).toBe("pr_open");
});

test("completing a build twice is refused and queues one review", async () => {
  const tasks = farm();
  const build = await openBuild(tasks);
  await expect(tasks.complete(build, { pr_url: prUrl })).rejects.toThrow("not in progress");
  expect(tasks.list().filter((task) => task.kind === "review")).toHaveLength(1);
});

async function runningReview(tasks: ReturnType<typeof farm>) {
  await openBuild(tasks);
  const review = tasks.get("t2")!;
  await tasks.prepareWorktree(review, "widgets");
  commands.length = 0;
  return tasks.get("t2")!;
}

test("a failed review removes its worktree and kills its session", async () => {
  const tasks = farm();
  const review = await runningReview(tasks);
  await tasks.complete(review, { failure: "broke" });
  expect(commands.map((argv) => argv.slice(0, 3).join(" "))).toContain("git worktree remove");
  expect(tmux.sessions.has("mill-t2")).toBe(false);
});

test("a stopped review removes its worktree", async () => {
  const tasks = farm();
  const review = await runningReview(tasks);
  await tasks.stop(review);
  expect(commands.map((argv) => argv.slice(0, 3).join(" "))).toContain("git worktree remove");
});

const issue = { identifier: "KIR-1", title: "Widget", description: "", project: "p", labels: [], url: "u", state: "Agent Queue" };

test("a ticket whose build failed can be queued again", async () => {
  const tasks = farm();
  await submit(tasks);
  await tasks.complete(tasks.get("t1")!, { failure: "broke" });
  expect(await tasks.queueIssue(issue)).toBe(true);
  expect(tasks.list().filter((task) => task.kind === "build")).toHaveLength(2);
});

test("a ticket whose build has an open PR is not queued again", async () => {
  const tasks = farm();
  await openBuild(tasks);
  expect(await tasks.queueIssue(issue)).toBe(false);
  expect(tasks.list().filter((task) => task.kind === "build")).toHaveLength(1);
});
