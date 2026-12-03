# `check-decision-table` spec

## What it does and why

When testing a flow, you cross the conditions that change its behavior (auth state, config, a dependency
being down) into a grid. Agents skip cells: they write the obvious ones and wave at the rest.

`check-decision-table` is a pass/fail gate that proves every cell has a row and every row says what was
done about it. The methodology step doesn't move on until it passes.

## Building one yourself

### 1. The table format

In order:

- **A declaration** of the dimensions and their values. Everything else is checked against it.
- **A header**: the dimensions in declared order, then disposition, then reason.
- **One row per combination**: dimension values, a disposition, a free-text reason.

The exact syntax is yours to choose; the file is work product, read only by this tool and the agent, so
it never has to match another implementation's. Pick one that:

- is line-oriented, with one row per line, so it can be hand-written and diffed;
- uses a visible separator (tabs vanish in diffs and editors), and puts the reason last so it can
  contain anything, including the separator;
- makes the declaration unambiguous, so a typo in a dimension name or value is a parse error and not a
  silently different grid.

Illustrative only (not a required syntax):

```
dimension auth = valid, expired, missing
dimension cache = hit, miss
auth | cache | disposition | reason
valid | hit | covered | cite: Returns the cached profile
valid | miss | new | cite: Fetches and caches the profile
expired | hit | belt | auth rejects before the cache is read; cite: Rejects a stale token | row: cache=hit
expired | miss | belt | auth rejects before the cache is read; cite: Rejects a stale token | row: cache=miss
missing | hit | belt | auth rejects before the cache is read; cite: Rejects a request without a token | row: cache=hit
missing | miss | belt | auth rejects before the cache is read; cite: Rejects a request without a token | row: cache=miss
```

The auth-failure rows are `belt`, not `cannot-occur`: a request with bad auth still arrives while the cache is warm or cold, it just takes the same path. Each cites a row of an Outline, since a `belt` fill is a compact Outline (§4).

The file is regenerated whenever the flow is touched and never committed. Lasting knowledge goes in
durable docs.

### 2. Dispositions

| Disposition | Meaning | Reason required? |
|---|---|---|
| covered | An existing scenario tests this cell | No, but should cite the scenario (§4) |
| new | A distinct path; a full scenario was written | No |
| belt | Shares a code path with another scenario; a short outline suffices | Yes |
| cannot-occur | This input can't reach this path | Yes |

`belt` and `cannot-occur` skip a full scenario, so they're the ones agents reach for to dodge the gate.

### 3. The completeness check

Expand the declaration into every combination and compare against the rows:

- **Missing**: a combination with no row.
- **Unknown**: a row with an undeclared value (usually a typo). It doesn't count toward the combination
  it was meant to cover.
- **Duplicate**: a combination on more than one row.
- **Bad disposition**: not an allowed value, or a required reason that is empty or whitespace.

Report every problem, not just the first, naming each combination by all its dimension values, with a
fix. On success, print the total so the run shows how big the grid was.

### 4. The cross-check against the feature file (optional)

Optional for the tool in general, but the backfill `/decision-table` step requires it, so the tool needs a
way to be given the feature file and to run this check. How is yours to design.

The table can only prove the *declared* grid is filled. The feature file closes two gaps:

- **Claims with nothing behind them.** A `covered`, `new` or `belt` row must cite exactly one scenario
  that exists: a plain `Scenario` by its title, or a `Scenario Outline` by its title plus a row of its
  `Examples`. The table has no scenario column, so the citation goes in the reason; when the cross-check
  runs, those three dispositions therefore need a citation, even `new` and `covered`, where a reason is
  otherwise optional. This mainly catches a well-argued `belt` row with no outline written, and an
  all-`new` table with no scenarios.
- **One scenario standing in for many cells.** A scenario (or Outline row) runs one input, so citing it as
  `covered` or `new` for more than one cell of a table is an error. `belt` rows may share one.
- **Under-declared dimensions.** If a parameter column shares a dimension's name, every value in it must
  be declared.

Scan for scenario titles and parameter columns only; don't build a full parser. Skip dimensions with no
matching column; guessing produces false positives.

### 5. The reasons projection (second output)

The reason-quality rule ([linters.md](./linters.md#decision-table-reason-quality)) is an LLM lint, and a
big table doesn't fit a model's context. Its rows repeat a handful of reasons, so on a pass the tool can
write a **projection** for the rule to read instead: one line per distinct `belt` or `cannot-occur` reason,
standing for every row that shares it.

- **Group** rows whose reasons are the same once Unicode form, case and punctuation are ignored. Only
  group a set of rows that is an exact cross-product of the values it spans, so a line never claims a row
  it doesn't stand for; split it otherwise.
- **Strip the citation before comparing**, and show the cited scenarios (or Outline rows) as a set on the
  line, like a dimension. Every `belt` row cites its own Outline row (§4), so comparing whole reasons would
  fold nothing and set off the warning below on a table whose reasons are fine.
- **Show each dimension as the set of values its rows span** (all of them, all but some, a list, or one),
  plus a row count. Not one representative row: that hides which dimension a reason fails to explain,
  which is what the reviewer needs to see.
- **Reject dimension values that read as set syntax**, and remove a projection written by an earlier pass
  when this one fails, so there is never a stale file to lint.
- Print `N rows → M lines`. An `M` close to `N` on a big table means the reasons restate their rows instead
  of naming a shared mechanism.

## Challenges and edge cases

- **The declaration is trusted.** Leave out a value and everything passes. Say so in the help text.
  Reason quality is out of reach too; telem leaves it to an advisory LLM lint rule.
- **Grids explode.** Conditions that short-circuit (auth fails, validation never runs) multiply into
  walls of `cannot-occur` rows. The guidance should push toward narrowing the declaration or modeling the
  stages as one dimension.
- **`cannot-occur` gets abused.** The test is "can this input reach this path?", not "is the result the
  same?". Same result is `belt`. The tool can only require a reason.
- **Malformed input fails loudly, saying what and where**: missing or empty declaration, a dimension with
  no values or an empty value, a dimension declared twice, a wrong or misspelled header, a row with too
  few fields.
- **Whitespace and line endings.** Trim names and values, parse Windows line endings like Unix ones,
  ignore blank lines.
- **Stray comment lines** before the header: pick a behavior. telem rejects them as a malformed
  declaration.
- **Reasons are messy free text.** Mark the citation so the tool can find it, then look the title up
  exactly among the feature's titles, so quotes and commas in titles need no escaping. A substring test
  lets a citation pass without pointing at anything: in telem, 18 hollow cells passed five green runs.
  A citation fails when its title is shared by two scenarios, when it gives an Outline no row or a row
  its `Examples` don't have, or when it gives a plain `Scenario` a row.
- **Shared outlines.** Several `belt` rows may name one scenario; allow it.
- **Exit codes.** telem exits non-zero for both an incomplete table and unreadable input, distinguished
  only by message. Use separate codes if callers need to tell them apart. Help should work anywhere in
  the arguments.
- **Multiple implementations** drift. Pin the behavior in shared, language-neutral tests.
