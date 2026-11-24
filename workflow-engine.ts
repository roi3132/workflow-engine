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
    // Validate the snapshot we execute, before any handler is called.
    // Later changes to the caller's object cannot affect this run.
    const snapshot = structuredClone(workflow);
    validateWorkflow(snapshot);
    const { steps } = snapshot;

    // These maps belong to this run, not the engine instance. The same engine
    // can run the same definition again without reusing previous progress.
    const states = new Map<string, StepState>(
      steps.map((step) => [step.id, { status: "pending" }]),
    );
    const running = new Map<string, Promise<void>>();

    // Catch errors here so one failed action does not reject the entire
    // scheduling loop. Independent branches must still be allowed to finish.
    const execute = async (step: WorkflowStep): Promise<void> => {
      try {
        // Switching on type also tells TypeScript which input shape to expect.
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
        states.set(step.id, { status: "succeeded" });
      } catch (error) {
        states.set(step.id, {
          status: "failed",
          error: formatError(error),
        });
      }
    };

    while (true) {
      let skippedThisPass = false;

      for (const step of steps) {
        // A running or finished step must never be launched again.
        if (states.get(step.id)!.status !== "pending") continue;

        const blockedBy = step.dependsOn.find((id) => {
          const status = states.get(id)!.status;
          return status === "failed" || status === "skipped";
        });

        if (blockedBy !== undefined) {
          states.set(step.id, {
            status: "skipped",
            reason: `Required dependency "${blockedBy}" ${states.get(blockedBy)!.status}.`,
          });
          skippedThisPass = true;
          continue;
        }

        // every() is true for an empty array: roots are immediately eligible.
        const ready = step.dependsOn.every((id) => states.get(id)!.status === "succeeded");
        if (ready) {
          // Mark running BEFORE calling the handler. Do not await here:
          // the loop must also start other eligible steps without waiting.
          states.set(step.id, { status: "running" });
          const task = execute(step).finally(() => running.delete(step.id));
          running.set(step.id, task);
        }
      }

      // Recheck after skips so they propagate even when a dependent appears
      // earlier in the array than its prerequisite. Array order is not execution order.
      if (skippedThisPass) continue;

      if (running.size > 0) {
        // Wake up after ANY running step finishes, not after a whole batch.
        // Its dependents can then start while unrelated actions keep running.
        await Promise.race(running.values());
        continue;
      }

      // Nothing is running. A validated acyclic workflow must now be finished.
      const results = new Map<string, StepResult>();
      for (const [id, state] of states) {
        if (state.status === "pending" || state.status === "running") {
          throw new Error(`Scheduler stopped with unfinished step "${id}".`);
        }
        results.set(id, state);
      }

      return {
        status: [...results.values()].every((result) => result.status === "succeeded")
          ? "succeeded"
          : "failed",
        // fromEntries safely handles any string ID, including "__proto__".
        steps: Object.fromEntries(results),
      };
    }
  }
}
