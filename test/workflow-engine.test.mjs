import assert from "node:assert/strict";
import test from "node:test";
import { WorkflowEngine } from "../workflow-engine.ts";
import { threeGrantsThenEmail, twoEmailsThenGrant } from "../example-workflows.ts";
import { setImmediate as nextTurn } from "node:timers/promises";

const email = (id, dependsOn = []) => ({
  id, type: "sendEmail", dependsOn,
  inputs: { to: `${id}@example.com`, subject: id, body: "Mock email" },
});
const grant = (id, dependsOn = []) => ({
  id, type: "updateGrantStatus", dependsOn,
  inputs: { grantId: id, status: "example-status" },
});

// Gates let each test choose exactly when an action finishes.
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function controlledEngine(ids) {
  const gates = new Map(ids.map((id) => [id, deferred()]));
  const started = new Map(ids.map((id) => [id, deferred()]));
  const calls = [];
  const handle = (id) => {
    calls.push(id);
    started.get(id).resolve();
    return gates.get(id).promise;
  };
  const engine = new WorkflowEngine({
    sendEmail: (inputs) => handle(inputs.subject),
    updateGrantStatus: (inputs) => handle(inputs.grantId),
  });
  return { engine, gates, started, calls };
}

// Exercise the exact exported workflows used by the demo, not copies of them.
for (const [name, workflow] of [
  ["three grants before one email", threeGrantsThenEmail],
  ["two concurrent emails before one grant", twoEmailsThenGrant],
]) {
  test(`assignment example: ${name}`, { timeout: 2000 }, async () => {
    const actionKey = (step) => step.type === "sendEmail" ? step.inputs.subject : step.inputs.grantId;
    const roots = workflow.steps.filter((step) => step.dependsOn.length === 0).map(actionKey);
    const dependent = actionKey(workflow.steps.find((step) => step.dependsOn.length > 0));
    const { engine, gates, started, calls } = controlledEngine([...roots, dependent]);
    const result = engine.run(workflow);

    // Every root starts before we allow ANY of them to finish.
    assert.deepEqual(calls, roots);
    for (const root of roots.slice(0, -1)) gates.get(root).resolve();
    await nextTurn(); // Allow the scheduler to react to those completions.
    assert.equal(calls.includes(dependent), false);

    gates.get(roots.at(-1)).resolve();
    await started.get(dependent).promise;
    gates.get(dependent).resolve();
    const outcome = await result;
    assert.equal(outcome.status, "succeeded");
    assert.equal(calls.filter((id) => id === dependent).length, 1);
    assert.ok(Object.values(outcome.steps).every((step) => step.status === "succeeded"));
  });
}

test("Roi email → grant → Roi and Einav emails", { timeout: 2000 }, async () => {
  const { engine, gates, started, calls } = controlledEngine(["roi-before", "grant", "roi-after", "einav"]);
  const resultPromise = engine.run({ steps: [
    email("roi-before"), grant("grant", ["roi-before"]),
    email("roi-after", ["grant"]), email("einav", ["grant"]),
  ] });
  assert.deepEqual(calls, ["roi-before"]);
  gates.get("roi-before").resolve();
  await started.get("grant").promise;
  assert.deepEqual(calls, ["roi-before", "grant"]);
  gates.get("grant").resolve();
  await Promise.all([started.get("roi-after").promise, started.get("einav").promise]);
  assert.deepEqual(calls, ["roi-before", "grant", "roi-after", "einav"]);
  gates.get("roi-after").resolve();
  gates.get("einav").resolve();
  assert.equal((await resultPromise).status, "succeeded");
});

test("starts a dependent while unrelated work is still running", { timeout: 2000 }, async () => {
  const { engine, gates, started, calls } = controlledEngine(["a", "b", "c"]);
  const result = engine.run({ steps: [email("a"), email("b"), grant("c", ["a"])] });
  assert.deepEqual(calls, ["a", "b"]);
  gates.get("a").resolve();
  await started.get("c").promise;
  assert.deepEqual(calls, ["a", "b", "c"]);
  gates.get("b").resolve();
  gates.get("c").resolve();
  await result;
});

test("waits for all prerequisites and launches a shared dependent once", { timeout: 2000 }, async () => {
  const { engine, gates, started, calls } = controlledEngine(["a", "b", "c", "d"]);
  const result = engine.run({ steps: [
    grant("c", ["a", "b"]), email("d", ["a"]), email("a"), email("b"),
  ] });
  gates.get("a").resolve();
  await started.get("d").promise;
  assert.equal(calls.includes("c"), false);
  gates.get("b").resolve();
  gates.get("d").resolve();
  await started.get("c").promise;
  gates.get("c").resolve();
  await result;
  assert.equal(calls.filter((id) => id === "c").length, 1);
});

