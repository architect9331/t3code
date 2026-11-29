import { ThreadId } from "@t3tools/contracts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { readAntigravitySwarm } from "./AntigravitySwarm.ts";

const ROOT = "7a155a96-bb2d-49e5-a890-42a5a1258291";
const WORKER_A = "b054810d-0d1d-458b-a6d3-b59311859caf";
const WORKER_B = "de587cb9-f476-4c42-9bba-1beeff2abccb";

it.layer(NodeServices.layer)("readAntigravitySwarm", (it) => {
  describe("swarm snapshot reader", () => {
    it.effect(
      "reads swarm metadata, members, standard plan.json, board posts, and screenshots",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const profile = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-swarm-" });
          const writeFile = (segments: ReadonlyArray<string>, body: string) => {
            const file = path.join(profile, "antigravity-acp", "brain", ...segments);
            return fs
              .makeDirectory(path.dirname(file), { recursive: true })
              .pipe(Effect.andThen(fs.writeFileString(file, body)));
          };

          yield* writeFile(
            [ROOT, ".system_generated", "swarm", "swarm.json"],
            JSON.stringify({
              version: 1,
              backend: "local",
              swarm_id: ROOT,
              created_at: "2026-11-27T10:38:32Z",
            }),
          );
          yield* writeFile(
            [ROOT, ".system_generated", "swarm", "members.json"],
            JSON.stringify({
              title: "Audit & Fix Swarm",
              members: {
                coordinator: {
                  conversation_id: ROOT,
                  role: "coordinator",
                  desired_state: "RUNNING",
                  applied_model: "gemini-4-neon-high",
                  workspace_mode: "inherit",
                  phase: "RUNNING",
                  wake_mode: "mentions",
                  last_read_seq: 2,
                  killed: false,
                },
                auditor: {
                  conversation_id: WORKER_A,
                  role: "worker",
                  desired_state: "RUNNING",
                  applied_model: "claude-sonnet-5-5-high",
                  workspace_mode: "inherit",
                  phase: "RUNNING",
                  wake_mode: "working",
                  last_read_seq: 2,
                  killed: false,
                },
                retired: {
                  conversation_id: WORKER_B,
                  role: "worker",
                  desired_state: "KILLED",
                  model: "gemini-4-argon-high",
                  phase: "KILLED",
                  wake_mode: "working",
                  killed: true,
                },
              },
            }),
          );
          yield* writeFile(
            [ROOT, ".system_generated", "swarm", "plan.json"],
            JSON.stringify({
              goal: {
                title: "Ship Swarm Panel",
                line: "Expose overview, roster, and board in T3.",
              },
              tasks: { auditor: "Verify board and roster parsing" },
              threads: [
                {
                  id: "t-core",
                  title: "Core Reader",
                  goal: "Read swarm files cleanly",
                  tasks: ["auditor"],
                },
              ],
            }),
          );
          yield* writeFile(
            [ROOT, ".system_generated", "swarm", "board.jsonl"],
            [
              JSON.stringify({
                seq: 1,
                agent: "coordinator",
                time: "2026-11-27T10:39:00Z",
                text: "@auditor Please verify the layout.",
              }),
              JSON.stringify({
                seq: 2,
                agent: "auditor",
                channel: "ui",
                time: "2026-11-27T10:40:00Z",
                text: "Done @coordinator!\nScreenshot: C:\\shots\\panel.png | Swarm panel overview",
              }),
            ].join("\n") + "\n",
          );

          const parentThreadId = ThreadId.make("parent-thread");
          const workerAThreadId = ThreadId.make("thread:subagent:auditor");
          const snapshot = yield* readAntigravitySwarm({
            profileDirectory: profile,
            rootSessionId: ROOT,
            parentThreadId,
            childThreadByConversationId: new Map([[WORKER_A, workerAThreadId]]),
          });

          expect(snapshot).not.toBeNull();
          expect(snapshot?.title).toBe("Audit & Fix Swarm");
          expect(snapshot?.members.map((m) => [m.name, m.state, m.childThreadId])).toEqual([
            ["coordinator", "waiting", null],
            ["auditor", "working", workerAThreadId],
            ["retired", "killed", null],
          ]);
          expect(snapshot?.plan).toEqual({
            title: "Ship Swarm Panel",
            goalLine: "Expose overview, roster, and board in T3.",
            groups: [
              {
                id: "t-core",
                title: "Core Reader",
                goal: "Read swarm files cleanly",
                tasks: [
                  { title: "Verify board and roster parsing", owner: "auditor", status: null },
                ],
              },
            ],
          });
          expect(snapshot?.channels).toEqual(["main", "ui"]);
          expect(snapshot?.posts.map((p) => [p.seq, p.agent, p.channel, p.mentions])).toEqual([
            [1, "coordinator", "main", ["auditor"]],
            [2, "auditor", "ui", ["coordinator"]],
          ]);
          expect(snapshot?.screenshots).toEqual([
            {
              seq: 2,
              agent: "auditor",
              path: "C:\\shots\\panel.png",
              caption: "Swarm panel overview",
              time: "2026-11-27T10:40:00Z",
            },
          ]);
        }),
    );

    it.effect(
      "reads grouped milestone plan.json format and returns null when no swarm exists",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const profile = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-swarm-groups-" });

          const missing = yield* readAntigravitySwarm({
            profileDirectory: profile,
            rootSessionId: ROOT,
            parentThreadId: ThreadId.make("parent-thread"),
            childThreadByConversationId: new Map(),
          });
          expect(missing).toBeNull();

          const planFile = path.join(
            profile,
            "antigravity-acp",
            "brain",
            ROOT,
            ".system_generated",
            "swarm",
            "plan.json",
          );
          yield* fs.makeDirectory(path.dirname(planFile), { recursive: true });
          yield* fs.writeFileString(
            planFile,
            JSON.stringify({
              title: "Production Hub",
              goal: "Run parallel batch",
              groups: [
                {
                  name: "Wave 1",
                  tasks: [{ title: "Render A", owner: "render-ops", status: "done" }],
                },
              ],
            }),
          );

          const snapshot = yield* readAntigravitySwarm({
            profileDirectory: profile,
            rootSessionId: ROOT,
            parentThreadId: ThreadId.make("parent-thread"),
            childThreadByConversationId: new Map(),
          });
          expect(snapshot?.title).toBe("Production Hub");
          expect(snapshot?.plan).toEqual({
            title: "Production Hub",
            goalLine: "Run parallel batch",
            groups: [
              {
                id: "group-1",
                title: "Wave 1",
                goal: null,
                tasks: [{ title: "Render A", owner: "render-ops", status: "done" }],
              },
            ],
          });
        }),
    );
  });
});
