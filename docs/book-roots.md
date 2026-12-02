# Book roots and names

An engine root holds exactly one book. A fresh root creates it, and reopening that root always returns the same book.

## Disposable roots (tests, benchmarks)

```ts
const engine = createEngine({
  rootDir: tmpRoot,
  initialBookName: "test-book",
  durableWrites: false, // PRAGMA synchronous = NORMAL instead of FULL
});
```

Commits stay consistent; only the WAL tail is at risk on power loss, so
set this only for roots you would delete anyway. Engine creation is
measurably faster (~210ms → ~180ms per fresh root on arm64).

`initialBookName` is required only when `data/videobook.db` does not exist yet. On
later opens it is optional and never changes the stored book. Rename the book
explicitly with `await engine.book.rename("new-name")`.

Project names are stored as lowercase ASCII slugs with single hyphens. Creation
and rename normalize input such as `My Café Project` to `my-cafe-project` and
reject input with no letters or numbers. The browser-safe
`videobook-engine/book-slug` export provides `normalizeBookSlug` for forms and
library uniqueness checks. Existing catalogs retain their names until the
application converts them with `book.rename`, resolving collisions across books.
Notebook names and artifact labels remain free text.

## Artifacts, labels, and identity

Artifacts are identified by `artifact_id` (UUIDv7) — the only reference
handle. An optional free-text `label` exists purely for display: it is
non-unique, never parsed, and never used to look anything up. Media content
is addressed by `object_hash` in the CAS.
