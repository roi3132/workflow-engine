import { setTimeout as delay } from "node:timers/promises";
import { sendEmail, updateGrantStatus } from "./action-handlers.ts";
import { WorkflowEngine } from "./workflow-engine.ts";
import { conditionalBranches, failureAwareDependencies, threeGrantsThenEmail, twoEmailsThenGrant } from "./example-workflows.ts";
import type { ActionHandlers, Workflow } from "./types.ts";

// This object is the user's configuration. Dependencies refer to step IDs,
// not recipients: the two emails to Roi are separate actions.
const workflow: Workflow = {
  steps: [
    {
      id: "email-roi-before",
      type: "sendEmail",
      inputs: {
        to: "roi@example.com",
        subject: "Grant update starting",
        body: "We are about to update your grant.",
      },
      dependsOn: [],
    },
    {
      id: "update-grant",
      type: "updateGrantStatus",
      inputs: { grantId: "grant-123", status: "example-status" },
      dependsOn: ["email-roi-before"],
    },
    {
      id: "email-roi-after",
      type: "sendEmail",
      inputs: {
        to: "roi@example.com",
        subject: "Grant updated",
        body: "Your grant update has finished.",
      },
      dependsOn: ["update-grant"],
    },
    {
      id: "email-einav",
      type: "sendEmail",
      inputs: {
        to: "einav@example.com",
        subject: "Grant updated",
        body: "Roi's grant update has finished.",
      },
      dependsOn: ["update-grant"],
    },
  ],
};

// Simulated waiting makes concurrency visible. These delays belong to the
// demonstration, not the engine or the workflow's business inputs.
function demoHandlers(failGrantUpdate = false): ActionHandlers {
  return {
    async sendEmail(inputs) {
      console.log(`START email to ${inputs.to}: ${inputs.subject}`);
      await delay(200);
      await sendEmail(inputs);
      console.log(`DONE email to ${inputs.to}: ${inputs.subject}`);
    },
    async updateGrantStatus(inputs) {
      console.log(`START grant update: ${inputs.grantId}`);
      await delay(200);
      if (failGrantUpdate) {
        console.log(`FAIL grant update: ${inputs.grantId}`);
        throw new Error("Simulated grant service failure");
      }
      await updateGrantStatus(inputs);
      console.log(`DONE grant update: ${inputs.grantId}`);
    },
  };
}

async function runDemo(title: string, definition: Workflow, engine: WorkflowEngine): Promise<void> {
  console.log(`\n${title}\n`);
  console.log("DEPENDENCIES (step IDs; array order does not control execution):");
  for (const step of definition.steps) {
    const action = step.type === "sendEmail"
      ? `email to ${step.inputs.to}: ${step.inputs.subject}`
      : `grant update: ${step.inputs.grantId}`;
    const dependency = step.dependsOn.length === 0
      ? "no dependencies — can start immediately"
      : `depends on [${step.dependsOn.map((dependency) => typeof dependency === "string"
        ? dependency : `${dependency.stepId}: ${dependency.accepts.join(" or ")}`).join(", ")}]`;
    console.log(`  ${step.id} (${action})`);
    console.log(`    ${dependency}; ${step.combine === "all"
      ? "all conditions must match" : `policy: ${step.dependencyPolicy ?? "allSucceeded"}`}`);
  }
  console.log("\nPolicies: allSucceeded = all succeed; onFailure = all finish and at least one fails;");
  console.log("          always = all finish, whatever their outcome; anyOf = at least one succeeds.");
  console.log("\nEXECUTION:");
  const result = await engine.run(definition);
  console.log("\nRESULT (including blocked and skipped steps):");
  console.log(JSON.stringify(result, null, 2));
}

const engine = new WorkflowEngine(demoHandlers());
await runDemo("ASSIGNMENT EXAMPLE 1: three grants → one email", threeGrantsThenEmail, engine);

await runDemo("ASSIGNMENT EXAMPLE 2: two emails → one grant", twoEmailsThenGrant, engine);

await runDemo("SUCCESS EXAMPLE: Roi → grant → Roi and Einav", workflow, engine);

// An independent branch should still succeed when the grant update fails.
// Both emails that depend on the grant update will instead be blocked.
const failureWorkflow: Workflow = {
  steps: [
    ...workflow.steps,
    {
      id: "independent-email",
      type: "sendEmail",
      inputs: {
        to: "team@example.com",
        subject: "Independent reminder",
        body: "This email does not depend on the grant update.",
      },
      dependsOn: [],
    },
  ],
};

const failingEngine = new WorkflowEngine(demoHandlers(true));
await runDemo("FAILURE EXAMPLE: grant fails; independent email succeeds", failureWorkflow, failingEngine);

await runDemo("CONDITIONAL EXAMPLE: failure notification, anyOf, and always", conditionalBranches, failingEngine);

await runDemo("CONDITION EXAMPLE: A succeeds, B fails; blocked follow-up triggers an alert", failureAwareDependencies, failingEngine);
