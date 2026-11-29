import {
  isProviderNativeSubagentThread,
  OrchestrationV2GetAntigravitySwarmError,
  type OrchestrationV2GetAntigravitySwarmInput,
  type OrchestrationV2GetAntigravitySwarmResult,
  OrchestrationV2GetNativeChildWorkError,
  type OrchestrationV2GetNativeChildWorkInput,
  type OrchestrationV2GetNativeChildWorkResult,
  type ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import {
  readAntigravityChildWork,
  readAntigravityDetachedConversationByTaskId,
} from "../provider/acp/AntigravityChildWork.ts";
import { readAntigravitySwarm } from "../provider/acp/AntigravitySwarm.ts";
import { resolveAntigravityInstanceDirectories } from "../provider/antigravityAuthSupport.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";

/** Reads what a provider-native subagent's children did, on demand. Other providers stream real child sessions. */
export class NativeChildWorkQuery extends Context.Service<
  NativeChildWorkQuery,
  {
    readonly getNativeChildWork: (
      input: OrchestrationV2GetNativeChildWorkInput,
    ) => Effect.Effect<
      OrchestrationV2GetNativeChildWorkResult,
      OrchestrationV2GetNativeChildWorkError
    >;
    readonly getAntigravitySwarm: (
      input: OrchestrationV2GetAntigravitySwarmInput,
    ) => Effect.Effect<
      OrchestrationV2GetAntigravitySwarmResult,
      OrchestrationV2GetAntigravitySwarmError
    >;
  }
>()("t3/orchestration-v2/NativeChildWorkQuery") {}

const NO_CHILDREN: OrchestrationV2GetNativeChildWorkResult = { children: [] };
const NO_SWARM: OrchestrationV2GetAntigravitySwarmResult = { swarm: null };

const make = Effect.gen(function* () {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const digest = yield* Digest.Digest;
  const path = yield* Path.Path;

  const getNativeChildWork = Effect.fn("NativeChildWorkQuery.getNativeChildWork")(
    function* (input: OrchestrationV2GetNativeChildWorkInput) {
      const { thread } = yield* threads.getThreadRecords(input.threadId, []);
      const parentThreadId = thread.lineage.parentThreadId;
      if (
        !isProviderNativeSubagentThread(thread) ||
        parentThreadId === null ||
        thread.forkedFrom?.type !== "node"
      ) {
        return NO_CHILDREN;
      }
      const subagentId = thread.forkedFrom.nodeId;
      const { subagents } = yield* threads.getThreadRecords(parentThreadId, ["subagents"]);
      const subagent = subagents.find(
        (candidate) => candidate.id === subagentId && candidate.childThreadId === thread.id,
      );
      const nativeTaskId = subagent?.nativeTaskRef?.nativeId;
      if (
        subagent?.driver !== "antigravity" ||
        subagent.origin !== "provider_native" ||
        subagent.runId === null ||
        !nativeTaskId
      ) {
        return NO_CHILDREN;
      }
      const others = subagents.filter(
        (candidate) =>
          candidate.id !== subagent.id &&
          candidate.driver === "antigravity" &&
          candidate.origin === "provider_native" &&
          candidate.providerInstanceId === subagent.providerInstanceId,
      );
      const { runs, providerThreads } = yield* threads.getThreadRecords(
        parentThreadId,
        ["runs", "providerThreads"],
        { runIds: [subagent.runId, ...others.flatMap((other) => other.runId ?? [])] },
      );
      const { attempts } = yield* threads.getThreadRecords(parentThreadId, ["attempts"], {
        attemptIds: runs.flatMap((run) => run.activeAttemptId ?? []),
      });
      const providerThreadOf = (runId: string | null) => {
        const providerThreadId = runs.find((run) => run.id === runId)?.providerThreadId;
        return providerThreads.find((candidate) => candidate.id === providerThreadId);
      };
      // Rollback moves the provider thread to a fresh session; a batch's records stay where it ran.
      const sessionOf = (runId: string | null) => {
        const attemptId = runs.find((run) => run.id === runId)?.activeAttemptId;
        return (
          attempts.find((attempt) => attempt.id === attemptId)?.nativeThreadId ??
          providerThreadOf(runId)?.nativeThreadRef?.nativeId
        );
      };
      const providerThread = providerThreadOf(subagent.runId);
      const rootSessionId = sessionOf(subagent.runId);
      if (!rootSessionId || providerThread?.providerInstanceId !== subagent.providerInstanceId) {
        return NO_CHILDREN;
      }
      const directories = yield* resolveAntigravityInstanceDirectories(
        stateDir,
        subagent.providerInstanceId,
      ).pipe(Effect.provideService(Digest.Digest, digest), Effect.provideService(Path.Path, path));
      const children = yield* readAntigravityChildWork({
        profileDirectory: directories.profile,
        rootSessionId,
        nativeTaskId,
        launch: { title: subagent.title, prompt: subagent.prompt },
        // Only batches from the same agent session can share its records.
        siblings: others.flatMap((other) => {
          const id = other.nativeTaskRef?.nativeId;
          return id && sessionOf(other.runId) === rootSessionId
            ? [{ nativeTaskId: id, title: other.title, prompt: other.prompt }]
            : [];
        }),
      });
      return { children };
    },
    (effect, input) =>
      effect.pipe(
        Effect.mapError(
          (cause) =>
            new OrchestrationV2GetNativeChildWorkError({ threadId: input.threadId, cause }),
        ),
      ),
  );

  const getAntigravitySwarm = Effect.fn("NativeChildWorkQuery.getAntigravitySwarm")(
    function* (input: OrchestrationV2GetAntigravitySwarmInput) {
      const { thread } = yield* threads.getThreadRecords(input.threadId, []);
      const targetThreadId =
        isProviderNativeSubagentThread(thread) && thread.lineage.parentThreadId !== null
          ? thread.lineage.parentThreadId
          : thread.id;
      const { providerThreads, subagents, runs } = yield* threads.getThreadRecords(targetThreadId, [
        "providerThreads",
        "subagents",
        "runs",
      ]);
      const antigravityThreads = providerThreads.filter(
        (candidate) => candidate.driver === "antigravity",
      );
      if (antigravityThreads.length === 0) return NO_SWARM;

      const latestRun = [...runs]
        .filter((run) =>
          antigravityThreads.some((candidate) => candidate.id === run.providerThreadId),
        )
        .sort((left, right) => right.ordinal - left.ordinal)[0];
      const primaryProviderThread =
        (latestRun === undefined
          ? undefined
          : antigravityThreads.find((candidate) => candidate.id === latestRun.providerThreadId)) ??
        antigravityThreads.at(-1);
      if (primaryProviderThread === undefined) return NO_SWARM;

      let rootSessionId = primaryProviderThread.nativeThreadRef?.nativeId ?? null;
      if (rootSessionId === null && latestRun?.activeAttemptId) {
        const { attempts } = yield* threads.getThreadRecords(targetThreadId, ["attempts"], {
          attemptIds: [latestRun.activeAttemptId],
        });
        rootSessionId = attempts[0]?.nativeThreadId ?? null;
      }
      if (!rootSessionId) return NO_SWARM;

      const directories = yield* resolveAntigravityInstanceDirectories(
        stateDir,
        primaryProviderThread.providerInstanceId,
      ).pipe(Effect.provideService(Digest.Digest, digest), Effect.provideService(Path.Path, path));

      const childThreadByConversationId = new Map<string, ThreadId>();
      const detachedByTaskId = yield* readAntigravityDetachedConversationByTaskId({
        profileDirectory: directories.profile,
        rootSessionId,
      });
      for (const subagent of subagents) {
        if (
          subagent.driver !== "antigravity" ||
          subagent.origin !== "provider_native" ||
          subagent.childThreadId === null
        ) {
          continue;
        }
        const nativeId = subagent.nativeTaskRef?.nativeId;
        if (!nativeId) continue;
        if (nativeId.startsWith("swarm:")) {
          childThreadByConversationId.set(nativeId.slice(6), subagent.childThreadId);
        }
        const matchedChildren = detachedByTaskId.get(nativeId);
        if (matchedChildren !== undefined) {
          for (const conversationId of matchedChildren) {
            if (!childThreadByConversationId.has(conversationId)) {
              childThreadByConversationId.set(conversationId, subagent.childThreadId);
            }
          }
        }
      }

      const swarm = yield* readAntigravitySwarm({
        profileDirectory: directories.profile,
        rootSessionId,
        parentThreadId: targetThreadId,
        childThreadByConversationId,
      });
      return { swarm };
    },
    (effect, input) =>
      effect.pipe(
        Effect.mapError(
          (cause) =>
            new OrchestrationV2GetAntigravitySwarmError({ threadId: input.threadId, cause }),
        ),
      ),
  );

  return NativeChildWorkQuery.of({ getNativeChildWork, getAntigravitySwarm });
});

export const layer = Layer.effect(NativeChildWorkQuery, make);
