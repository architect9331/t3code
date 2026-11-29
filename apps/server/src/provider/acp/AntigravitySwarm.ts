// @effect-diagnostics nodeBuiltinImport:off -- reads local Antigravity swarm records read-only.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import type {
  OrchestrationV2AntigravitySwarmMember,
  OrchestrationV2AntigravitySwarmMemberState,
  OrchestrationV2AntigravitySwarmPlan,
  OrchestrationV2AntigravitySwarmPlanGroup,
  OrchestrationV2AntigravitySwarmPost,
  OrchestrationV2AntigravitySwarmScreenshot,
  OrchestrationV2AntigravitySwarmSnapshot,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";

import { antigravityManagedPath, antigravityProfileRoot } from "./AntigravityProfilePaths.ts";

const NATIVE_ID = /^[A-Za-z0-9-]{1,64}$/;
const MAX_JSON_FILE_BYTES = 2 * 1024 * 1024;
const BOARD_TAIL_BYTES = 1_536 * 1024;
const MAX_BOARD_POSTS = 300;
const POST_TEXT_CAP = 16_000;

class AntigravitySwarmReadError extends Schema.TaggedError<AntigravitySwarmReadError>()(
  "AntigravitySwarmReadError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Could not read Antigravity swarm records.";
  }
}

const decodeSwarmMeta = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      swarm_id: Schema.optional(Schema.String),
      created_at: Schema.optional(Schema.String),
    }),
  ),
);

const decodeMembersFile = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      title: Schema.optional(Schema.String),
      members: Schema.optional(
        Schema.Record(
          Schema.String,
          Schema.Struct({
            conversation_id: Schema.optional(Schema.String),
            role: Schema.optional(Schema.String),
            desired_state: Schema.optional(Schema.String),
            desired_model: Schema.optional(Schema.String),
            applied_model: Schema.optional(Schema.String),
            model: Schema.optional(Schema.String),
            workspace_mode: Schema.optional(Schema.String),
            phase: Schema.optional(Schema.String),
            wake_mode: Schema.optional(Schema.String),
            wait_since: Schema.optional(Schema.Number),
            last_read_seq: Schema.optional(Schema.Number),
            killed: Schema.optional(Schema.Boolean),
          }),
        ),
      ),
    }),
  ),
);

const decodeBoardLine = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      seq: Schema.optional(Schema.Number),
      agent: Schema.optional(Schema.String),
      channel: Schema.optional(Schema.String),
      time: Schema.optional(Schema.String),
      timestamp: Schema.optional(Schema.String),
      created_at: Schema.optional(Schema.String),
      text: Schema.optional(Schema.String),
    }),
  ),
);

const decodeUnknownJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

const MEMBER_STATE_ORDER: Record<OrchestrationV2AntigravitySwarmMemberState, number> = {
  working: 0,
  waiting: 1,
  stopped: 2,
  killed: 3,
};

function deriveMemberState(member: {
  readonly killed?: boolean | undefined;
  readonly desired_state?: string | undefined;
  readonly phase?: string | undefined;
  readonly wake_mode?: string | undefined;
}): OrchestrationV2AntigravitySwarmMemberState {
  if (member.killed === true || member.desired_state === "KILLED" || member.phase === "KILLED") {
    return "killed";
  }
  if (member.desired_state === "STOPPED" || member.phase === "STOPPED") {
    return "stopped";
  }
  if (member.wake_mode === "mentions" || member.wake_mode === "anything") {
    return "waiting";
  }
  return "working";
}

function toNonNegativeInt(value: number | undefined): number | null {
  if (value === undefined || !Number.isFinite(value) || value < 0) return null;
  return Math.trunc(value);
}

function capText(value: string, limit: number): string {
  return value.length <= limit ? value : `${value.slice(0, limit)}…`;
}

