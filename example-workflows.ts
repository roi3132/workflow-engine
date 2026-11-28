import type { Workflow } from "./types.ts";

// Assignment example 1: all three grants are independent. The email waits
// for ALL three updates, regardless of which update finishes first.
export const threeGrantsThenEmail: Workflow = {
  steps: [
    ...["grant-1", "grant-2", "grant-3"].map((grantId) => ({
      id: `update-${grantId}`,
      type: "updateGrantStatus" as const,
      inputs: { grantId, status: "example-status" },
      dependsOn: [],
    })),
    {
      id: "email-summary",
      type: "sendEmail",
      inputs: {
        to: "roi@example.com",
        subject: "Three grants updated",
        body: "All three grant updates have completed successfully.",
      },
      dependsOn: ["update-grant-1", "update-grant-2", "update-grant-3"],
    },
  ],
};

// Assignment example 2: both emails can start immediately. The grant update
// becomes eligible only after BOTH emails succeed.
export const twoEmailsThenGrant: Workflow = {
  steps: [
    {
      id: "email-roi",
      type: "sendEmail",
      inputs: {
        to: "roi@example.com",
        subject: "Grant update notice for Roi",
        body: "Your grant is scheduled for an update.",
      },
      dependsOn: [],
    },
    {
      id: "email-einav",
      type: "sendEmail",
      inputs: {
        to: "einav@example.com",
        subject: "Grant update notice for Einav",
        body: "Roi's grant is scheduled for an update.",
      },
      dependsOn: [],
    },
    {
      id: "update-grant",
      type: "updateGrantStatus",
      inputs: { grantId: "grant-123", status: "example-status" },
      dependsOn: ["email-roi", "email-einav"],
    },
  ],
};

// Run this with a failing grant handler to demonstrate recovery and cleanup.
export const conditionalBranches: Workflow = {
  steps: [
    {
      id: "update-grant", type: "updateGrantStatus", dependsOn: [],
      inputs: { grantId: "grant-123", status: "example-status" },
    },
    {
      id: "success-email", type: "sendEmail", dependsOn: ["update-grant"],
      dependencyPolicy: "allSucceeded",
      inputs: { to: "roi@example.com", subject: "Grant updated", body: "The update succeeded." },
    },
    {
      id: "failure-email", type: "sendEmail", dependsOn: ["update-grant"],
      dependencyPolicy: "onFailure",
      inputs: { to: "team@example.com", subject: "Grant update failed", body: "Please investigate." },
    },
    {
      id: "notification-sent", type: "sendEmail", dependsOn: ["success-email", "failure-email"],
      dependencyPolicy: "anyOf",
      inputs: { to: "team@example.com", subject: "Notification sent", body: "One notification succeeded." },
    },
    {
      id: "finished-email", type: "sendEmail", dependsOn: ["success-email", "failure-email"],
      dependencyPolicy: "always",
      inputs: { to: "team@example.com", subject: "Branches finished", body: "Both branches have settled." },
    },
  ],
};

// A and B are independent. The mixed branch needs A to succeed AND B to fail.
// The alert also covers work that could not start because B failed.
export const failureAwareDependencies: Workflow = {
  steps: [
    {
      id: "A", type: "sendEmail", dependsOn: [],
      inputs: { to: "roi@example.com", subject: "Preparation complete", body: "The preparation succeeded." },
    },
    {
      id: "B", type: "updateGrantStatus", dependsOn: [],
      inputs: { grantId: "grant-123", status: "example-status" },
    },
    {
      id: "mixed-branch", type: "sendEmail", combine: "all",
      dependsOn: [
        { stepId: "A", accepts: ["succeeded"] },
        { stepId: "B", accepts: ["failed"] },
      ],
      inputs: { to: "team@example.com", subject: "Prepared, but update failed", body: "A succeeded and B failed." },
    },
    {
      id: "after-update", type: "sendEmail", dependsOn: ["B"],
      inputs: { to: "roi@example.com", subject: "Grant updated", body: "The update succeeded." },
    },
    {
      id: "failure-or-block-alert", type: "sendEmail", combine: "all",
      dependsOn: [{ stepId: "after-update", accepts: ["failed", "blocked"] }],
      inputs: { to: "team@example.com", subject: "Follow-up failed or was blocked", body: "Check the follow-up and its prerequisites." },
    },
  ],
};
