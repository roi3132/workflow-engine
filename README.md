# Slice workflow engine

A small TypeScript workflow engine with mock email and grant-status actions.
Users choose each step’s action, prerequisites, and dependency policy or individual
dependency conditions. Independent
steps run concurrently; failures are recorded and conditional branches determine
which downstream steps run.

## Architecture

```mermaid
flowchart TD
    Definition["Workflow definition<br/>Steps, inputs, dependencies, conditions"]
    Validation["Validation<br/>Check inputs, references, and cycles"]

    subgraph Engine["Workflow engine — in memory"]
        Scheduler["Scheduler<br/>Update counters and evaluate policies"]
        Ready["Ready queue<br/>Start eligible steps concurrently"]
        Completion["Execution state and completion queue<br/>Record success, failure, block, or skip"]
    end

    Email["Mock email handler"]
    Grant["Mock grant-status handler"]
    Result["Workflow result<br/>Overall status and per-step results"]

    Definition --> Validation
    Validation --> Scheduler
    Scheduler --> Ready
    Ready --> Email
    Ready --> Grant
    Email -->|Success or failure| Completion
    Grant -->|Success or failure| Completion
    Scheduler -->|Block or skip impossible branches| Completion
    Completion -->|Update direct dependents| Scheduler
    Completion -->|All steps finished| Result
```

This diagram shows the implemented single-process engine. Definitions declare
`dependsOn` links; the scheduler builds a reverse map of direct dependents so each
completion updates only affected steps. Both queues and all execution state are
local to one run. The production design later in this document is a proposed
extension.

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

The demo runs six workflows using mock actions only:

1. Three concurrent grant updates → one email, waiting for all three updates.
2. Two concurrent emails → one grant update, waiting for both emails.
3. Email Roi → update a grant → email Roi and Einav concurrently.
4. The same chain with a simulated grant-update failure, plus an independent
   email. The two dependent emails are blocked, and the independent email succeeds.
5. A failed grant update selects a failure email; `anyOf` and `always` demonstrate
   notification and completion branches.
6. A succeeds and B fails: a mixed condition selects a notification, and a blocked
   follow-up triggers a separate failure-or-block alert.

Each example first prints every step’s ID, action, prerequisites, and dependency
policy or conditions, followed by execution logs and the result (including blocked
and skipped steps).

Short simulated delays make overlapping actions visible: both final emails print
`START` before either prints `DONE` in the success example. Each run prints its
structured result. The failure example is intentional and returns a failed result;
it does not crash the demo. `example-status` is a placeholder, not a Slice business rule.

To configure a workflow, edit a `Workflow` object in `example-workflows.ts` or `demo.ts`. Give every step
a unique `id`, choose `sendEmail` or `updateGrantStatus`, supply its `inputs`, and
list prerequisite IDs in `dependsOn`, and optionally set `dependencyPolicy`.
The default is `allSucceeded`. Array order does not determine execution order.
Alternatively, use `{ stepId, accepts }` dependencies with `combine: "all"` to
specify a different set of accepted outcomes for each prerequisite.

Call `await engine.run(workflow)` to execute it. Invalid definitions reject before
any action starts; action failures are returned in the result. A run fails if any
action fails, even when a recovery branch succeeds. Skipped conditional branches
do not themselves fail a run. An empty workflow succeeds.

## Type checking and tests

```sh
npm run typecheck  # Check TypeScript types without generating JavaScript files.
npm test           # Run all tests in test/.
npm run check      # Run type checking followed by the tests.
```

[GitHub Actions](.github/workflows/ci.yml) runs `npm ci` and `npm run check`
on every push and pull request, using Node.js 22 on Ubuntu. The same checks can
be run locally with the commands above.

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
- [Development Process and AI Collaboration](DEVELOPMENT_PROCESS.md): summarizes the questions, design decisions, tradeoffs, and use of Codex throughout the assignment.

## Development process and AI collaboration

I included [DEVELOPMENT_PROCESS.md](DEVELOPMENT_PROCESS.md) to give reviewers
context about how I approached the assignment and how the solution evolved.
It follows the questions I asked about concurrency, graph scheduling, failure
handling, and implementation scope, alongside the decisions we made in response.
It also describes why we revisited the scheduler, distinguished blocked steps
from skipped branches, and simplified the code after adding functionality.

I used Codex for explanations, implementation, code review, and testing. The
document records how I guided that work through questions, concrete examples,
and challenges to the proposed behavior and complexity. It includes a
consolidated working prompt; the questions and prompt are retrospective
paraphrases, rather than a verbatim conversation transcript.

## Assignment coverage and design choices

| Requirement | Implementation |
| --- | --- |
| TypeScript structures and types | `types.ts`; strict compiler check |
| Mock email and grant-status actions | `action-handlers.ts`; both log their inputs |
| User-configurable steps and dependencies | Typed workflow objects with IDs and either a dependency policy or per-dependency conditions |
| Sequential, shared, and multiple dependencies | Completion counters and a ready queue |
| Concurrent independent steps | Eligible actions start without awaiting one another |
| Success/failure tracking | Per-step results plus an aggregate run status |
| Failures and dependent steps | Explicit policies and conditions, with separate failure, blocking, and unselected-branch outcomes |
| Runnable mock workflow | `npm run demo`; includes both assignment examples |