function extractMentions(text: string): ReadonlyArray<string> {
  const seen = new Set<string>();
  const matches = text.matchAll(/(?:^|[\s([{"'`])@([a-z0-9][a-z0-9_-]{0,23})\b/gi);
  for (const match of matches) {
    const name = match[1]?.toLowerCase();
    if (name) seen.add(name);
  }
  return [...seen];
}

function extractScreenshots(
  text: string,
  seq: number,
  agent: string,
  time: string | null,
): ReadonlyArray<OrchestrationV2AntigravitySwarmScreenshot> {
  const out: Array<OrchestrationV2AntigravitySwarmScreenshot> = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const match = /^\s*Screenshot:\s*([^|\r\n]+?)\s*(?:\|\s*(.+?))?\s*$/i.exec(rawLine);
    if (!match) continue;
    const filePath = match[1]?.trim();
    if (!filePath) continue;
    out.push({
      seq,
      agent,
      path: filePath,
      caption: match[2]?.trim() ?? "",
      time,
    });
  }
  return out;
}

function parsePlanJson(raw: string): OrchestrationV2AntigravitySwarmPlan | null {
  const decoded = Option.getOrUndefined(decodeUnknownJson(raw));
  if (!Predicate.isObject(decoded)) return null;

  let title: string | null =
    typeof decoded.title === "string" && decoded.title.trim().length > 0
      ? decoded.title.trim()
      : null;
  let goalLine: string | null = null;

  if (typeof decoded.goal === "string" && decoded.goal.trim().length > 0) {
    goalLine = decoded.goal.trim();
  } else if (Predicate.isObject(decoded.goal)) {
    if (typeof decoded.goal.title === "string" && decoded.goal.title.trim().length > 0) {
      title = decoded.goal.title.trim();
    }
    if (typeof decoded.goal.line === "string" && decoded.goal.line.trim().length > 0) {
      goalLine = decoded.goal.line.trim();
    }
  }

  const groups: Array<OrchestrationV2AntigravitySwarmPlanGroup> = [];

  // Format A: swarm_pane standard `{ goal: { title, line }, tasks: Record<string, string>, threads: [...] }`
  const taskMap = Predicate.isObject(decoded.tasks) ? decoded.tasks : null;
  if (Array.isArray(decoded.threads)) {
    const assigned = new Set<string>();
    for (let i = 0; i < decoded.threads.length; i += 1) {
      const thread = decoded.threads[i];
      if (!Predicate.isObject(thread)) continue;
      const groupTitle =
        typeof thread.title === "string" && thread.title.trim().length > 0
          ? thread.title.trim()
          : `Group ${i + 1}`;
      const groupId =
        typeof thread.id === "string" && thread.id.trim().length > 0
          ? thread.id.trim()
          : `thread-${i + 1}`;
      const groupGoal =
        typeof thread.goal === "string" && thread.goal.trim().length > 0
          ? thread.goal.trim()
          : null;
      const tasks: Array<{ title: string; owner: string | null; status: string | null }> = [];
      if (Array.isArray(thread.tasks)) {
        for (const item of thread.tasks) {
          if (typeof item === "string" && item.trim().length > 0) {
            const owner = item.trim();
            assigned.add(owner);
            const description =
              taskMap !== null && typeof taskMap[owner] === "string"
                ? taskMap[owner].trim()
                : owner;
            tasks.push({ title: description || owner, owner, status: null });
          }
        }
      }
      groups.push({ id: groupId, title: groupTitle, goal: groupGoal, tasks });
    }
    if (taskMap !== null) {
      const unassigned = Object.entries(taskMap)
        .filter(([owner, desc]) => !assigned.has(owner) && typeof desc === "string")
        .map(([owner, desc]) => ({
          title: (desc as string).trim() || owner,
          owner,
          status: null,
        }));
      if (unassigned.length > 0) {
        groups.push({ id: "other", title: "Other tasks", goal: null, tasks: unassigned });
      }
    }
  }

  // Format B: grouped milestone plan `{ title, goal: string, groups: [{ name, tasks: [{ title, owner?, status? }] }] }`
  if (groups.length === 0 && Array.isArray(decoded.groups)) {
    for (let i = 0; i < decoded.groups.length; i += 1) {
      const group = decoded.groups[i];
      if (!Predicate.isObject(group)) continue;
      const groupTitle =
        typeof group.name === "string" && group.name.trim().length > 0
          ? group.name.trim()
          : typeof group.title === "string" && group.title.trim().length > 0
            ? group.title.trim()
            : `Group ${i + 1}`;
      const groupGoal =
        typeof group.goal === "string" && group.goal.trim().length > 0 ? group.goal.trim() : null;
      const tasks: Array<{ title: string; owner: string | null; status: string | null }> = [];
      if (Array.isArray(group.tasks)) {
        for (const item of group.tasks) {
          if (typeof item === "string" && item.trim().length > 0) {
            tasks.push({ title: item.trim(), owner: null, status: null });
          } else if (Predicate.isObject(item) && typeof item.title === "string") {
            tasks.push({
              title: item.title.trim(),
              owner:
                typeof item.owner === "string" && item.owner.trim().length > 0
                  ? item.owner.trim()
                  : null,
              status:
                typeof item.status === "string" && item.status.trim().length > 0
                  ? item.status.trim()
                  : null,
            });
          }
        }
      }
      groups.push({ id: `group-${i + 1}`, title: groupTitle, goal: groupGoal, tasks });
    }
  }

  // Format C: flat tasks map only
  if (groups.length === 0 && taskMap !== null) {
    const tasks = Object.entries(taskMap)
      .filter(([, desc]) => typeof desc === "string")
      .map(([owner, desc]) => ({
        title: (desc as string).trim() || owner,
        owner,
        status: null,
      }));
    if (tasks.length > 0) {
      groups.push({ id: "tasks", title: "Tasks", goal: null, tasks });
    }
  }

  if (title === null && goalLine === null && groups.length === 0) return null;
  return { title, goalLine, groups };
}

async function readRegularFileUtf8(
  dirPath: string,
  fileName: string,
  maxBytes: number,
): Promise<string | undefined> {
  const filePath = NodePath.join(dirPath, fileName);
  const info = await NodeFSP.lstat(filePath).catch(() => undefined);
  if (info === undefined || info.isSymbolicLink() || !info.isFile() || info.size > maxBytes) {
    return undefined;
  }
  return NodeFSP.readFile(filePath, "utf8").catch(() => undefined);
}

async function readBoardTail(dirPath: string): Promise<{
  readonly posts: ReadonlyArray<OrchestrationV2AntigravitySwarmPost>;
  readonly totalPosts: number;
  readonly truncatedPosts: boolean;
  readonly channels: ReadonlyArray<string>;
  readonly screenshots: ReadonlyArray<OrchestrationV2AntigravitySwarmScreenshot>;
}> {
  const empty = {
    posts: [],
    totalPosts: 0,
    truncatedPosts: false,
    channels: ["main"],
    screenshots: [],
  };
  const filePath = NodePath.join(dirPath, "board.jsonl");
  const info = await NodeFSP.lstat(filePath).catch(() => undefined);
  if (info === undefined || info.isSymbolicLink() || !info.isFile() || info.size === 0) {
    return empty;
  }
  const handle = await NodeFSP.open(
    filePath,
    NodeFS.constants.O_RDONLY | (NodeFS.constants.O_NOFOLLOW ?? 0),
  ).catch(() => undefined);
  if (handle === undefined) return empty;
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size === 0) return empty;
    const tailStart = Math.max(0, stat.size - BOARD_TAIL_BYTES);
    const readStart = Math.max(0, tailStart - 1);
    const buffer = Buffer.alloc(stat.size - readStart);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, readStart);
    const bytes = buffer.subarray(0, bytesRead);
    let lineStart = 0;
    if (tailStart > 0) {
      const nl = bytes.indexOf(0x0a);
      if (nl === -1) return { ...empty, truncatedPosts: true };
      lineStart = nl + 1;
    }
    const rawText = bytes.toString("utf8", lineStart);
    const parsed: Array<OrchestrationV2AntigravitySwarmPost> = [];
    const screenshots: Array<OrchestrationV2AntigravitySwarmScreenshot> = [];
    const channelSet = new Set<string>(["main"]);

    for (const line of rawText.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const decoded = Option.getOrUndefined(decodeBoardLine(trimmed));
      if (decoded === undefined) continue;
      const seq = toNonNegativeInt(decoded.seq) ?? parsed.length + 1;
      const agent = decoded.agent?.trim() || "unknown";
      const channel = decoded.channel?.trim() || "main";
      const time = (decoded.time ?? decoded.timestamp ?? decoded.created_at)?.trim() || null;
      const text = decoded.text ?? "";
      channelSet.add(channel);
      screenshots.push(...extractScreenshots(text, seq, agent, time));
      parsed.push({
        seq,
        agent,
        channel,
        time,
        text: capText(text, POST_TEXT_CAP),
        mentions: extractMentions(text),
      });
    }

    const totalPosts = parsed.length;
    const truncatedByCount = parsed.length > MAX_BOARD_POSTS;
    const posts = truncatedByCount ? parsed.slice(-MAX_BOARD_POSTS) : parsed;
    const channels = [
      "main",
      ...[...channelSet].filter((name) => name !== "main").sort((a, b) => a.localeCompare(b)),
    ];
    return {
      posts,
      totalPosts,
      truncatedPosts: tailStart > 0 || truncatedByCount,
      channels,
      screenshots,
    };
  } finally {
    await handle.close();
  }
}

export const readAntigravitySwarm = Effect.fn("readAntigravitySwarm")(function* (input: {
  readonly profileDirectory: string;
  readonly rootSessionId: string;
  readonly parentThreadId: ThreadId;
  readonly childThreadByConversationId: ReadonlyMap<string, ThreadId>;
}): Effect.fn.Return<OrchestrationV2AntigravitySwarmSnapshot | null> {
  if (!NATIVE_ID.test(input.rootSessionId)) return null;
  const read = async (): Promise<OrchestrationV2AntigravitySwarmSnapshot | null> => {
    const profileRoot = await antigravityProfileRoot(input.profileDirectory);
    if (profileRoot === undefined) return null;
    const swarmDir = await antigravityManagedPath(
      profileRoot,
      ["antigravity-acp", "brain", input.rootSessionId, ".system_generated", "swarm"],
      "directory",
    );
    if (swarmDir === undefined) return null;

    const [swarmRaw, membersRaw, planRaw, board] = await Promise.all([
      readRegularFileUtf8(swarmDir.path, "swarm.json", MAX_JSON_FILE_BYTES),
      readRegularFileUtf8(swarmDir.path, "members.json", MAX_JSON_FILE_BYTES),
      readRegularFileUtf8(swarmDir.path, "plan.json", MAX_JSON_FILE_BYTES),
      readBoardTail(swarmDir.path),
    ]);

    const swarmMeta =
      swarmRaw === undefined ? undefined : Option.getOrUndefined(decodeSwarmMeta(swarmRaw));
    const membersFile =
      membersRaw === undefined ? undefined : Option.getOrUndefined(decodeMembersFile(membersRaw));
    const plan = planRaw === undefined ? null : parsePlanJson(planRaw);

    if (
      swarmMeta === undefined &&
      membersFile === undefined &&
      plan === null &&
      board.posts.length === 0
    ) {
      return null;
    }

    const members: Array<OrchestrationV2AntigravitySwarmMember> = Object.entries(
      membersFile?.members ?? {},
    )
      .map(([name, member]) => {
        const conversationId =
          member.conversation_id !== undefined && NATIVE_ID.test(member.conversation_id)
            ? member.conversation_id
            : null;
        const role = member.role?.trim() || "worker";
        const model =
          member.applied_model?.trim() ||
          member.model?.trim() ||
          member.desired_model?.trim() ||
          null;
        return {
          name,
          conversationId,
          role,
          model,
          state: deriveMemberState(member),
          workspaceMode: member.workspace_mode?.trim() || null,
          lastReadSeq: toNonNegativeInt(member.last_read_seq),
          waitSince: toNonNegativeInt(member.wait_since),
          childThreadId:
            conversationId !== null && role !== "coordinator"
              ? (input.childThreadByConversationId.get(conversationId) ?? null)
              : null,
        };
      })
      .sort((left, right) => {
        const leftCoord = left.role === "coordinator" ? 0 : 1;
        const rightCoord = right.role === "coordinator" ? 0 : 1;
        return (
          leftCoord - rightCoord ||
          MEMBER_STATE_ORDER[left.state] - MEMBER_STATE_ORDER[right.state] ||
          left.name.localeCompare(right.name, undefined, { numeric: true })
        );
      });

    return {
      swarmId: swarmMeta?.swarm_id?.trim() || input.rootSessionId,
      title: membersFile?.title?.trim() || plan?.title || null,
      createdAt: swarmMeta?.created_at?.trim() || null,
      parentThreadId: input.parentThreadId,
      members,
      plan,
      posts: board.posts,
      totalPosts: board.totalPosts,
      truncatedPosts: board.truncatedPosts,
      channels: board.channels,
      screenshots: board.screenshots,
    };
  };

  return yield* Effect.tryPromise({
    try: read,
    catch: (cause) => new AntigravitySwarmReadError({ cause }),
  }).pipe(Effect.orElseSucceed(() => null));
});
