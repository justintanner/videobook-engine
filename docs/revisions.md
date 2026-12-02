# Revisions and restores

Every semantic mutation creates a Dolt revision. Use a revision hash (or an
unambiguous prefix) to inspect or restore state:

```ts
const revisions = engine.history.revisions();

await engine.history.restoreArtifact(artifactId, revisions[0]!.hash);

await engine.history.restore(revisions[0]!.hash);
```

`restoreArtifact` keeps the artifact UUID stable and restores its files,
metadata, and waveform as a new forward revision. Retained file records are
updated in place so immutable streams and transcripts keep their references.
If a stream references a file absent from the target revision, the restore
returns `IN_USE` without changing the artifact. `restore` mechanically
reloads every semantic table from its `dolt_at_*` projection at the target
revision — book metadata, artifacts and files, entities, notebooks, sequences,
prompts, messages, and the rest — so the restored state is exactly the state
that revision recorded. Runtime work is invalidated and active jobs are
aborted during a restore.

## Future forks

Schema v18 adds independently mergeable notebook workflow rows while retaining
the stable identities and normalized boundaries introduced in v17. A fork is a
separate catalog copy in another namespace,
keeps the same `bookId`, and can open a pull request against the upstream
`main` branch. User, origin, fork, and pull-request APIs are intentionally not
part of this release; an open engine still accepts only its local `main`
branch. Because provenance lives in authored Dolt commits rather than
engine-owned meta-history tables, merging a fork never requires merging a
parallel audit graph.