test("failure skips downstream work in reverse array order; independent work finishes", { timeout: 2000 }, async () => {
  const { engine, gates, calls } = controlledEngine(["a", "b", "c", "independent"]);
  const result = engine.run({ steps: [
    email("c", ["b"]), grant("b", ["a"]), email("a"), email("independent"),
  ] });
  gates.get("a").reject(new Error("Email unavailable"));
  gates.get("independent").resolve();
  const outcome = await result;
  assert.equal(outcome.status, "failed");
  assert.deepEqual(outcome.steps.a, { status: "failed", error: "Email unavailable" });
  assert.equal(outcome.steps.b.status, "skipped");
  assert.equal(outcome.steps.c.status, "skipped");
  assert.equal(outcome.steps.independent.status, "succeeded");
  assert.deepEqual(calls, ["a", "independent"]);
});

test("captures synchronous throws and non-Error rejections", async () => {
  const engine = new WorkflowEngine({
    sendEmail: () => { throw new Error("Synchronous failure"); },
    updateGrantStatus: () => Promise.reject("Grant unavailable"),
  });
  const result = await engine.run({ steps: [email("a"), grant("b")] });
  assert.equal(result.steps.a.error, "Synchronous failure");
  assert.equal(result.steps.b.error, "Grant unavailable");
});

const unreadableError = new Error("Original failure");
Object.defineProperty(unreadableError, "message", {
  get() { throw new Error("Cannot read message"); },
});

for (const [name, failure] of [
  ["a null-prototype object", Object.create(null)],
  ["an object with throwing string conversion", { toString() { throw new Error("Cannot convert"); } }],
  ["an Error with a throwing message getter", unreadableError],
]) {
  test(`isolates failure when a handler rejects with ${name}`, async () => {
    const calls = [];
    const engine = new WorkflowEngine({
      sendEmail: async ({ subject }) => {
        calls.push(subject);
        if (subject === "a") throw failure;
      },
      updateGrantStatus: async () => {},
    });
    const result = await engine.run({ steps: [
      email("a"), email("dependent", ["a"]), email("independent"),
    ] });
    assert.equal(result.status, "failed");
    assert.deepEqual(result.steps.a, {
      status: "failed", error: "Action failed with an unreadable error.",
    });
    assert.equal(result.steps.dependent.status, "skipped");
    assert.equal(result.steps.independent.status, "succeeded");
    assert.deepEqual(calls, ["a", "independent"]);
  });
}

test("validates the cloned definition before any action starts", async () => {
  const inheritedStep = email("inherited");
  delete inheritedStep.type;
  Object.setPrototypeOf(inheritedStep, { type: "sendEmail" });
  const calls = [];
  const engine = new WorkflowEngine({
    sendEmail: async ({ subject }) => { calls.push(subject); },
    updateGrantStatus: async () => {},
  });

  await assert.rejects(engine.run({ steps: [
    email("independent"), inheritedStep, email("dependent", ["inherited"]),
  ] }), /unsupported action type/);
  assert.deepEqual(calls, []);
});

test("caller mutations do not change an active run", { timeout: 2000 }, async () => {
  const { engine, gates, started, calls } = controlledEngine(["a", "b"]);
  const workflow = { steps: [email("a"), email("b", ["a"])] };
  const result = engine.run(workflow);
  workflow.steps[1].inputs.subject = "changed";
  workflow.steps[1].dependsOn.push("missing");
  workflow.steps.length = 0;

  gates.get("a").resolve();
  await started.get("b").promise;
  gates.get("b").resolve();
  assert.equal((await result).status, "succeeded");
  assert.deepEqual(calls, ["a", "b"]);
});

test("validates the whole graph before calling any handler", async () => {
  const { engine, calls } = controlledEngine(["a"]);
  await assert.rejects(engine.run({ steps: [email("a"), email("b", ["missing"])] }), /missing/);
  assert.deepEqual(calls, []);
});

test("empty runs succeed and repeated concurrent runs have separate state", async () => {
  let calls = 0;
  const engine = new WorkflowEngine({
    sendEmail: async () => { calls++; }, updateGrantStatus: async () => {},
  });
  assert.deepEqual(await engine.run({ steps: [] }), { status: "succeeded", steps: {} });
  const workflow = { steps: [email("__proto__")] };
  const original = structuredClone(workflow);
  const [first, second] = await Promise.all([engine.run(workflow), engine.run(workflow)]);
  assert.equal(calls, 2);
  assert.deepEqual(workflow, original);
  assert.equal(first.steps.__proto__.status, "succeeded");
  assert.notEqual(first.steps, second.steps);
});