### Dependency policies

A legacy policy applies to the entire string `dependsOn` list for one step.
These definitions retain their execution timing; a failure preventing success
now produces `blocked` instead of `skipped`:

| Policy | Starts when | Does not run when |
| --- | --- | --- |
| `allSucceeded` (default) | Every prerequisite succeeds | First non-success: `blocked` for failed/blocked; `skipped` for skipped |
| `onFailure` | Every prerequisite finishes and at least one fails | `skipped` if all finish with no direct failures; blocked/skipped do not count as failed |
| `always` | Every prerequisite finishes, including failures, blocks, and skips | Never because of dependency outcomes |
| `anyOf` | The first prerequisite succeeds | After all finish without a success: `blocked` if any failed/blocked, otherwise `skipped` |

Roots may use `allSucceeded` or `always` and start immediately. `onFailure` and
`anyOf` require a nonempty dependency list. Policies inspect **direct** prerequisites;
a blocked step does not carry its ancestor’s failure into `onFailure`. Use explicit
`accepts: ["failed", "blocked"]` conditions for alerts that cover both outcomes.
`anyOf` starts once and does not cancel its other prerequisites. The run still
waits for every step to finish. Every definition must be a DAG, even with `anyOf`.

For example, attach a failure notification to a grant update:

```ts
{
  id: "notify-failure",
  type: "sendEmail",
  inputs: {
    to: "team@example.com",
    subject: "Grant update failed",
    body: "Please investigate.",
  },
  dependsOn: ["update-grant"],
  dependencyPolicy: "onFailure",
}
```

### Per-dependency conditions

For “A succeeded AND B failed,” use:

```ts
dependsOn: [
  { stepId: "A", accepts: ["succeeded"] },
  { stepId: "B", accepts: ["failed"] },
],
combine: "all",
```

Every condition must match; any one listed status satisfies that dependency.
Accepted statuses are `succeeded`, `failed`, `blocked`, and `skipped`.
Conditions require `combine: "all"` and cannot mix with string dependencies or
`dependencyPolicy`. An empty list starts immediately. Both forms undergo the
same ID and cycle validation. See `failureAwareDependencies` in
`example-workflows.ts` for a complete example.

To notify when B failed **or could not run because of a prior failure**, use:

```ts
dependsOn: [{ stepId: "B", accepts: ["failed", "blocked"] }],
combine: "all",
```

### Failure, blocking, and skipping

- `failed`: the action was attempted and threw or rejected.
- `blocked`: a dependency failed or was blocked, and its rejected outcome
  prevented a success condition from matching. `blockedBy` names the direct
  dependency; follow that step's result to trace the original failure.
- `skipped`: the branch condition did not match, without that success-blocking
  cause. For example, a failure-only branch after a successful action is skipped.

For explicit conditions and `allSucceeded`, the first incompatible completion
settles the step permanently. Rejected failed/blocked outcomes produce `blocked`
only if success was accepted; other mismatches produce `skipped`. Completion order
can therefore determine the recorded outcome when multiple conditions reject.
For `anyOf`, `blockedBy` is the first failed/blocked prerequisite when none succeeds.

Blocking propagates through success dependencies. Unselected failure branches
and their ordinary descendants remain skipped, avoiding false failure/block alerts.
An alert or recovery that accepts a blocked result can run and unblock its own
success dependencies by succeeding.

Blocked and skipped actions never started. A successful failure notification
does not erase the original action failure. The aggregate run fails if any
action failed, while per-step results distinguish all four terminal outcomes.

Definitions, handlers, and execution state are separate so the same engine can
run different workflows and the same definition can be reused. A function call
is the interface for this exercise; NestJS is optional in the task.
Concurrency overlaps asynchronous waiting; it does not move CPU-heavy work to
separate threads.

### Scheduling algorithm

Validation uses Kahn’s topological algorithm: enqueue roots, decrement direct
dependents’ prerequisite counts, and reject if some vertices cannot be visited.

Execution builds a reverse adjacency list with accepted statuses on every edge.
String dependencies accept failures for `onFailure` and successes otherwise;
explicit conditions provide their own statuses. The scheduler tracks remaining
and matched prerequisite counts, plus the first blocking dependency. `always`
uses only the remaining count. Each terminal step adds one completion to a
queue. Processing that completion updates only its direct dependents and makes
an O(1) policy decision per edge. Eligible steps enter the ready queue and are
marked ready immediately, preventing duplicate scheduling. Impossible branches
are blocked or skipped and enter the completion queue themselves, so failure propagation
is iterative rather than recursive.

