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
const condition = (stepId, accepts = ["succeeded"]) => ({ stepId, accepts });
const all = (id, dependsOn) => ({ ...email(id, dependsOn), combine: "all" });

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

test("failure blocks downstream work in reverse array order; independent work finishes", { timeout: 2000 }, async () => {
  const { engine, gates, calls } = controlledEngine(["a", "b", "c", "independent"]);
  const result = engine.run({ steps: [
    email("c", ["b"]), grant("b", ["a"]), email("a"), email("independent"),
  ] });
  gates.get("a").reject(new Error("Email unavailable"));
  gates.get("independent").resolve();
  const outcome = await result;
  assert.equal(outcome.status, "failed");
  assert.deepEqual(outcome.steps.a, { status: "failed", error: "Email unavailable" });
  assert.equal(outcome.steps.b.status, "blocked");
  assert.equal(outcome.steps.b.blockedBy, "a");
  assert.equal(outcome.steps.c.status, "blocked");
  assert.equal(outcome.steps.c.blockedBy, "b");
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
    assert.equal(result.steps.dependent.status, "blocked");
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

test("anyOf tolerates an early failure but blocks if failure prevents every success", { timeout: 2000 }, async () => {
  const { engine, gates, started, calls } = controlledEngine(["a", "b", "c", "blocked", "never"]);
  const result = engine.run({ steps: [
    email("a"), email("b"), conditional("c", ["a", "b"], "anyOf"),
    email("blocked", ["a"]), conditional("never", ["a", "blocked"], "anyOf"),
  ] });
  gates.get("a").reject(new Error("failed"));
  await nextTurn();
  assert.deepEqual(calls, ["a", "b"]);
  gates.get("b").resolve();
  await started.get("c").promise;
  gates.get("c").resolve();
  const outcome = await result;
  assert.equal(outcome.steps.c.status, "succeeded");
  assert.equal(outcome.steps.never.status, "blocked");
  assert.equal(outcome.steps.never.blockedBy, "a");
  assert.equal(outcome.status, "failed");
});

test("onFailure and always wait for all prerequisites, including blocked ones", { timeout: 2000 }, async () => {
  const { engine, gates, started, calls } = controlledEngine(["a", "b", "blocked", "recover", "cleanup"]);
  const result = engine.run({ steps: [
    conditional("cleanup", ["recover", "blocked"], "always"),
    conditional("recover", ["a", "b"], "onFailure"),
    email("blocked", ["a"]), email("a"), email("b"),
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
  assert.equal(outcome.steps.blocked.status, "blocked");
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

for (const format of ["strings", "conditions"]) {
  test(`long ${format} chains execute and propagate blocks without recursion`, { timeout: 5000 }, async () => {
    for (const fail of [false, true]) {
      let calls = 0;
      const engine = new WorkflowEngine({
        sendEmail: async () => { calls++; if (fail) throw new Error("failed"); },
        updateGrantStatus: async () => {},
      });
      const steps = Array.from({ length: 10000 }, (_, i) => {
        const dependencies = i ? [String(i - 1)] : [];
        return format === "strings" ? email(String(i), dependencies)
          : all(String(i), dependencies.map((id) => condition(id)));
      }).reverse();
      const result = await engine.run({ steps });
      assert.equal(calls, fail ? 1 : steps.length);
      assert.equal(result.steps["9999"].status, fail ? "blocked" : "succeeded");
      if (fail) assert.equal(result.steps["9999"].blockedBy, "9998");
    }
  });
}

for (const aFails of [false, true]) {
  for (const bFails of [false, true]) {
    test(`A success AND B failure: A fails=${aFails}, B fails=${bFails}`, { timeout: 2000 }, async () => {
      // Exercise both completion orders; matching the first edge never starts C.
      for (const order of [["a", "b"], ["b", "a"]]) {
        const { engine, gates, calls } = controlledEngine(["a", "b", "c"]);
        const result = engine.run({ steps: [
          all("c", [condition("a"), condition("b", ["failed"])]), email("a"), email("b"),
        ] });
        const settle = (id) => {
          if (id === "a" ? aFails : bFails) gates.get(id).reject(new Error(`${id} failed`));
          else gates.get(id).resolve();
        };
        settle(order[0]);
        await nextTurn();
        assert.equal(calls.includes("c"), false);
        settle(order[1]);
        gates.get("c").resolve();
        const outcome = await result;
        const shouldRun = !aFails && bFails;
        assert.equal(calls.filter((id) => id === "c").length, shouldRun ? 1 : 0);
        assert.equal(outcome.steps.c.status === "succeeded", shouldRun);
        assert.equal(outcome.status, aFails || bFails ? "failed" : "succeeded");
      }
    });
  }
}

test("alerts accept direct failures or transitive blocks, while onFailure remains direct", async () => {
  const calls = [];
  const engine = new WorkflowEngine({
    sendEmail: async ({ subject }) => { calls.push(subject); if (subject === "a") throw new Error("failure"); },
    updateGrantStatus: async () => {},
  });
  const outcome = await engine.run({ steps: [
    email("a"), email("b", ["a"]), all("c", [condition("b")]),
    all("direct-alert", [condition("a", ["failed", "blocked"])]),
    all("blocked-alert", [condition("c", ["failed", "blocked"])]),
    all("unused-condition", [condition("c", ["failed"])]),
    conditional("unused-policy", ["c"], "onFailure"),
    conditional("cleanup", ["c", "blocked-alert"], "always"),
  ] });
  assert.equal(outcome.steps.b.status, "blocked");
  assert.equal(outcome.steps.b.blockedBy, "a");
  assert.equal(outcome.steps.c.status, "blocked");
  assert.equal(outcome.steps.c.blockedBy, "b");
  assert.equal(outcome.steps["direct-alert"].status, "succeeded");
  assert.equal(outcome.steps["blocked-alert"].status, "succeeded");
  assert.equal(outcome.steps["unused-condition"].status, "skipped");
  assert.equal(outcome.steps["unused-policy"].status, "skipped");
  assert.equal(outcome.steps.cleanup.status, "succeeded");
  assert.equal(outcome.status, "failed");
  assert.deepEqual(new Set(calls), new Set(["a", "direct-alert", "blocked-alert", "cleanup"]));
});

test("unselected branches propagate skips without false failure/block alerts", async () => {
  const calls = [];
  const engine = new WorkflowEngine({
    sendEmail: async ({ subject }) => { calls.push(subject); }, updateGrantStatus: async () => {},
  });
  const outcome = await engine.run({ steps: [
    all("a", []), all("unused", [condition("a", ["failed"])]),
    email("child", ["unused"]), all("grandchild", [condition("child")]),
    conditional("no-winner", ["child", "grandchild"], "anyOf"),
    all("false-alert", [condition("no-winner", ["failed", "blocked"])]),
    all("skip-observer", [condition("unused", ["skipped"])]),
    conditional("cleanup", ["false-alert"], "always"),
  ] });
  for (const id of ["unused", "child", "grandchild", "no-winner", "false-alert"]) {
    assert.equal(outcome.steps[id].status, "skipped");
  }
  assert.equal(outcome.status, "succeeded");
  assert.deepEqual(new Set(calls), new Set(["a", "skip-observer", "cleanup"]));
});

test("all conditions fail fast and preserve the first decisive reason", { timeout: 2000 }, async () => {
  for (const fail of [false, true]) {
    const { engine, gates, started, calls } = controlledEngine(["a", "b", "c", "observer"]);
    const result = engine.run({ steps: [
      email("a"), email("b"),
      all("c", [condition("a", fail ? ["succeeded"] : ["failed"]), condition("b")]),
      all("observer", [condition("c", [fail ? "blocked" : "skipped"])]),
    ] });
    if (fail) gates.get("a").reject(new Error("failure"));
    else gates.get("a").resolve();
    // The observer can start while b is still running.
    await started.get("observer").promise;
    assert.equal(calls.includes("c"), false);
    gates.get("b").reject(new Error("later failure"));
    gates.get("observer").resolve();
    const outcome = await result;
    assert.equal(outcome.steps.c.status, fail ? "blocked" : "skipped");
    assert.match(outcome.steps.c.reason, /Dependency "a"/);
    if (fail) assert.equal(outcome.steps.c.blockedBy, "a");
  }
});

test("anyOf can succeed through a blocked branch and still waits when no winner exists", { timeout: 2000 }, async () => {
  for (const bFails of [false, true]) {
    const { engine, gates, calls } = controlledEngine(["a", "blocked", "b", "c", "observer"]);
    const result = engine.run({ steps: [
      email("a"), email("blocked", ["a"]), email("b"),
      conditional("c", ["blocked", "b"], "anyOf"),
      all("observer", [condition("c", ["blocked"])]),
    ] });
    gates.get("a").reject(new Error("failure"));
    await nextTurn();
    assert.deepEqual(calls, ["a", "b"]);
    if (bFails) gates.get("b").reject(new Error("failure"));
    else gates.get("b").resolve();
    gates.get("c").resolve();
    gates.get("observer").resolve();
    const outcome = await result;
    assert.equal(outcome.steps.c.status, bFails ? "blocked" : "succeeded");
    assert.equal(outcome.steps.observer.status, bFails ? "succeeded" : "skipped");
    if (bFails) assert.equal(outcome.steps.c.blockedBy, "blocked");
  }
});

test("condition arrays are snapshotted, and malformed conditions reject before execution", { timeout: 2000 }, async () => {
  const { engine, gates, calls } = controlledEngine(["a", "b"]);
  await assert.rejects(engine.run({ steps: [email("a"), all("b", [condition("a", ["running"])])] }));
  assert.deepEqual(calls, []);
  const workflow = { steps: [email("a"), all("b", [condition("a")])] };
  const result = engine.run(workflow);
  workflow.steps[1].dependsOn[0].accepts[0] = "failed";
  workflow.steps[1].dependsOn[0].stepId = "missing";
  gates.get("a").resolve();
  gates.get("b").resolve();
  assert.equal((await result).steps.b.status, "succeeded");
  assert.deepEqual(calls, ["a", "b"]);
});
