# Slice workflow engine

A small TypeScript workflow engine with mock email and grant-status actions.
Steps start when all their dependencies succeed. Independent steps can run
concurrently; failed or skipped dependencies cause downstream steps to be skipped.

## Requirements and setup

- Node.js 22.6.0 or newer, with npm.
- TypeScript and Node.js type definitions are development dependencies listed
  in `package.json`. No global TypeScript installation is required.

Install the project's locked dependencies:

```sh
npm ci
```

`package-lock.json` records the exact dependency versions for reproducible installs.
When intentionally changing dependencies, use `npm install` and keep the updated
lockfile with the project.

## Run the examples

```sh
npm run demo
```

The demo runs four workflows using mock actions only:

1. Three concurrent grant updates → one email, waiting for all three updates.
2. Two concurrent emails → one grant update, waiting for both emails.
3. Email Roi → update a grant → email Roi and Einav concurrently.
4. The same chain with a simulated grant-update failure, plus an independent
   email. The two dependent emails are skipped, and the independent email succeeds.

Short simulated delays make overlapping actions visible: both final emails print
`START` before either prints `DONE` in the success example. Each run prints its
structured result. The failure example is intentional and returns a failed result;
it does not crash the demo. `example-status` is a placeholder, not a Slice business rule.

To configure a workflow, edit a `Workflow` object in `example-workflows.ts` or `demo.ts`. Give every step
a unique `id`, choose `sendEmail` or `updateGrantStatus`, supply its `inputs`, and
list prerequisite IDs in `dependsOn`. An empty list means it can start immediately.
All prerequisites must succeed. Array order does not determine execution order.

Call `await engine.run(workflow)` to execute it. Invalid definitions reject before
any action starts; action failures are returned in the result. A run succeeds only
if every step succeeds, and an empty workflow succeeds.

## Type checking and tests

```sh
npm run typecheck  # Check TypeScript types without generating JavaScript files.
npm test           # Run all tests in test/.
npm run check      # Run type checking followed by the tests.
```

The local TypeScript compiler (`tsc`) checks the source using the strict settings
in `tsconfig.json`. `@types/node` describes Node.js APIs to the compiler.

Tests run with Node's `--experimental-strip-types` flag, which removes TypeScript
annotations so Node can execute the source directly. This does not check types,
which is why the separate compiler check matters. Some Node versions print an
experimental-feature warning. Tests are JavaScript `.mjs` files and are checked
by execution, not by the TypeScript compiler.

## Project files

- `types.ts`: workflow definitions, action inputs and handler contracts, step states, and run results.
- `action-handlers.ts`: mock actions that log instead of sending emails or changing grants.
- `validate-workflow.ts`: runtime input and dependency-graph validation.
- `workflow-engine.ts`: scheduling and result tracking.
- `demo.ts`: runnable success and failure examples with simulated delays.
- `example-workflows.ts`: both example dependency patterns from the assignment.
- `test/`: validation and engine tests, including the Roi email → grant update → Roi and Einav emails example.

## Assignment coverage and design choices

| Requirement | Implementation |
| --- | --- |
| TypeScript structures and types | `types.ts`; strict compiler check |
| Mock email and grant-status actions | `action-handlers.ts`; both log their inputs |
| User-configurable steps and dependencies | Typed workflow objects with IDs and `dependsOn` lists |
| Sequential, shared, and multiple dependencies | Scheduler checks each step's prerequisites |
| Concurrent independent steps | Eligible actions start without awaiting one another |
| Success/failure tracking | Per-step results plus an aggregate run status |
| Failures and dependent steps | Failed/skipped prerequisites skip downstream work; independent branches continue |
| Runnable mock workflow | `npm run demo`; includes both assignment examples |

The dependency policy is **all prerequisites must succeed**. Failed actions were
attempted; skipped actions never started. There are no alternative dependency
conditions in this version. A function call is the user interface for the exercise;
NestJS, an HTTP API, and a visual editor are not necessary to configure or run it.

Definitions, handlers, and execution state are separate so the same engine can
run different workflows and the same definition can be reused. `Promise.race`
wakes the scheduler on individual completions. Concurrency overlaps asynchronous
waiting; it does not move CPU-heavy work to separate threads.

### Scheduling approach and tradeoff

This exercise uses repeated graph scans to keep the dependency rules easy to
inspect and test. Validation repeatedly removes steps whose prerequisites have
already been removed. During execution, the scheduler checks pending steps
against the current states of their prerequisites. This directly expresses both
readiness and skip propagation, with little additional bookkeeping. The small
example workflows make this a reasonable tradeoff.

The cost is repeated work as workflows grow. For a reverse-ordered chain of `V`
steps, validation inspects `V + (V - 1) + ... + 1` steps, giving quadratic
`O(V²)` work. The scheduler also scans the full step array after completions, so
a sequential chain can require quadratic work regardless of array order. This
is orchestration overhead, separate from the time spent executing actions.

For larger workflows, the next optimization would be dependency counts, a map
from each step to its direct dependents, and a ready queue. On success, only the
direct dependents' counts would be decremented; reaching zero would enqueue a
step. With efficient queue and completion handling, graph bookkeeping can take
`O(V + E)` work, where `E` is the number of dependency links. Validation can use
the same queue-based topological approach to detect cycles. Execution would also
need explicit failure propagation and guards against duplicate scheduling or
skipping. That extra bookkeeping is worth adding when workflow size or profiling
shows that repeated scans matter; it is deferred here to keep the exercise
implementation straightforward.

## Current limitations

Execution state is stored in memory. This version handles action failures while
running, but does not recover workflows after a process crash. It has no retries,
timeouts, or concurrency limit; an action that never settles can prevent completion.
Grant status values are not restricted to a business-defined list yet. Email inputs
are checked for non-empty strings, not deliverability.
