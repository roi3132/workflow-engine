import { sendEmail, updateGrantStatus } from "./action-handlers.ts";
import { validateWorkflow } from "./validate-workflow.ts";
import type { ActionHandlers, StepResult, StepState, Workflow, WorkflowResult, WorkflowStep } from "./types.ts";

export type { ActionHandlers } from "./types.ts";

function formatError(error: unknown): string {
  try {
    return String(error instanceof Error ? error.message : error);
  } catch {
    return "Action failed with an unreadable error.";
  }
}

function assertNever(_step: never): never {
  throw new Error("Unsupported action type.");
}

export class WorkflowEngine {
  private readonly handlers: ActionHandlers;

  constructor(handlers: ActionHandlers = { sendEmail, updateGrantStatus }) {
    this.handlers = { ...handlers };
  }

  async run(workflow: Workflow): Promise<WorkflowResult> {
    // Validate exactly the snapshot we execute before calling any handler.
    const snapshot = structuredClone(workflow);
    validateWorkflow(snapshot);
    const { steps } = snapshot;
    const byId = new Map(steps.map((step) => [step.id, step]));
    const states = new Map<string, StepState>(steps.map((step) => [step.id, { status: "pending" }]));
    const dependents = new Map(steps.map((step) => [step.id, [] as string[]]));
    const counts = new Map(steps.map((step) => [step.id, {
      remaining: step.dependsOn.length, succeeded: 0, failed: 0,
    }]));
    const ready: string[] = [];
    const completed: string[] = [];
    let readyHead = 0;
    let completedHead = 0;
    let finished = 0;
    let wake: (() => void) | undefined;

    const enqueue = (id: string): void => {
      states.set(id, { status: "ready" });
      ready.push(id);
    };
    for (const step of steps) {
      if (step.dependsOn.length === 0) enqueue(step.id);
      for (const dependency of step.dependsOn) dependents.get(dependency)!.push(step.id);
    }

    const finish = (id: string, result: StepResult): void => {
      states.set(id, result);
      finished++;
      completed.push(id);
      wake?.();
      wake = undefined;
    };
    const execute = async (step: WorkflowStep): Promise<void> => {
      try {
        switch (step.type) {
          case "sendEmail":
            await this.handlers.sendEmail(step.inputs);
            break;
          case "updateGrantStatus":
            await this.handlers.updateGrantStatus(step.inputs);
            break;
          default:
            assertNever(step);
        }
        finish(step.id, { status: "succeeded" });
      } catch (error) {
        finish(step.id, { status: "failed", error: formatError(error) });
      }
    };

    while (finished < steps.length) {
      // A completion touches only direct dependents. Skips join this same
      // queue, so even a long failure chain propagates without recursion.
      while (completedHead < completed.length) {
        const dependency = completed[completedHead++];
        const status = states.get(dependency)!.status;
        for (const id of dependents.get(dependency)!) {
          if (states.get(id)!.status !== "pending") continue;
          const count = counts.get(id)!;
          count.remaining--;
          if (status === "succeeded") count.succeeded++;
          if (status === "failed") count.failed++;
          const step = byId.get(id)!;
          const policy = step.dependencyPolicy ?? "allSucceeded";
          let eligible = false;
          let impossible = false;
          switch (policy) {
            case "allSucceeded":
              eligible = count.succeeded === step.dependsOn.length;
              impossible = status !== "succeeded";
              break;
            case "always":
              eligible = count.remaining === 0;
              break;
            case "onFailure":
              eligible = count.remaining === 0 && count.failed > 0;
              impossible = count.remaining === 0 && count.failed === 0;
              break;
            case "anyOf":
              eligible = count.succeeded > 0;
              impossible = count.remaining === 0 && count.succeeded === 0;
              break;
          }
          if (eligible) enqueue(id);
          else if (impossible) finish(id, {
            status: "skipped", reason: `Dependency policy "${policy}" was not satisfied.`,
          });
        }
      }

      while (readyHead < ready.length) {
        const id = ready[readyHead++];
        // Mark before invoking user code; later completions cannot enqueue it again.
        states.set(id, { status: "running" });
        void execute(byId.get(id)!);
      }
      if (finished === steps.length) break;
      // Synchronous handler throws can already have added completions.
      if (completedHead < completed.length) continue;
      // One wake-up per completion, without attaching repeated Promise.race
      // listeners to long-lived actions. All state is local to this run.
      await new Promise<void>((resolve) => { wake = resolve; });
    }

    const results = new Map<string, StepResult>();
    for (const [id, state] of states) {
      if (state.status === "pending" || state.status === "ready" || state.status === "running") {
        throw new Error(`Scheduler stopped with unfinished step "${id}".`);
      }
      results.set(id, state);
    }
    return {
      status: [...results.values()].some((result) => result.status === "failed") ? "failed" : "succeeded",
      // Safe for arbitrary string IDs, including __proto__.
      steps: Object.fromEntries(results),
    };
  }
}
