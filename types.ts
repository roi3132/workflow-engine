// A definition describes work. It does not contain execution progress.
export type Workflow = {
  steps: WorkflowStep[];
};

export type DependencyPolicy = "allSucceeded" | "onFailure" | "always" | "anyOf";

export type DependencyStatus = StepResult["status"];

export type DependencyCondition = {
  stepId: string;
  // At least one terminal outcome; pending/running are never conditions.
  accepts: DependencyStatus[];
};

type StepDependencies = {
  // Direct prerequisites; array order does not control execution order.
  dependsOn: string[];
  // Defaults to allSucceeded. onFailure and anyOf require dependencies.
  dependencyPolicy?: DependencyPolicy;
  combine?: never;
} | {
  dependsOn: DependencyCondition[];
  // Every dependency must finish with one of its accepted outcomes.
  combine: "all";
  dependencyPolicy?: never;
};

type BaseStep = { id: string } & StepDependencies;

export type SendEmailInputs = {
  to: string;
  subject: string;
  body: string;
};

export type UpdateGrantStatusInputs = {
  grantId: string;
  // Allowed business statuses are not specified by the assignment yet.
  status: string;
};

// Resolve when the action completes; reject when it fails.
export type ActionHandlers = {
  sendEmail: (inputs: SendEmailInputs) => Promise<void>;
  updateGrantStatus: (inputs: UpdateGrantStatusInputs) => Promise<void>;
};

export type SendEmailStep = BaseStep & {
  type: "sendEmail";
  inputs: SendEmailInputs;
};

export type UpdateGrantStatusStep = BaseStep & {
  type: "updateGrantStatus";
  inputs: UpdateGrantStatusInputs;
};

// A step is one of these two shapes, with inputs matching its action type.
export type WorkflowStep = SendEmailStep | UpdateGrantStatusStep;

// State belongs to one execution, separate from the reusable definition.
export type StepState =
  | { status: "pending" }
  | { status: "ready" }
  | { status: "running" }
  | StepResult;

export type StepResult =
  | { status: "succeeded" }
  | { status: "failed"; error: string }
  // blockedBy names a direct dependency; follow its result to find the failure.
  | { status: "blocked"; reason: string; blockedBy: string }
  | { status: "skipped"; reason: string };

// Returned once every step has succeeded, failed, been blocked, or been skipped.
export type WorkflowResult = {
  // Failed if any action failed, even if a recovery step succeeded.
  // Unselected conditional branches are skipped and do not fail the run.
  status: "succeeded" | "failed";
  steps: Record<string, StepResult>;
};
