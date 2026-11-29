import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type {
  EnvironmentId,
  OrchestrationV2AntigravitySwarmMember,
  OrchestrationV2AntigravitySwarmMemberState,
  OrchestrationV2AntigravitySwarmPost,
  OrchestrationV2AntigravitySwarmSnapshot,
  OrchestrationV2GetAntigravitySwarmResult,
  ScopedThreadRef,
} from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";
import {
  ArrowDownUp,
  CheckCircle2,
  Circle,
  CircleDot,
  ExternalLink,
  Hash,
  Image as ImageIcon,
  Layers,
  MessageSquare,
  RefreshCw,
  Search,
  Users,
} from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";

import { cn } from "../../lib/utils";
import { useRightPanelStore } from "../../rightPanelStore";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentQuery } from "../../state/query";
import ChatMarkdown from "../ChatMarkdown";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

type SwarmTab = "overview" | "board" | "members";

const STATE_STYLE: Record<
  OrchestrationV2AntigravitySwarmMemberState,
  { dotClass: string; badgeClass: string }
> = {
  working: {
    dotClass: "bg-success animate-pulse",
    badgeClass: "border-success/30 bg-success/10 text-success-foreground",
  },
  waiting: {
    dotClass: "bg-warning",
    badgeClass: "border-warning/30 bg-warning-surface text-warning-foreground",
  },
  stopped: {
    dotClass: "bg-muted-foreground/60",
    badgeClass: "border-border bg-muted/40 text-muted-foreground",
  },
  killed: {
    dotClass: "bg-muted-foreground/40",
    badgeClass: "border-border/60 bg-muted/30 text-muted-foreground/80",
  },
};

const AGENT_ACCENTS = [
  "text-info-foreground bg-info/10 border-info/25",
  "text-guest-foreground bg-guest-surface border-guest/25",
  "text-success-foreground bg-success/10 border-success/25",
  "text-warning-foreground bg-warning-surface border-warning/25",
  "text-update-foreground bg-update/10 border-update/25",
];

function agentAccent(agent: string): string {
  if (agent === "coordinator") {
    return "text-primary bg-primary/10 border-primary/25";
  }
  let hash = 0;
  for (let i = 0; i < agent.length; i += 1) {
    hash = (hash * 31 + agent.charCodeAt(i)) | 0;
  }
  return AGENT_ACCENTS[Math.abs(hash) % AGENT_ACCENTS.length]!;
}

function formatPostTime(value: string | null): string | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) return value;
  return new Date(parsed).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function StateLabel({ state }: { readonly state: OrchestrationV2AntigravitySwarmMemberState }) {
  switch (state) {
    case "working":
      return <T>Working</T>;
    case "waiting":
      return <T>Waiting</T>;
    case "stopped":
      return <T>Stopped</T>;
    case "killed":
      return <T>Killed</T>;
  }
}

function TaskStatusIcon({ status }: { readonly status: string | null }) {
  const normalized = status?.toLowerCase() ?? "";
  if (normalized === "done" || normalized === "completed") {
    return <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-success" />;
  }
  if (normalized === "in_progress" || normalized === "running" || normalized === "working") {
    return <CircleDot className="mt-0.5 size-3.5 shrink-0 text-info" />;
  }
  return <Circle className="mt-0.5 size-3.5 shrink-0 text-muted-foreground/60" />;
}

