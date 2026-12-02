# API surface

- `engine.book` — `get()` and `rename(name)` for the singleton book
- `engine.artifacts` — create, list, get, rename (relabel), and delete
- `engine.files` and `engine.workspaces` — immutable object-backed files and
  disposable materialization
- `engine.metadata` — book metadata, artifact metadata, and audio waveforms
- `engine.sequences` and `engine.edits` — the sequence/track/clip timeline
  model and its transactional edit operations
- `engine.entities` and `engine.notebooks` — normalized characters, prompts,
  scenes, and notebook graph documents
- `engine.tags` — asset tags: manual assignments, durable dismissals,
  fenced automatic snapshots, filtering, facet counts, autocomplete, and
  snapshot transfer between artifacts or engines
- `engine.prompts` and `engine.messages` — semantic prompt and message history
- `engine.history` — revision listings, per-artifact history, and forward
  restores derived from the Dolt commit log
- `engine.jobs`, `engine.status`, `engine.settings`, and `engine.logs` —
  runtime coordination
- `engine.storage` — object publication and catalog backup
- `engine.similarity` — optional local media and text similarity

Browser clients can import tag normalization and limits from
`videobook-engine/tag-values` without loading the engine's native dependencies.

All APIs operate in the engine's one book. No method accepts or returns a
project ID.

## Deletes

Deleting an artifact or entity that is referenced by a live cell or clip
returns `IN_USE` with `details.references`. Deleting a notebook cascades
its owned cells, edges, and terminal runs. There are no tombstone rows.

## Full API benchmark

For the separate 100,000-moment temporal search workload, run
`npm run benchmark:temporal -- --output /tmp/temporal-search.json --assert`.
See [the measurement method and initial baseline](temporal-search-performance.md)
for workload limits, fixture reuse, and the outstanding latency gate.

The deterministic benchmark exercises every top-level `Engine` API group,
reports latency distributions per operation, and identifies the smallest set
of operations responsible for at least 80% of measured time:

```bash
npm run benchmark:api
npm run benchmark:api -- --json --output /tmp/videobook-api-benchmark.json
npm run benchmark:api:smoke
```

The default workload creates 40 artifacts, indexes 2,000 temporal moments, and
repeats the read paths 100 times. Use `--artifacts`, `--moments`, and `--reads`
to select a different workload; use `--retain-fixture` to keep the generated
engine root for inspection.
