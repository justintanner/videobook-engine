# Search

`engine.search` is plain text search over the book's media, ordered by date.
It has no models, no vectors and no network access: the application indexes
text it already has, and a query matches that text and the artifact labels.

## Indexing

```ts
engine.search.index({
  artifactId,
  objectHash,                 // the source object the locations refer to
  location: { kind: "timed", artifactId, range: wholeVideo },
  entries: [
    { kind: "description", text: "Two people talk in a studio" },
    { kind: "transcript", text: "Today we talk about kites", location: moment },
    { kind: "ocr", text: "KITE WEEK", location: frame },
  ],
});
```

One call replaces every entry of the artifact. An entry is one piece of text
of kind `transcript`, `ocr`, `description` or `metadata`. Its `location` is the
moment the text belongs to; without one it belongs to the whole artifact. The
engine rejects a location of another artifact, of another object, or of a range
outside its source stream. `index` with no entries still makes the artifact
searchable by its label; `remove(artifact)` drops it from the index.

The index lives in the runtime tables `runtime_search_artifacts` and
`runtime_search_text`. They are never versioned, so indexing creates no
revision, and deleting an artifact deletes its entries. An index is stale once
the artifact no longer has the object it was built from: queries skip it and
`coverage` reports it until the application indexes the artifact again.

## Querying

```ts
const page = engine.search.query({ text: 'kite "red van"', limit: 20 });
```

- Every term and every `"quoted phrase"` must appear in the artifact's label
  or indexed text. Matching ignores case and character width and does not
  depend on word boundaries, so it works for scripts written without spaces.
- Hits are ordered by the artifact's creation date, newest first, or oldest
  first with `order: "oldest"`. `createdAfter` and `createdBefore` bound the
  date. A query without `text` lists the indexed artifacts in that order.
- An artifact returns one hit per moment that holds the whole query, best
  match first. When the query is only met across several moments, each of
  them is a hit with the share it matched as its `score`. Matches at the same
  location are one hit. `distinctArtifacts` keeps only the best moment of each
  artifact.
- `modalities` restricts where text may match: `speech` (transcripts), `ocr`,
  and `metadata` (descriptions, metadata and the label).
- `artifactKinds`, `sourceArtifactIds`, `orientations`, `labels` and
  `durationMs` filter the result. `cursor` continues a page of the same query.

Each hit carries the artifact, its creation date, the location, an excerpt,
the share of the query the moment matched as `score`, and one signal per kind
of text that matched. `coverage(artifact?)` and `stats()` report how much of
the book is indexed.

## Catalogs from earlier releases

Releases through 5.9.4 kept CLIP and CLAP embeddings, a USearch vector graph
and a temporal index with manifests and generations. Opening such a catalog
drops those runtime tables and the saved graphs under `data/runtime-search/`.
They were never versioned, so no revision is created and nothing in the book's
history changes. The application indexes its text again.
