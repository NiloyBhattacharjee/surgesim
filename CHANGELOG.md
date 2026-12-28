# Changelog

All notable changes to Surgesim are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)
and the packages use [semantic versioning](https://semver.org/) (pre-1.0: minor versions may change behaviour).

## [Unreleased]

### Added
- Client timeouts: `RetryPolicy` takes a `timeout`, the seconds a client waits for each attempt. When it expires, a copy of
  the request is retried or given up, and the original stays queued or in service, because servers are not told. So a model
  can now show retries making a merely *slow* dependency worse, not only a failing one. New outputs: `NumberTimedOut` on
  `RetryPolicy`, and `late` on `EntitySink` for answers nobody was waiting for any more, which are not in its `count`,
  `mean` or percentiles. `timeout` in both SDKs. In `examples/client-timeouts.json` a 20 s spike leaves a service at 60%
  load down for good. Models without a `timeout` give identical results, and both new outputs are 0. Read the limits in
  [docs/model-format.md](docs/model-format.md) before gating on percentiles.
- Session tracing: `runModel(model, { trace })` calls `trace({ replication, time, component, entity, createdAt })`
  each time an entity enters a component, so individual requests can be followed (or animated) through a model.
  Tracing never changes results and costs nothing when unused. `TraceEvent` is exported; see the engine README.
- The browser demo lists every top-level `examples/*.json` (labelled with the model's `name`), generated at build
  time, so a new example is on the hosted demo, with its diagram and animated replay, once it is merged. Links use the
  file name (`?example=traffic-spike`); the old `?example=` labels still work.
- A **Download model** button in the browser demo saves the model being edited (diagram changes included) as JSON,
  named after the model, ready to add to `examples/`.
- `EntitySink` input `percentiles: "streaming"`: approximate p50/p95/p99 from a t-digest in constant memory, for long
  or high-rate runs and the browser demo. The default stays `"exact"`. ([#20](https://github.com/NiloyBhattacharjee/surgesim/issues/20))
- Comparison reports show **what changed in the model** (settings, components added or removed, inputs, links and
  assertions) when both sides are models, and `surgesim compare` prints the same list. The MCP `compare` tool returns it
  as `modelChanges`, and `@surgesim/report` exports `diffModels`. ([#19](https://github.com/NiloyBhattacharjee/surgesim/issues/19))

### Fixed
- Stacked `RetryPolicy`s (an inner policy whose `giveUp` leads to an outer one) now multiply, as real retry layers do.
  The inner policy never forgot its attempt count, so when the outer policy retried, the inner one gave up at once:
  3 layers of 4 attempts made 4 calls to a dependency that always fails instead of 4 × 4 × 4 = 64. Models that do not
  send given-up requests into a `RetryPolicy` give identical results.

### Changed
- The Python SDK needs Python 3.10 or later. Python 3.9 reached end of life in October 2025, and GitHub's runners no
  longer provide it, so it could no longer be tested.

### Added
- A drag-and-drop diagram editor in the browser demo: add components from a palette, link them by dragging between
  ports, and edit inputs in an inspector. It reads and writes the model JSON. See [docs/browser-demo.md](docs/browser-demo.md).
- The demo's diagram replays a run: queue lengths, busy workers and other current-value outputs animate on the nodes
  through simulated time, with play, scrub and speed controls.

## [0.2.0] - 2026-10-05

### Changed
- CLI errors are shorter: a usage error prints the error and a pointer to `surgesim --help` instead of the full help,
  an unknown command says so (it used to report `expected "surgesim run <model>"`), and a missing file reads
  `file not found` instead of Node's raw `ENOENT` message.
- The `run` table labels current-value outputs such as `QueueLength` and `BusyWorkers` as `(at end)`, and the
  `compare` summary puts the test it used on its own line.
- `surgesim compare` now decides whether an output "differs" with a t-test on the per-replication values instead of
  checking whether the two 95% confidence intervals overlap. When both runs used the same replication seeds it runs a
  paired t-test, which cancels the noise the runs share; otherwise it runs Welch's t-test. p-values are adjusted across
  all compared outputs (Benjamini-Hochberg), so the share of chance results among the outputs marked "differs" stays at
  or below 5%. Comparisons with the same seeds will flag more real differences than before.

### Added
- Empirical distributions: `{"dist": "empirical", "points": [[p, x], ...]}`, a piecewise-linear cumulative
  distribution through measured points, for data no single family fits (such as fast cache hits plus slow misses).
  `surgesim fit` suggests one when no family fits (`--family empirical` asks for it), and both SDKs have
  `dist.empirical(...)`. On a 90/10 hit/miss mix the best family understated p99 by 59%; the empirical one is within 2%.
- `surgesim mcp`: a Model Context Protocol server over stdio with `schema`, `validate`, `run` and `compare` tools, so
  AI agents can build, check, run and compare models without a shell. No new dependencies.
- Bursty arrivals: `EntityGenerator` takes a `dispersionIndex` (default 1, Poisson). Above 1, arrivals come in
  simultaneous batches of geometric size, so arrival counts have variance that many times their mean, at the same
  average rate. `dispersionIndex` / `dispersion_index` in both SDKs. `surgesim fit-arrivals` adds it to the inputs it
  prints when the measured traffic is clearly bursty. On clustered traffic at 80% utilisation it brings p99 from 61% too
  low to within the noise of the ground truth (`validation/bursty_arrivals.mjs`). The input is capped at 1000. Models
  without it give identical results.
- Comparison reports show the 95% confidence interval of the change, the adjusted p-value, which test was used, a
  per-replication strip plot for the biggest differences, and a table of every per-replication value.
- Single-run reports list the per-replication value of every output.
- `@surgesim/engine` exports `welchTTest`, `pairedTTest`, `adjustPValues`, `tTwoSidedP`, `tCdf` and `tQuantile`
  (dependency-free).

## [0.1.3] - 2026-10-02

### Changed
- Renamed the project from Chronon Sim to Surgesim: packages are now `@surgesim/*` and the command is `surgesim`.

## [0.1.2] - 2026-10-02

### Fixed
- `fit-arrivals` lost rate steps when fitting a rate profile.

### Added
- Validation against a real running system, and a release-time check of the npm token format.

## [0.1.1] - 2026-10-02

### Added
- First npm release. Tag-triggered, automated publishing with safety checks and a releasing guide.

[Unreleased]: https://github.com/NiloyBhattacharjee/surgesim/compare/v0.2.0...HEAD
[0.2.0]: https://github.com/NiloyBhattacharjee/surgesim/compare/v0.1.3...v0.2.0
[0.1.3]: https://github.com/NiloyBhattacharjee/surgesim/compare/v0.1.2...v0.1.3
[0.1.2]: https://github.com/NiloyBhattacharjee/surgesim/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/NiloyBhattacharjee/surgesim/releases/tag/v0.1.1