Handlers start without awaiting each other. Individual completions wake the
scheduler through a single notification promise; it does not repeatedly attach
`Promise.race` listeners to every running action. Queues use advancing indices,
not array shifts. Each step is scheduled or skipped once and each edge is visited
at most once during execution. Graph bookkeeping takes **O(V + E) time and space**,
excluding workflow snapshot/input size and action execution time.

Tests include both assignment examples, policy combinations, early `anyOf`
execution, mixed dependency outcomes in both completion orders, failure/block
alerts, unselected branches without false alerts, synchronous failures, isolated
concurrent runs, malformed definitions, and 10,000-step reverse-ordered chains
using both dependency forms.

## Production design for the interview

The following is a proposed extension, not functionality implemented in this
in-memory exercise.

### Services and storage

Start with an API service and separate worker processes. The API validates and
versions definitions and creates runs. Workers execute email and grant actions;
a coordinator advances dependency state after completions. Initially the
coordinator can be a module in the worker service, rather than another deployment.
Keep external email delivery behind an adapter, and grant changes behind the
owning domain service so business validation stays in one place.

Use PostgreSQL as the durable source of truth, with tables for workflow versions,
runs, step runs, attempts, and an outbox. Store an immutable definition snapshot
for each run, plus status, timestamps, attempt number, error, and optional output
references. Keep large documents in object storage and store references in the DB.
For a first deployment, workers could claim jobs from a DB-backed work queue;
introduce a managed message queue such as SQS when queue isolation and independent
scaling justify it. A queue should carry run/step IDs, not be the sole record of
workflow progress.

Commit a step’s completion, eligible dependent state transitions, and outbox
messages in one transaction. An outbox dispatcher publishes work; workers claim
it using conditional state transitions and expiring leases. A unique run/step
identity and attempt token prevent duplicate scheduling and stale workers from
committing results. A recovery process finds expired leases and incomplete runs
after crashes. Dependency decisions must be atomic when multiple parents finish
concurrently, especially for `anyOf`.

Treat work delivery as at least once. Use a stable idempotency key per logical
step for external effects, reusing it across attempts. Grant updates can enforce
that key in the owning service. Email requires provider-side deduplication or
reconciliation: a crash after sending but before recording success creates an
ambiguous outcome, so the engine alone cannot promise exactly-once delivery.

### User and API interface

Provide a workflow editor with action forms, prerequisite connections, and a
policy selector using plain labels such as “all succeed” or “any fails after all
finish,” with an advanced option for individual dependency outcomes. Show missing references and cycles before saving; validate again on the
server. Save edits as new versions so active runs retain their original behavior.

A possible API is `POST /workflows`, `POST /workflows/:id/runs`,
`GET /runs/:id`, and `GET /runs/:id/events`, with explicit authorization for
editing definitions and starting runs. Run creation should accept an idempotency
key. A run view shows graph state, failures, blocked/skipped reasons, attempts, and an
event timeline. Polling is enough initially; server-sent events could provide
live updates. Restrict access by tenant and role, and redact email/document
content from logs and errors.

### Useful features and implementation tradeoffs

| Feature | Proposed implementation and key decision |
| --- | --- |
| Retries | Per-step maximum attempts, exponential backoff with jitter, and classification of retryable errors. Dependents see failure only after attempts are exhausted. Require idempotent actions before retrying side effects. |
| Timeouts | Per-attempt deadline and an abort signal passed to handlers. A timeout records an outcome but cannot guarantee an external request stopped; fence late results and reconcile ambiguous effects. |
| Concurrency limits | Bound ready-queue dispatch locally; use shared quotas for multiple workers and per-tenant/provider limits to avoid flooding downstream services. |
| Cancellation | Persist cancellation intent, stop dispatching pending work, request cooperative abort of active handlers, and define whether cleanup steps still run. Already completed effects need explicit compensation, not an assumed rollback. |
| Persistence and recovery | Durable step state, transactional outbox, leases, and restart reconciliation as described above; saving a final result alone cannot resume a crashed run. |
| Data flow | Versioned output schemas and serializable input bindings to predecessor outputs, checked before dispatch. Define missing-output behavior for skipped/failed parents and which winner supplies `anyOf` inputs. |
| Timestamps and events | Record start/end times and attempt events; measure durations with a monotonic clock within a process. Persist lifecycle events for audit and expose metrics for queue delay, execution latency, retries, and failures. |
| Human approval and compensation | Durable waiting states resumed by authorized signals; explicit compensating actions for business effects that must be reversed. |

These are interview design topics from the exercise, not prerequisites for the
requested mock implementation. A production project should also evaluate a
durable workflow platform against maintaining a custom coordinator.

## Current limitations

Execution state is in memory and cannot recover after a crash. There are no
retries, timeouts, concurrency limits, cancellation, or persistence. A handler
that never settles can prevent run completion. Handlers return `void`; there is
no output binding, timing metadata, or lifecycle event history. Grant statuses
are not restricted to a business-defined list, and email inputs are checked for
nonempty strings, not deliverability. These limitations are explicit and separate
from the implemented dependency policies and failure handling.
