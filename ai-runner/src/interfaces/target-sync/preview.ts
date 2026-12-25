import { decideSyncPreview } from "../../domain/conflicts/sync.js";
import type { Worktree } from "../../domain/coordination/identity.js";

type Request = Parameters<typeof decideSyncPreview>[0];
type Facts = Parameters<typeof decideSyncPreview>[1];
type Preview = Readonly<{
  preview: NonNullable<Facts["preview"]>;
  ancestors: NonNullable<Facts["ancestors"]>;
}>;

/** Reject stale or unauthorized input before asking Git to construct a tree.
 * Persist an eligible observation via the trusted sync store before using it. */
export function previewTargetSync(
  integration: Worktree,
  request: Request,
  facts: Facts,
  previewId: string,
  source: Parameters<typeof decideSyncPreview>[2],
  git: {
    preview(
      integration: Worktree,
      pin: Request["branch"] & { previewId: string },
      version: number,
    ): Preview;
  },
) {
  const admission = decideSyncPreview(
    request,
    { ...facts, preview: null, ancestors: null },
    source,
  );
  if (admission.kind !== "paused" || admission.reason !== "preview-unverified")
    return { decision: admission, observed: null } as const;

  let observed: Preview;
  try {
    observed = git.preview(
      integration,
      { ...request.branch, previewId },
      facts.stateVersion,
    );
  } catch {
    return {
      decision: { kind: "paused", reason: "preview-unverified" },
      observed: null,
    } as const;
  }
  return {
    decision: decideSyncPreview(request, { ...facts, ...observed }, source),
    observed,
  };
}
