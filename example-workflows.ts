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
