# `mutation-test` spec

## What it does and why

Coverage proves a branch ran. The unowned-IO net proves every output was claimed by an assertion. Neither
proves a test fails when the code changes. A **surviving mutant** (a deliberate small change to the
source, such as `>=` to `>`, that no test notices) is a gap even with full coverage and full ownership.

`mutation-test` is an **oracle-strength audit**: the mechanical twin of blind-test, self-audit and
peer-review, which only rely on judgment. It finds survivors and has an agent close each one by adding
or tightening scenarios. On Telem's black-box suites a survivor means "the source changed and no
user-observable assertion noticed".

What it is not:

- **Not a score.** No mutation-score target, ever. Chasing one over-fits tests to the implementation and
  fights the black-box principle. The output is test changes and a short list for a human.
- **Not a correctness check on production code.** The suite characterizes what the code does, so a
  survivor that exposes a suspected bug is still killed (pinning current behavior), with a bug note in
  the flow's notes.
- **Not fake-drift detection.** A dependency changing behavior changes no source line, so no mutant
  exists. That stays with [documented behaviors](../fakes.md#11-discover-faked-behaviors) and parity.

## Invariants

- **After coverage.** On uncovered code every mutant survives and just repeats the coverage report.
  It runs after `sync` has reconciled coverage on the changed surface, on sync's branch, and adds to
  sync's PR.
- **Advisory, never a gate.** Results don't gate sync's production anchor: the anchor means
  "reconciled", and mutation is a separate, continuous audit.
- **Not at graduation, not per flow during backfill.** Requiring a full cycle would delay graduation by
  weeks, and per-flow conclusions mislead on shared code. The first sync after graduation starts the
  first cycle.
- **Never concurrent with sync or with itself**, and never in the user's own checkout: mutation rewrites
  source in place.

## Building one yourself

### 1. The per-file ledger

Committed beside the other `.telem/` state files, so it is shared across machines and its updates ride
in the same PR as the test changes. One entry per **source file**, keyed by path and content hash, with
a status: `pending`, `started` or `done`.

- **Resume on every run.** Re-list source files. Add new ones, drop deleted ones, and reset any whose
  hash changed to `pending`. A `started` file at startup means the last run was interrupted: say so.
- **Queue order:** changed and new files first (this is what makes the job follow whatever sync just
  reconciled), then other `pending` files by how many feature files load them, then `started` files
  last, since they already ran out of time or crashed once.
- **Mutants are generated per file when the file is processed**, so there is no mutant identity to keep
  across runs.
- When every file is `done` at its current hash, the cycle is complete and a new one starts. Full
  cycles catch staleness, such as a deleted test that used to kill a mutant.
- **Stopping:** at a time limit or a cap on landed changes, finish the current file, then stop. Set the
  time limit below the sync interval, with headroom for a large file.
- **Refuse to start while another open PR changes the ledger.** A branch cut before that PR merged
  carries a stale ledger, so the job would redo finished files and the two PRs would conflict.

### 2. Per file

1. **Skip before generating.** Never mutate calls to telemetry, logging or metrics sinks (the
   [no-op boundary](../fakes.md#7-instrumentation-is-no-opd-not-faked)), including unfaked logging and its
   arguments, judged by what the callee is, not by path. Skip in-repo modules a fake replaces: the suite
   never runs them, so every mutant would survive. Skip code that already carries a structural
   unreachability classification from coverage accounting.
2. **Select whole feature files by coverage**: every feature file whose coverage touches the file, under
   the [flag permutation runner](./flag-permutation-runner.md). Default flags alone produce false
   survivors on flag-gated code.
3. **Baseline twice on the original code**, with snapshots on. Both runs must be green and their
   snapshots equal, or the file is escalated and none of its mutants run. A red baseline means every
   mutant would count as killed; differing snapshots mean non-determinism leaked past the fakes
   ([Fakes §8](../fakes.md#8-control-fakes-non-determinism)).
4. **Run each mutant** with a timeout relative to the baseline. A mutant that hangs counts as killed;
   count timeouts separately, since a spike means the limit is too tight. Mutants run at the same time
   each get their own copy of the project: scenario ids repeat across runs, so they would otherwise
   collide on disk and fail, which counts as a kill.
5. **Confirm each survivor against the whole suite as it now stands** before handing it on. A test added
   for an earlier survivor may already kill it.

### 3. Classifying survivors

Use the RIPR model (Ammann & Offutt): to kill a mutant, a test must **Reach** the line, **Infect** (an
input on which the mutant computes something different), **Propagate** the difference to an output,
and **Reveal** it in an assertion.

| Fails at | Gap is in | Fix |
|---|---|---|
| Reach | coverage | should be rare after sync; a scenario that reaches it |
| Infect, Propagate | the scenario set | a new input at the boundary |
| Reveal | the assertions | a stronger Then step on the changed datum |
| none (equivalent) | nothing | a recorded verdict |

Classify mechanically where cheap: Reach from coverage, and Reveal by comparing each scenario's
[`mutationSnapshot`](../fakes.md#2-anatomy-the-standard-fake-api) (plus the app's responses) with and
without the mutant. A snapshot that changed while no test failed is a Reveal gap, and the changed datum
tells the agent what to assert. Reached with an equal snapshot may be Infect, Propagate or equivalent.

### 4. Outcomes

The dominant failure is an agent declaring a mutant equivalent when it should have killed it, so the
instructions must be specific.

| Outcome | Meaning | What lands |
|---|---|---|
| KILL | Scenarios were added, strengthened or split so the mutant fails | The test change |
| BOUNDARY | No entry point can kill it, but it exposed an untested boundary (an inner `qty < 0` vs `<= 0` behind a validator that rejects 0) | A green boundary scenario, flagged for review: keep it, or make the two checks agree and remove it. First check whether one exists |
| EQUIVALENT | No input of any kind can tell the mutant apart | A verdict in the ledger, keyed to the file's hash, with a failed kill attempt and a case analysis. Never a disable comment in source |
| UNREACHABLE | No entry point executes the code | A verdict with a reachability proof, keyed to the file's hash |
| ESCALATE | The fix would change an approved scenario's meaning, needs a new fake, or ran out of time or retries | A note for a human |

Banned reasons for EQUIVALENT, each mapping to another outcome: "hard to set up", "unlikely input" and
"no test covers it" are KILL; "the fake doesn't support it" is ESCALATE; "only reachable from a guarded
input" is BOUNDARY. EQUIVALENT carries the heaviest proof because a wrong verdict hides a real gap and
nothing flags it again.

### 5. Re-checking every answer

Don't trust the agent's outcome. Before accepting it, in order:

1. **No production file changed.** Compare against a snapshot of the working tree taken before the agent
   ran, not against the last commit, since the mutated file already differs from it.
2. **EQUIVALENT:** the agent's probe scenario passes on both the original and the mutant.
3. **KILL:** the changed tests fail with the mutant. **KILL, BOUNDARY, UNREACHABLE:** they pass on the
   original, the full suite stays green, and the blocking lint gates pass.

Any failure reverts the change, then retries or escalates. Land each accepted change on its own, so a
reviewer can take or revert it alone.

## Left to you

Where it runs (a batch worker or a laptop, not CI, with no host timeout), how coverage is attributed per feature file so §2 can select features (one coverage run per feature file, under the permutation runner, is one way), how it is started after sync,
how agents are spawned, and how changes and escalations reach the reviewer all depend on the user's
harness and infrastructure. *(platform: JS)* StrykerJS's instrumenter works as a library.
*(platform: Python)* cosmic-ray's operators, with coverage.py contexts for reach.

## Challenges and edge cases

- **A failed run counts as a kill.** Anything that makes a mutant run fail for reasons other than the
  mutant (collisions, a broken invocation, a flaky fake) manufactures false kills. The baseline and the
  per-mutant project copies exist for this.
- **Snapshots must be equal across runs of unchanged code**, without scrubbing in the comparison.
  Scrubbing moves knowledge of each fake into the job and hides real leaks. Determinism is the fakes'
  job ([Fakes §8](../fakes.md#8-control-fakes-non-determinism)).
- **State shared outside the project** (a fixed temp path, a fixed port) still collides between
  concurrent mutants.
- **Renames show up as new files, and a one-line edit re-mutates the whole file.** Wasteful but safe.
- **Don't rebase in the job.** Unattended conflict resolution is riskier than leaving it to the reviewer.
