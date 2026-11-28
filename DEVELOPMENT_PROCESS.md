# Development Process and AI Collaboration

I used Codex throughout this assignment to discuss the design, implement code, review it, and test changes. I worked incrementally: I asked for explanations, challenged behavior that seemed incomplete, and revisited whether the resulting code was still simple enough.

The questions and prompts below are condensed paraphrases of our discussions, not exact quotes.

## 1. Understanding the problem before implementing it

My initial questions included:

- Where would this engine run in a real production system?
- Does the fact that a grant already exists in Slice’s system change our design?
- How should we represent workflow definitions, individual actions, and execution results?

We separated the reusable workflow definition from the state of each execution. The engine controls scheduling and records outcomes; action handlers perform the email or grant operation. An existing grant is referenced by ID, with its business rules belonging to the service responsible for grants.

We started with TypeScript types, followed by mock handlers, validation, and then the scheduler.

## 2. Understanding how concurrency actually happens

I asked whether `async` itself makes actions run in parallel, how the promise interface works, and where the code actually starts multiple steps together.

We clarified that concurrency comes from starting eligible actions without awaiting each one before starting the next. Promises let the engine observe their completion.

I proposed this concrete example to check my understanding:

```text
Email Roi → Update grant → Email Roi
                         → Email Einav
```

The two final emails should start independently after the grant update succeeds. We added success and failure examples, with simulated delays to make overlapping execution visible.

## 3. Reviewing correctness and readability

I asked Codex to review the project as a backend developer, checking architecture, bugs, and opportunities to make the code clearer.

The review found two defensive issues: validation could inspect a different object shape from the snapshot actually executed, and formatting an unusual thrown value could itself throw and disrupt failure handling.

I asked to fix those issues and clarify the handler contracts. Codex implemented the changes and regression tests. We kept workflow definitions, validation, scheduling, and actions separate.

## 4. Evaluating the scheduling tradeoff

I asked why repeatedly scanning all steps could become expensive, how a ready queue would improve that, and whether we should implement the improvement or document the simpler approach.

Initially, we kept the simpler implementation and documented its tradeoff. After further review, we implemented dependency counters, a reverse dependency map, and ready/completion queues.

I then asked how the queues work, where the dependency connections are built, and whether the structure is a tree. We established that it is a directed acyclic graph: a step can have multiple prerequisites and multiple dependents. Processing only the dependents affected by each completion gives **O(V + E)** graph bookkeeping.

## 5. Checking feedback against the actual assignment

When a review suggested additional features, I supplied the original assignment again so we could decide what was necessary.

We added configurable dependency policies—`allSucceeded`, `onFailure`, `always`, and `anyOf`—and documented production considerations. We left persistence, retries, timeouts, cancellation, and output passing as proposed extensions.

I also asked whether we should introduce NestJS. We kept the implementation in plain TypeScript because the exercise allowed it and the core engine did not require an HTTP layer.

## 6. Challenging failure behavior

While reviewing the code, I raised two specific concerns:

- A step prevented from running by an earlier failure would not trigger an `onFailure` notification attached to it.
- A single policy over the whole dependency list could not express “A succeeded AND B failed.”

We distinguished an action that **failed**, a step that was **blocked** by a dependency, and a branch that was **skipped** because its condition did not match. Treating every skipped branch as a failure would create false alerts.

We added explicit accepted outcomes per dependency. This supports mixed conditions and notifications that intentionally react to either failure or blocking.

## 7. Simplifying after adding functionality

After those changes, I asked whether all the added code was necessary and whether we could simplify it.

Codex unified the scheduling paths for both dependency formats, reduced four counters to two, and consolidated duplicated test setup. We retained validation and tests covering distinct failure and timing behavior.

The recurring principle in my questions was to understand each mechanism, check it against concrete examples and requirements, and then question the complexity it introduced.

## Consolidated working prompt

A consolidated prompt representing the approach we developed would be:

> Build a small TypeScript workflow engine incrementally, starting with its types. Separate definitions, execution state, validation, and action handlers. Support concurrent independent steps and explicit dependency outcomes. Explain the scheduling and failure behavior through concrete examples. Review correctness, test meaningful edge cases, and simplify duplicated logic. Keep production extensions clearly distinguished from the implemented assignment scope.

This is a retrospective summary of our working approach, rather than a single prompt used at the beginning.
