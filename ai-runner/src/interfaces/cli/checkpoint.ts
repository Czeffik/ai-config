export function checkpointText(
  checkpoint: Readonly<{
    runId: string;
    phase: string;
    planRef: string | null;
    planStatus: string | null;
    head: string;
    activeSupervisor: boolean;
    sessionsStarted: number;
    questions: readonly Readonly<{ id: string; generation: number }>[];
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
    questions,
    effects,
  } = checkpoint;
  return [
    `${runId}  ${phase}`,
    planRef ? `Plan ${planRef} (${planStatus})` : "No saved plan",
    `Recorded HEAD ${head}`,
    `Supervisor ${activeSupervisor ? "owned" : "stopped"}`,
    `Sessions started ${sessionsStarted}`,
    ...questions.map(
      (q) => `Open question ${q.id}, generation ${q.generation}`,
    ),
    ...effects.map(
      (effect) => `Effect ${effect.id} (${effect.target}, ${effect.state})`,
    ),
    "",
  ].join("\n");
}
