export type CheckpointFinding = Readonly<{
  id: string;
  receiptId: string;
  candidate: string;
  priority: string;
  location: string;
  impact: string;
  evidence: readonly string[];
  resolution: string;
}>;

function singleLine(value: string) {
  return [...value.replace(/\s+/g, " ")]
    .filter((character) => {
      const code = character.codePointAt(0)!;
      return code >= 32 && (code < 127 || code >= 160);
    })
    .join("");
}

export function checkpointText(
  checkpoint: Readonly<{
    runId: string;
    phase: string;
    planRef: string | null;
    planStatus: string | null;
    head: string;
    activeSupervisor: boolean;
    sessionsStarted: number;
    spentUsd?: string | null;
    teamTotalUsd?: string | null;
    delivery?: { kind: string; reason?: string };
    executionLimits?: Readonly<{
      budget: string;
      budgetUsd: string;
      sessionsRemaining: number;
    }> | null;
    verificationReceipt?: string | null;
    readyReceipt?: string | null;
    questions: readonly Readonly<{
      id: string;
      generation: number;
      text?: string;
      consequence?: string;
      recommendation?: string;
      affectedCards?: readonly string[];
    }>[];
    taskHold?: Readonly<{
      reason: string;
      binding: Readonly<{ taskHead: string; mainTip: string }>;
      question: Readonly<{
        text: string;
        consequences: string;
        recommendation: string;
      }> | null;
    }> | null;
    deliveries?: readonly Readonly<{
      consumer: string;
      eventId: string;
      status: string;
      enabled: boolean;
    }>[];
    findings?: readonly CheckpointFinding[];
    remainingRisk?: readonly string[];
    effects: readonly Readonly<{ id: string; target: string; state: string }>[];
  }>,
) {
  const {
    runId,
    phase,
    planRef,
    planStatus,
    head,
    activeSupervisor,
    sessionsStarted,
    spentUsd,
    teamTotalUsd,
    delivery,
    executionLimits,
    verificationReceipt,
    readyReceipt,
    questions,
    taskHold,
    deliveries,
    findings = [],
    remainingRisk = [],
    effects,
  } = checkpoint;
  return [
    `${runId}  ${phase}`,
    planRef ? `Plan ${planRef} (${planStatus})` : "No saved plan",
    `Recorded HEAD ${head}`,
    `Supervisor ${activeSupervisor ? "owned" : "stopped"}`,
    `Sessions started ${sessionsStarted}`,
    ...(spentUsd === undefined
      ? []
      : [
          `Execution spend ${spentUsd === null ? "unknown" : `USD ${spentUsd}`}`,
        ]),
    ...(teamTotalUsd === undefined
      ? []
      : [
          `Team spend ${teamTotalUsd === null ? "unknown" : `USD ${teamTotalUsd}`}`,
        ]),
    ...(delivery?.kind === "wait" && delivery.reason
      ? [`Delivery checkpoint ${singleLine(delivery.reason)}`]
      : []),
    ...(executionLimits
      ? [
          `Sessions remaining ${executionLimits.sessionsRemaining}`,
          `Budget ${executionLimits.budget} at USD ${executionLimits.budgetUsd}`,
        ]
      : []),
    ...(phase === "ready" && readyReceipt
      ? [`Awaiting human acceptance for ${readyReceipt}`]
      : verificationReceipt
        ? [`Verified revision receipt ${verificationReceipt}`]
        : []),
    ...(taskHold
      ? [
          `Target sync requires an owner decision (${taskHold.reason})`,
          `Task ${taskHold.binding.taskHead}, main ${taskHold.binding.mainTip}`,
          ...(taskHold.question
            ? [
                taskHold.question.text,
                taskHold.question.consequences,
                taskHold.question.recommendation,
              ]
            : []),
        ]
      : []),
    ...questions.flatMap((q) => [
      `Open question ${q.id}, generation ${q.generation}`,
      ...(q.text ? [q.text] : []),
      ...(q.consequence ? [`Consequence: ${q.consequence}`] : []),
      ...(q.recommendation ? [`Recommendation: ${q.recommendation}`] : []),
      ...(q.affectedCards?.length
        ? [`Affected cards: ${q.affectedCards.join(", ")}`]
        : []),
    ]),
    ...findings.flatMap((finding) => [
      `Review ${singleLine(finding.priority)} at ${singleLine(finding.location)}`,
      `Impact ${singleLine(finding.impact)}`,
      ...finding.evidence.map((entry) => `Evidence ${singleLine(entry)}`),
      `Resolution ${singleLine(finding.resolution)}`,
      `Open with ai-runner evidence ${runId} ${singleLine(finding.receiptId)}`,
    ]),
    ...remainingRisk.map((risk) => `Remaining risk ${risk}`),
    ...(deliveries ?? [])
      .filter(({ status }) => status !== "acknowledged")
      .map(
        ({ consumer, eventId, status, enabled }) =>
          `Delivery ${consumer} ${eventId} (${status}${enabled ? "" : ", paused"})`,
      ),
    ...effects.map(
      (effect) => `Effect ${effect.id} (${effect.target}, ${effect.state})`,
    ),
    "",
  ].join("\n");
}
