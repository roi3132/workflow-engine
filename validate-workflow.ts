import type { DependencyCondition, Workflow } from "./types.ts";

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isDependencyCondition(value: unknown): value is DependencyCondition {
  if (!isObject(value) || !isNonEmptyString(value.stepId) || !Array.isArray(value.accepts)) return false;
  return value.accepts.length > 0 &&
    new Set(value.accepts).size === value.accepts.length &&
    [...value.accepts].every((status) => ["succeeded", "failed", "blocked", "skipped"].includes(status));
}

// TypeScript checks code during development. This checks actual runtime data.
// Returning normally means the value is a valid Workflow; invalid data throws.
export function validateWorkflow(value: unknown): asserts value is Workflow {
  if (!isObject(value) || !Array.isArray(value.steps)) {
    throw new Error("Workflow must contain a steps array.");
  }

  const dependenciesById = new Map<string, string[]>();

  // First check each step and collect IDs, regardless of their array order.
  for (const step of value.steps) {
    if (!isObject(step) || !isNonEmptyString(step.id)) {
      throw new Error("Every step must have a non-empty string ID.");
    }
    if (dependenciesById.has(step.id)) {
      throw new Error(`Duplicate step ID: "${step.id}".`);
    }
    if (!Array.isArray(step.dependsOn)) {
      throw new Error(`Step "${step.id}" must have a dependsOn array.`);
    }
    const dependencies: string[] = [];
    if (step.combine !== undefined) {
      if (step.combine !== "all") {
        throw new Error(`Step "${step.id}" has an unsupported dependency combine mode.`);
      }
      if (step.dependencyPolicy !== undefined) {
        throw new Error(`Step "${step.id}" cannot combine dependency conditions with a dependency policy.`);
      }
    }
    for (const dependency of step.dependsOn) {
      if (step.combine === "all") {
        if (!isDependencyCondition(dependency)) {
          throw new Error(`Step "${step.id}" requires dependency conditions with a stepId and unique terminal accepts statuses.`);
        }
        dependencies.push(dependency.stepId);
      } else {
        if (!isNonEmptyString(dependency)) {
          throw new Error(`Step "${step.id}" requires string dependencies, or conditions with combine "all".`);
        }
        dependencies.push(dependency);
      }
    }
    if (new Set(dependencies).size !== dependencies.length) {
      throw new Error(`Step "${step.id}" lists the same dependency more than once.`);
    }
    if (step.dependencyPolicy !== undefined &&
        !["allSucceeded", "onFailure", "always", "anyOf"].includes(step.dependencyPolicy as string)) {
      throw new Error(`Step "${step.id}" has an unsupported dependency policy.`);
    }
    if (step.dependsOn.length === 0 &&
        (step.dependencyPolicy === "onFailure" || step.dependencyPolicy === "anyOf")) {
      throw new Error(`Step "${step.id}" requires dependencies for ${step.dependencyPolicy}.`);
    }
    if (!isObject(step.inputs)) {
      throw new Error(`Step "${step.id}" must have an inputs object.`);
    }

    switch (step.type) {
      case "sendEmail":
        if (![step.inputs.to, step.inputs.subject, step.inputs.body].every(isNonEmptyString)) {
          throw new Error(`Email step "${step.id}" requires non-empty to, subject, and body strings.`);
        }
        break;
      case "updateGrantStatus":
        if (![step.inputs.grantId, step.inputs.status].every(isNonEmptyString)) {
          throw new Error(`Grant step "${step.id}" requires non-empty grantId and status strings.`);
        }
        break;
      default:
        throw new Error(`Step "${step.id}" has an unsupported action type.`);
    }

    dependenciesById.set(step.id, dependencies);
  }

  // Only check references once all IDs are known.
  for (const [id, dependencies] of dependenciesById) {
    for (const dependency of dependencies) {
      if (dependency === id) {
        throw new Error(`Step "${id}" cannot depend on itself.`);
      }
      if (!dependenciesById.has(dependency)) {
        throw new Error(`Step "${id}" depends on missing step "${dependency}".`);
      }
    }
  }

  // Kahn's topological traversal: visit each vertex and edge once.
  const remaining = new Map([...dependenciesById].map(([id, deps]) => [id, deps.length]));
  const dependents = new Map([...dependenciesById.keys()].map((id) => [id, [] as string[]]));
  const queue: string[] = [];
  for (const [id, dependencies] of dependenciesById) {
    if (dependencies.length === 0) queue.push(id);
    for (const dependency of dependencies) dependents.get(dependency)!.push(id);
  }
  for (let head = 0; head < queue.length; head++) {
    for (const id of dependents.get(queue[head])!) {
      const count = remaining.get(id)! - 1;
      remaining.set(id, count);
      if (count === 0) queue.push(id);
    }
  }
  if (queue.length !== dependenciesById.size) {
    const blocked = [...remaining].filter(([, count]) => count > 0).map(([id]) => id);
    throw new Error(`Workflow contains a dependency cycle; blocked steps: ${blocked.join(", ")}.`);
  }
}
