# MVP contracts

Contract version 1, introduced with schema v5 and carried by the current
schema v28 catalog, defines the media-time, stream, transcript, sequence,
temporal-search, edit-intent, job, and copy-forward migration boundary:

```ts
import {
  MVP_CONTRACT_VERSION,
  MVP_CONTRACT_FIXTURES,
  type EditIntent,
  type SearchPage,
  type Sequence,
  type SourceRange,
} from "videobook-engine";
```

The typed fixtures cover every P0 edit operation and the main cross-repository
projections. The equivalent checked-in JSON fixture is exported as
`videobook-engine/fixtures/v5`. Contract objects use rational, half-open media
ranges and immutable object-hash-qualified stream references. The legacy
schema-v4 timeline compiles into the sequences model at import. Search is plain
text ordered by date ([Search](search.md)); the similarity and temporal-index
contracts of earlier releases are gone.

See [schema-v4 migration](v4-migration.md) for dry-run checks, media
conversion, cancellation, retry, and application switching requirements.