export function SwarmPanel(props: {
  readonly environmentId: EnvironmentId;
  readonly threadRef: ScopedThreadRef;
  readonly workspaceRoot: string | undefined;
  readonly visible: boolean;
}) {
  const { environmentId, threadRef, workspaceRoot, visible } = props;
  const gt = useGT();
  const query = useEnvironmentQuery<OrchestrationV2GetAntigravitySwarmResult, unknown>(
    orchestrationEnvironment.antigravitySwarm({
      environmentId,
      input: { threadId: threadRef.threadId },
    }),
  );

  const [tab, setTab] = useState<SwarmTab>("overview");
  const [channelFilter, setChannelFilter] = useState<string>("all");
  const [agentFilter, setAgentFilter] = useState<string>("all");
  const [searchText, setSearchText] = useState<string>("");
  const [newestFirst, setNewestFirst] = useState<boolean>(true);
  const [expandedSeqs, setExpandedSeqs] = useState<ReadonlySet<number>>(() => new Set());

  const refreshSwarm = useEffectEvent(() => {
    query.refresh();
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls the local Antigravity swarm snapshot on a 3s timer while the panel is visible
  useEffect(() => {
    if (!visible) return;
    const timer = window.setInterval(() => {
      refreshSwarm();
    }, 3_000);
    return () => window.clearInterval(timer);
  }, [visible]);

  const swarm = query.data?.swarm ?? null;

  let working = 0;
  let waiting = 0;
  if (swarm) {
    for (const member of swarm.members) {
      if (member.state === "working") working += 1;
      else if (member.state === "waiting") waiting += 1;
    }
  }
  const stats = { working, waiting, total: swarm?.members.length ?? 0 };

  const q = searchText.trim().toLowerCase();
  const matchedPosts = swarm
    ? swarm.posts.filter((post) => {
        if (channelFilter !== "all" && post.channel !== channelFilter) return false;
        if (agentFilter !== "all" && post.agent !== agentFilter) return false;
        if (q.length > 0) {
          const hay = `${post.agent} ${post.channel} ${post.text}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
    : [];
  const filteredPosts = newestFirst ? [...matchedPosts].reverse() : matchedPosts;

  const openMemberThread = (member: OrchestrationV2AntigravitySwarmMember) => {
    if (!swarm || !member.childThreadId) return;
    useRightPanelStore
      .getState()
      .openThread(scopeThreadRef(environmentId, swarm.parentThreadId), member.childThreadId);
  };

  const jumpToMemberPosts = (agentName: string) => {
    setAgentFilter(agentName);
    setTab("board");
  };

  const togglePostExpanded = (seq: number) => {
    setExpandedSeqs((prev) => {
      const next = new Set(prev);
      if (next.has(seq)) next.delete(seq);
      else next.add(seq);
      return next;
    });
  };

  if (query.error !== null) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
        <p className="text-sm text-destructive-foreground">{String(query.error)}</p>
        <Button size="sm" variant="outline" onClick={query.refresh}>
          <RefreshCw className="mr-1.5 size-3.5" />
          <T>Retry</T>
        </Button>
      </div>
    );
  }

  if (query.data === undefined) {
    return (
      <div className="flex flex-1 items-center justify-center p-6 text-sm text-muted-foreground">
        <T>Loading Swarm…</T>
      </div>
    );
  }

  if (swarm === null) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
        <Users className="size-8 text-muted-foreground/50" />
        <p className="text-sm font-medium text-foreground">
          <T>No active Antigravity Swarm</T>
        </p>
        <p className="max-w-xs text-xs text-muted-foreground">
          <T>
            Start a <code className="rounded bg-muted px-1 py-0.5">/swarm</code> session in this
            thread to view its overview, roster, and live message board here.
          </T>
        </p>
        <Button size="sm" variant="outline" className="mt-2" onClick={query.refresh}>
          <RefreshCw className="mr-1.5 size-3.5" />
          <T>Refresh</T>
        </Button>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background">
      <div className="flex shrink-0 flex-col gap-2 border-b border-border/70 px-4 py-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <Users className="size-4 shrink-0 text-primary" />
              <h2 className="truncate text-sm font-semibold text-foreground">
                {swarm.title || gt("Antigravity Swarm")}
              </h2>
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
              {stats.working > 0 ? (
                <span className="inline-flex items-center gap-1 rounded-full border border-success/30 bg-success/10 px-2 py-0.5 text-2xs font-medium text-success-foreground">
                  <span className="size-1.5 animate-pulse rounded-full bg-success" />
                  <T>
                    <Var>{stats.working}</Var> working
                  </T>
                </span>
              ) : null}
              {stats.waiting > 0 ? (
                <span className="inline-flex items-center gap-1 rounded-full border border-warning/30 bg-warning-surface px-2 py-0.5 text-2xs font-medium text-warning-foreground">
                  <span className="size-1.5 rounded-full bg-warning" />
                  <T>
                    <Var>{stats.waiting}</Var> waiting
                  </T>
                </span>
              ) : null}
              <span>
                <T>
                  <Var>{stats.total}</Var> members
                </T>
              </span>
              <span>·</span>
              <span>
                <T>
                  <Var>{swarm.totalPosts}</Var> posts
                </T>
              </span>
            </div>
          </div>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={gt("Refresh Swarm")}
            disabled={query.isPending}
            onClick={query.refresh}
          >
            <RefreshCw className={cn("size-3.5", query.isPending && "animate-spin")} />
          </Button>
        </div>

        <div className="flex items-center gap-1 rounded-lg bg-muted/50 p-0.5">
          {(
            [
              { id: "overview", icon: Layers },
              { id: "board", icon: MessageSquare },
              { id: "members", icon: Users },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={cn(
                  "flex flex-1 items-center justify-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
                  active
                    ? "bg-background text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <Icon className="size-3.5 shrink-0" />
                <span className="truncate">
                  {item.id === "overview" ? (
                    <T>Overview</T>
                  ) : item.id === "board" ? (
                    <T>
                      Board (<Var>{swarm.totalPosts}</Var>)
                    </T>
                  ) : (
                    <T>
                      Members (<Var>{swarm.members.length}</Var>)
                    </T>
                  )}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
        {tab === "overview" ? (
          <SwarmOverviewView
            swarm={swarm}
            onOpenMember={openMemberThread}
            onFilterMember={jumpToMemberPosts}
          />
        ) : null}

        {tab === "members" ? (
          <SwarmMembersView
            swarm={swarm}
            onOpenMember={openMemberThread}
            onFilterMember={jumpToMemberPosts}
          />
        ) : null}

        {tab === "board" ? (
          <div className="flex flex-col gap-3">
            <div className="flex flex-col gap-2">
              <div className="flex items-center gap-1.5">
                <div className="relative flex-1">
                  <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
                  <input
                    type="text"
                    value={searchText}
                    onChange={(event) => setSearchText(event.target.value)}
                    placeholder={gt("Search board posts…")}
                    className="h-7 w-full rounded-md border border-border bg-background pr-2 pl-8 text-xs text-foreground placeholder:text-muted-foreground focus:border-ring focus:outline-none"
                  />
                </div>
                <select
                  aria-label={gt("Filter by agent")}
                  value={agentFilter}
                  onChange={(event) => setAgentFilter(event.target.value)}
                  className="h-7 max-w-36 rounded-md border border-border bg-background px-2 text-xs text-foreground focus:border-ring focus:outline-none"
                >
                  <option value="all">{gt("All agents")}</option>
                  {swarm.members.map((member) => (
                    <option key={member.name} value={member.name}>
                      @{member.name}
                    </option>
                  ))}
                </select>
                <SharedTooltipTrigger
                  render={
                    <Button
                      size="icon-xs"
                      variant="outline"
                      aria-label={newestFirst ? gt("Newest first") : gt("Oldest first")}
                      onClick={() => setNewestFirst((value) => !value)}
                    >
                      <ArrowDownUp className="size-3.5" />
                    </Button>
                  }
                  label={newestFirst ? <T>Newest first</T> : <T>Oldest first</T>}
                />
              </div>

              {swarm.channels.length > 1 ? (
                <div className="flex flex-wrap items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setChannelFilter("all")}
                    className={cn(
                      "rounded-full border px-2 py-0.5 text-2xs font-medium transition-colors",
                      channelFilter === "all"
                        ? "border-primary/40 bg-primary/10 text-primary"
                        : "border-border bg-muted/30 text-muted-foreground hover:text-foreground",
                    )}
                  >
                    <T>All channels</T>
                  </button>
                  {swarm.channels.map((channel) => (
                    <button
                      key={channel}
                      type="button"
                      onClick={() => setChannelFilter(channel)}
                      className={cn(
                        "inline-flex items-center gap-0.5 rounded-full border px-2 py-0.5 text-2xs font-medium transition-colors",
                        channelFilter === channel
                          ? "border-primary/40 bg-primary/10 text-primary"
                          : "border-border bg-muted/30 text-muted-foreground hover:text-foreground",
                      )}
                    >
                      <Hash className="size-2.5" />
                      {channel}
                    </button>
                  ))}
                </div>
              ) : null}

              {swarm.truncatedPosts ? (
                <p className="text-2xs text-muted-foreground">
                  <T>
                    Showing the latest <Var>{swarm.posts.length}</Var> posts from the board tail.
                  </T>
                </p>
              ) : null}
            </div>

            {filteredPosts.length === 0 ? (
              <p className="py-8 text-center text-xs text-muted-foreground">
                <T>No matching board posts.</T>
              </p>
            ) : (
              <div className="flex flex-col gap-2.5">
                {filteredPosts.map((post) => (
                  <SwarmPostCard
                    key={`${post.seq}-${post.agent}`}
                    post={post}
                    expanded={expandedSeqs.has(post.seq)}
                    onToggleExpand={() => togglePostExpanded(post.seq)}
                    onSelectAgent={(name) => setAgentFilter(name)}
                    cwd={workspaceRoot}
                    threadRef={threadRef}
                    environmentId={environmentId}
                  />
                ))}
              </div>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function SwarmOverviewView(props: {
  readonly swarm: OrchestrationV2AntigravitySwarmSnapshot;
  readonly onOpenMember: (member: OrchestrationV2AntigravitySwarmMember) => void;
  readonly onFilterMember: (name: string) => void;
}) {
  const { swarm, onOpenMember, onFilterMember } = props;
  const gt = useGT();
  const membersByName = new Map(swarm.members.map((member) => [member.name, member]));
  const activeMembers = swarm.members.filter(
    (member) => member.state === "working" || member.state === "waiting",
  );

  return (
    <div className="flex flex-col gap-4">
      {swarm.plan?.goalLine ? (
        <section className="rounded-lg border border-border/70 bg-card/60 p-3">
          <div className="text-2xs font-medium tracking-wide text-muted-foreground uppercase">
            <T>Goal</T>
          </div>
          {swarm.plan.title && swarm.plan.title !== swarm.title ? (
            <div className="mt-1 text-sm font-semibold text-foreground">{swarm.plan.title}</div>
          ) : null}
          <p className="mt-1 whitespace-pre-wrap text-xs leading-relaxed text-foreground/90">
            {swarm.plan.goalLine}
          </p>
        </section>
      ) : null}

      {activeMembers.length > 0 ? (
        <section className="flex flex-col gap-1.5">
          <div className="text-2xs font-medium tracking-wide text-muted-foreground uppercase">
            <T>
              Active Roster (<Var>{activeMembers.length}</Var>)
            </T>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {activeMembers.map((member) => {
              const style = STATE_STYLE[member.state];
              return (
                <SharedTooltipTrigger
                  key={member.name}
                  render={
                    <button
                      type="button"
                      onClick={() =>
                        member.childThreadId ? onOpenMember(member) : onFilterMember(member.name)
                      }
                      className={cn(
                        "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-opacity hover:opacity-85",
                        style.badgeClass,
                      )}
                    >
                      <span className={cn("size-1.5 rounded-full", style.dotClass)} />
                      <span>@{member.name}</span>
                      {member.model ? <span className="opacity-70">· {member.model}</span> : null}
                      {member.childThreadId ? <ExternalLink className="size-3 opacity-70" /> : null}
                    </button>
                  }
                  label={
                    member.childThreadId ? (
                      <T>
                        Open @<Var>{member.name}</Var> subagent thread
                      </T>
                    ) : (
                      <T>
                        View @<Var>{member.name}</Var> posts
                      </T>
                    )
                  }
                />
              );
            })}
          </div>
        </section>
      ) : null}

      {swarm.plan && swarm.plan.groups.length > 0 ? (
        <section className="flex flex-col gap-2.5">
          <div className="text-2xs font-medium tracking-wide text-muted-foreground uppercase">
            <T>
              Workstreams (<Var>{swarm.plan.groups.length}</Var>)
            </T>
          </div>
          {swarm.plan.groups.map((group) => (
            <div key={group.id} className="rounded-lg border border-border/70 bg-card/40 p-3">
              <div className="text-xs font-semibold text-foreground">{group.title}</div>
              {group.goal ? (
                <p className="mt-0.5 text-2xs text-muted-foreground">{group.goal}</p>
              ) : null}
              {group.tasks.length > 0 ? (
                <ul className="mt-2 flex flex-col gap-1.5">
                  {group.tasks.map((task) => {
                    const ownerMember = task.owner ? membersByName.get(task.owner) : undefined;
                    const derivedStatus =
                      task.status ??
                      (ownerMember?.state === "working"
                        ? "in_progress"
                        : ownerMember?.state === "killed"
                          ? "done"
                          : null);
                    return (
                      <li
                        key={`${group.id}:${task.owner ?? ""}:${task.title}`}
                        className="flex items-start gap-2 text-xs text-foreground/90"
                      >
                        <TaskStatusIcon status={derivedStatus} />
                        <div className="min-w-0 flex-1">
                          <span className="break-words">{task.title}</span>
                          {task.owner ? (
                            <button
                              type="button"
                              onClick={() =>
                                ownerMember?.childThreadId
                                  ? onOpenMember(ownerMember)
                                  : onFilterMember(task.owner!)
                              }
                              className={cn(
                                "ml-1.5 inline-flex items-center rounded border px-1.5 py-0 align-middle text-3xs font-medium hover:opacity-85",
                                agentAccent(task.owner),
                              )}
                            >
                              @{task.owner}
                            </button>
                          ) : null}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              ) : null}
            </div>
          ))}
        </section>
      ) : null}

      {swarm.screenshots.length > 0 ? (
        <section className="flex flex-col gap-2">
          <div className="flex items-center gap-1.5 text-2xs font-medium tracking-wide text-muted-foreground uppercase">
            <ImageIcon className="size-3.5" />
            <span>
              <T>
                Screenshot Timeline (<Var>{swarm.screenshots.length}</Var>)
              </T>
            </span>
          </div>
          <div className="flex flex-col gap-1.5">
            {swarm.screenshots.map((shot) => (
              <div
                key={`${shot.seq}:${shot.path}`}
                className="flex flex-col gap-0.5 rounded-md border border-border/70 bg-card/40 px-3 py-2 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-foreground">
                    {shot.caption || gt("Screenshot")}
                  </span>
                  <span className="text-2xs text-muted-foreground">
                    @{shot.agent} · #{shot.seq}
                  </span>
                </div>
                <code className="truncate text-2xs text-muted-foreground">{shot.path}</code>
              </div>
            ))}
          </div>
        </section>
      ) : null}
    </div>
  );
}

function SwarmMembersView(props: {
  readonly swarm: OrchestrationV2AntigravitySwarmSnapshot;
  readonly onOpenMember: (member: OrchestrationV2AntigravitySwarmMember) => void;
  readonly onFilterMember: (name: string) => void;
}) {
  const { swarm, onOpenMember, onFilterMember } = props;
  if (swarm.members.length === 0) {
    return (
      <p className="py-8 text-center text-xs text-muted-foreground">
        <T>No swarm members yet.</T>
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      {swarm.members.map((member) => {
        const style = STATE_STYLE[member.state];
        return (
          <div
            key={member.name}
            className="flex flex-col gap-2 rounded-lg border border-border/70 bg-card/50 p-3"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <span
                  className={cn(
                    "inline-flex items-center rounded border px-1.5 py-0.5 text-xs font-semibold",
                    agentAccent(member.name),
                  )}
                >
                  @{member.name}
                </span>
                <Badge variant="outline" size="sm">
                  {member.role}
                </Badge>
              </div>
              <span
                className={cn(
                  "inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-2xs font-medium",
                  style.badgeClass,
                )}
              >
                <span className={cn("size-1.5 rounded-full", style.dotClass)} />
                <StateLabel state={member.state} />
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-2xs text-muted-foreground">
              {member.model ? (
                <span>
                  <T>
                    Model: <Var>{member.model}</Var>
                  </T>
                </span>
              ) : null}
              {member.workspaceMode ? (
                <span>
                  <T>
                    Workspace: <Var>{member.workspaceMode}</Var>
                  </T>
                </span>
              ) : null}
              {member.lastReadSeq !== null ? (
                <span>
                  <T>
                    Read: #<Var>{member.lastReadSeq}</Var> / #<Var>{swarm.totalPosts}</Var>
                  </T>
                </span>
              ) : null}
            </div>

            <div className="flex items-center gap-1.5">
              {member.childThreadId ? (
                <Button size="xs" variant="secondary" onClick={() => onOpenMember(member)}>
                  <ExternalLink className="mr-1 size-3" />
                  <T>Open worker thread</T>
                </Button>
              ) : null}
              <Button size="xs" variant="ghost" onClick={() => onFilterMember(member.name)}>
                <MessageSquare className="mr-1 size-3" />
                <T>Filter posts</T>
              </Button>
            </div>
          </div>
        );
      })}
    </div>
  );
}

const POST_COLLAPSE_THRESHOLD = 1_200;

function SwarmPostCard(props: {
  readonly post: OrchestrationV2AntigravitySwarmPost;
  readonly expanded: boolean;
  readonly onToggleExpand: () => void;
  readonly onSelectAgent: (name: string) => void;
  readonly cwd: string | undefined;
  readonly threadRef: ScopedThreadRef;
  readonly environmentId: EnvironmentId;
}) {
  const { post, expanded, onToggleExpand, onSelectAgent, cwd, threadRef, environmentId } = props;
  const isLong = post.text.length > POST_COLLAPSE_THRESHOLD;
  const visibleText =
    isLong && !expanded ? `${post.text.slice(0, POST_COLLAPSE_THRESHOLD)}\n\n…` : post.text;
  const formattedTime = formatPostTime(post.time);

  return (
    <article className="flex flex-col gap-1.5 rounded-lg border border-border/70 bg-card/40 p-3">
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="font-mono text-2xs text-muted-foreground">#{post.seq}</span>
          <button
            type="button"
            onClick={() => onSelectAgent(post.agent)}
            className={cn(
              "inline-flex items-center rounded border px-1.5 py-0 text-2xs font-semibold hover:opacity-85",
              agentAccent(post.agent),
            )}
          >
            @{post.agent}
          </button>
          {post.channel !== "main" ? (
            <span className="inline-flex items-center gap-0.5 rounded bg-muted px-1.5 py-0 text-3xs font-medium text-muted-foreground">
              <Hash className="size-2.5" />
              {post.channel}
            </span>
          ) : null}
        </div>
        {formattedTime ? (
          <span className="font-mono text-3xs text-muted-foreground">{formattedTime}</span>
        ) : null}
      </div>

      <div className="min-w-0 text-xs leading-relaxed">
        <ChatMarkdown
          text={visibleText}
          cwd={cwd}
          threadRef={threadRef}
          environmentId={environmentId}
          className="text-xs"
        />
      </div>

      {isLong ? (
        <button
          type="button"
          onClick={onToggleExpand}
          className="self-start text-2xs font-medium text-primary hover:underline"
        >
          {expanded ? (
            <T>Collapse post</T>
          ) : (
            <T>
              Show full post (<Var>{post.text.length}</Var> chars)
            </T>
          )}
        </button>
      ) : null}
    </article>
  );
}

export default SwarmPanel;
