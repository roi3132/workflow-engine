import { setTimeout as delay } from "node:timers/promises";
import { sendEmail, updateGrantStatus } from "./action-handlers.ts";
import { WorkflowEngine } from "./workflow-engine.ts";
import { conditionalBranches, threeGrantsThenEmail, twoEmailsThenGrant } from "./example-workflows.ts";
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

const engine = new WorkflowEngine(demoHandlers());
console.log("\nASSIGNMENT EXAMPLE 1: three grants → one email\n");
console.log(JSON.stringify(await engine.run(threeGrantsThenEmail), null, 2));

console.log("\nASSIGNMENT EXAMPLE 2: two emails → one grant\n");
console.log(JSON.stringify(await engine.run(twoEmailsThenGrant), null, 2));

console.log("\nSUCCESS EXAMPLE: Roi → grant → Roi and Einav\n");
console.log(JSON.stringify(await engine.run(workflow), null, 2));

// An independent branch should still succeed when the grant update fails.
// Both emails that depend on the grant update will instead be skipped.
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

console.log("\nFAILURE EXAMPLE: grant fails; independent email succeeds\n");
const failingEngine = new WorkflowEngine(demoHandlers(true));
console.log(JSON.stringify(await failingEngine.run(failureWorkflow), null, 2));

console.log("\nCONDITIONAL EXAMPLE: failure notification, anyOf, and always\n");
console.log(JSON.stringify(await failingEngine.run(conditionalBranches), null, 2));