const conditional = (id, dependsOn, dependencyPolicy) => ({
  ...email(id, dependsOn), dependencyPolicy,
});

test("anyOf starts on first success, once, while other prerequisites still run", { timeout: 2000 }, async () => {
  const { engine, gates, started, calls } = controlledEngine(["a", "b", "c"]);
  const result = engine.run({ steps: [conditional("c", ["a", "b"], "anyOf"), email("a"), email("b")] });
  gates.get("a").resolve();
  await started.get("c").promise;
  assert.deepEqual(calls, ["a", "b", "c"]);
  gates.get("c").resolve();
  gates.get("b").resolve();
  assert.equal((await result).status, "succeeded");
  assert.equal(calls.filter((id) => id === "c").length, 1);
});

test("anyOf tolerates an early failure but skips if every prerequisite is unsuccessful", { timeout: 2000 }, async () => {
  const { engine, gates, started, calls } = controlledEngine(["a", "b", "c", "skipped", "never"]);
  const result = engine.run({ steps: [
    email("a"), email("b"), conditional("c", ["a", "b"], "anyOf"),
    email("skipped", ["a"]), conditional("never", ["a", "skipped"], "anyOf"),
  ] });
  gates.get("a").reject(new Error("failed"));
  await nextTurn();
  assert.deepEqual(calls, ["a", "b"]);
  gates.get("b").resolve();
  await started.get("c").promise;
  gates.get("c").resolve();
  const outcome = await result;
  assert.equal(outcome.steps.c.status, "succeeded");
  assert.equal(outcome.steps.never.status, "skipped");
  assert.equal(outcome.status, "failed");
});

test("onFailure and always wait for all prerequisites, including skipped ones", { timeout: 2000 }, async () => {
  const { engine, gates, started, calls } = controlledEngine(["a", "b", "skipped", "recover", "cleanup"]);
  const result = engine.run({ steps: [
    conditional("cleanup", ["recover", "skipped"], "always"),
    conditional("recover", ["a", "b"], "onFailure"),
    email("skipped", ["a"]), email("a"), email("b"),
  ] });
  gates.get("a").reject(new Error("failed"));
  await nextTurn();
  assert.deepEqual(calls, ["a", "b"]);
  gates.get("b").resolve();
  await started.get("recover").promise;
  assert.equal(calls.includes("cleanup"), false);
  gates.get("recover").resolve();
  await started.get("cleanup").promise;
  gates.get("cleanup").resolve();
  const outcome = await result;
  assert.equal(outcome.steps.cleanup.status, "succeeded");
  assert.equal(outcome.steps.skipped.status, "skipped");
  assert.equal(outcome.status, "failed"); // Recovery does not erase the original failure.
});

test("unselected failure branches do not fail a successful run; skipped is not failed", async () => {
  const calls = [];
  const engine = new WorkflowEngine({
    sendEmail: async ({ subject }) => { calls.push(subject); }, updateGrantStatus: async () => {},
  });
  const outcome = await engine.run({ steps: [
    email("a"), conditional("unused", ["a"], "onFailure"),
    conditional("also-unused", ["unused"], "onFailure"),
    conditional("cleanup", ["also-unused"], "always"),
    conditional("root", [], "always"),
  ] });
  assert.equal(outcome.status, "succeeded");
  assert.equal(outcome.steps.unused.status, "skipped");
  assert.equal(outcome.steps["also-unused"].status, "skipped");
  assert.deepEqual(calls, ["a", "root", "cleanup"]);
});

test("explicit allSucceeded waits for every successful prerequisite", { timeout: 2000 }, async () => {
  const { engine, gates, started, calls } = controlledEngine(["a", "b", "c"]);
  const result = engine.run({ steps: [email("a"), email("b"), conditional("c", ["a", "b"], "allSucceeded")] });
  gates.get("a").resolve();
  await nextTurn();
  assert.equal(calls.includes("c"), false);
  gates.get("b").resolve();
  await started.get("c").promise;
  gates.get("c").resolve();
  assert.equal((await result).status, "succeeded");
});

test("long reverse-ordered chains execute and propagate skips without recursion", { timeout: 5000 }, async () => {
  for (const fail of [false, true]) {
    let calls = 0;
    const engine = new WorkflowEngine({
      sendEmail: async () => { calls++; if (fail) throw new Error("failed"); },
      updateGrantStatus: async () => {},
    });
    const steps = Array.from({ length: 10000 }, (_, i) => email(String(i), i ? [String(i - 1)] : [])).reverse();
    const result = await engine.run({ steps });
    assert.equal(calls, fail ? 1 : steps.length);
    assert.equal(result.steps["9999"].status, fail ? "skipped" : "succeeded");
  }
});
