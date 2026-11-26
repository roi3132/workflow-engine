import assert from "node:assert/strict";
import test from "node:test";
import { validateWorkflow } from "../validate-workflow.ts";

const email = (id, dependsOn = []) => ({
  id,
  type: "sendEmail",
  inputs: { to: "alice@example.com", subject: "Hello", body: "Example email" },
  dependsOn,
});

test("accepts empty workflows and dependencies listed after their dependents", () => {
  validateWorkflow({ steps: [] });
  const workflow = { steps: [email("c", ["a", "b"]), email("b"), email("a")] };
  const original = structuredClone(workflow);
  validateWorkflow(workflow);
  assert.deepEqual(workflow, original);
});

test("accepts the grant action", () => {
  validateWorkflow({ steps: [{
    id: "grant", type: "updateGrantStatus", dependsOn: [],
    inputs: { grantId: "grant-123", status: "example-status" },
  }] });
});

test("rejects duplicate IDs, missing references, and repeated dependencies", () => {
  assert.throws(() => validateWorkflow({ steps: [email("a"), email("a")] }), /Duplicate/);
  assert.throws(() => validateWorkflow({ steps: [email("a", ["missing"])] }), /missing step/);
  assert.throws(() => validateWorkflow({ steps: [email("a"), email("b", ["a", "a"])] }), /more than once/);
});

test("rejects self-dependencies and cycles, including disconnected cycles", () => {
  assert.throws(() => validateWorkflow({ steps: [email("a", ["a"])] }), /itself/);
  assert.throws(() => validateWorkflow({ steps: [
    email("independent"), email("a", ["b"]), email("b", ["c"]), email("c", ["a"]),
  ] }), /cycle/);
});

test("rejects malformed runtime data and action inputs", () => {
  for (const value of [null, {}, { steps: null }, { steps: [null] }]) {
    assert.throws(() => validateWorkflow(value));
  }
  for (const patch of [
    { id: " " }, { type: "unknown" }, { dependsOn: "a" }, { dependsOn: [42] },
    { inputs: null }, { inputs: { to: "alice@example.com", subject: "Hello" } },
    { type: "updateGrantStatus", inputs: { grantId: "g", status: " " } },
  ]) {
    assert.throws(() => validateWorkflow({ steps: [{ ...email("a"), ...patch }] }));
  }
});

test("validates dependency policies and requires prerequisites for conditional triggers", () => {
  for (const dependencyPolicy of [null, "unknown", 42, {}, []]) {
    assert.throws(() => validateWorkflow({ steps: [{ ...email("a"), dependencyPolicy }] }), /dependency policy/);
  }
  for (const dependencyPolicy of ["onFailure", "anyOf"]) {
    assert.throws(() => validateWorkflow({ steps: [{ ...email("a"), dependencyPolicy }] }), /requires dependencies/);
  }
  for (const dependencyPolicy of ["allSucceeded", "onFailure", "always", "anyOf"]) {
    validateWorkflow({ steps: [email("a"), { ...email("b", ["a"]), dependencyPolicy }] });
  }
});

test("cycles are invalid even when an anyOf edge could otherwise start a step", () => {
  assert.throws(() => validateWorkflow({ steps: [
    email("root"), { ...email("a", ["root", "b"]), dependencyPolicy: "anyOf" }, email("b", ["a"]),
  ] }), /cycle/);
});
