import type { Workflow } from "./types.ts";

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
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
    if (!Array.isArray(step.dependsOn) || !step.dependsOn.every(isNonEmptyString)) {
      throw new Error(`Step "${step.id}" must have a dependsOn array of non-empty strings.`);
    }
    if (new Set(step.dependsOn).size !== step.dependsOn.length) {
      throw new Error(`Step "${step.id}" lists the same dependency more than once.`);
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

    dependenciesById.set(step.id, step.dependsOn);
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

  // Repeatedly remove steps whose prerequisites have already been removed.
  // If any remain, they are trapped in a cycle or depend on one.
  const remaining = new Map(dependenciesById);
  while (remaining.size > 0) {
    let madeProgress = false;
    for (const [id, dependencies] of remaining) {
      if (dependencies.every((dependency) => !remaining.has(dependency))) {
        remaining.delete(id);
        madeProgress = true;
      }
    }
    if (!madeProgress) {
      throw new Error(`Workflow contains a dependency cycle; blocked steps: ${[...remaining.keys()].join(", ")}.`);
    }
  }
}
