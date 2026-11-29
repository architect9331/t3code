import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type {
  EnvironmentId,
  OrchestrationV2GetAntigravitySwarmResult,
  ThreadId,
} from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";
import { Users } from "lucide-react";

import { cn } from "../../lib/utils";
import { useRightPanelStore } from "../../rightPanelStore";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentQuery } from "../../state/query";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import {
  THREAD_DETAILS_PANEL_ICON_CLASS,
  THREAD_DETAILS_PANEL_LABEL_CLASS,
} from "./threadDetailsPanelStyles";

export function SwarmHeaderButton(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const { environmentId, threadId } = props;
  const gt = useGT();
  const query = useEnvironmentQuery<OrchestrationV2GetAntigravitySwarmResult, unknown>(
    orchestrationEnvironment.antigravitySwarm({
      environmentId,
      input: { threadId },
    }),
  );
  const swarm = query.data?.swarm ?? null;
  if (swarm === null) return null;

  const workingCount = swarm.members.filter((member) => member.state === "working").length;
  const threadRef = scopeThreadRef(environmentId, threadId);

  return (
    <SharedTooltipTrigger
      render={
        <button
          type="button"
          aria-label={swarm.title || gt("Open Swarm Panel")}
          onClick={() => useRightPanelStore.getState().toggle(threadRef, "swarm")}
          className={cn(
            "inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium transition-colors [-webkit-app-region:no-drag]",
            workingCount > 0
              ? "border-success/35 bg-success/10 text-success-foreground hover:bg-success/15"
              : "border-border/80 bg-muted/40 text-foreground/85 hover:bg-muted",
          )}
        >
          {workingCount > 0 ? (
            <span className="size-1.5 animate-pulse rounded-full bg-success" />
          ) : (
            <Users className="size-3 shrink-0" aria-hidden />
          )}
          <span>
            <T>Swarm</T>
          </span>
          <span className="text-2xs opacity-75">
            {workingCount > 0 ? workingCount : swarm.members.length}
          </span>
        </button>
      }
      label={swarm.title || <T>Open Swarm Panel</T>}
    />
  );
}

export function ThreadDetailsSwarmSection(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const { environmentId, threadId } = props;
  const gt = useGT();
  const query = useEnvironmentQuery<OrchestrationV2GetAntigravitySwarmResult, unknown>(
    orchestrationEnvironment.antigravitySwarm({
      environmentId,
      input: { threadId },
    }),
  );
  const swarm = query.data?.swarm ?? null;
  if (swarm === null) return null;

  const workingCount = swarm.members.filter((member) => member.state === "working").length;
  const waitingCount = swarm.members.filter((member) => member.state === "waiting").length;
  const threadRef = scopeThreadRef(environmentId, threadId);

  return (
    <ThreadDetailsSection headingId="thread-details-swarm-heading" title={gt("Swarm")}>
      <div className="flex flex-col">
        <ThreadDetailsControl
          size="xs"
          variant="ghost"
          part="row"
          panel
          onClick={() => useRightPanelStore.getState().open(threadRef, "swarm")}
        >
          <Users className={THREAD_DETAILS_PANEL_ICON_CLASS} aria-hidden />
          <div className="ml-0.5 flex min-w-0 flex-1 items-center justify-between gap-2">
            <span className={cn("min-w-0 truncate", THREAD_DETAILS_PANEL_LABEL_CLASS)}>
              {swarm.title || gt("Swarm Board")}
            </span>
            <span className="shrink-0 text-3xs text-muted-foreground">
              {workingCount > 0 ? (
                <T>
                  <Var>{workingCount}</Var> working
                </T>
              ) : waitingCount > 0 ? (
                <T>
                  <Var>{waitingCount}</Var> waiting
                </T>
              ) : (
                <T>
                  <Var>{swarm.members.length}</Var> members
                </T>
              )}
              {` · ${swarm.totalPosts}`}
            </span>
          </div>
        </ThreadDetailsControl>
      </div>
    </ThreadDetailsSection>
  );
}
