<h1 align="center">
  <img src="https://raw.githubusercontent.com/justintanner/videobook-engine/main/.github/assets/banner.svg" alt="videobook-engine" width="820">
</h1>

<p align="center">
  <a href="#status"><img alt="Status: pre-alpha" src="https://img.shields.io/badge/status-pre--alpha-f0a35e?style=flat-square&labelColor=04120c"></a>
  <a href="https://www.npmjs.com/package/videobook-engine"><img alt="npm version" src="https://img.shields.io/npm/v/videobook-engine?style=flat-square&labelColor=04120c&color=72e7aa"></a>
  <a href="https://github.com/justintanner/videobook-engine/actions/workflows/ci.yml"><img alt="CI status" src="https://img.shields.io/github/actions/workflow/status/justintanner/videobook-engine/ci.yml?branch=main&style=flat-square&labelColor=04120c&label=CI"></a>
  <a href="#install"><img alt="Node.js 22 or newer" src="https://img.shields.io/node/v/videobook-engine?style=flat-square&labelColor=04120c&color=72e7aa"></a>
  <a href="#api-at-a-glance"><img alt="TypeScript, ESM" src="https://img.shields.io/badge/TypeScript-ESM-63c7d8?style=flat-square&labelColor=04120c"></a>
</p>

<p align="center">
  <a href="#install">Install</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#what-it-does">What it does</a> ·
  <a href="#api-at-a-glance">API</a> ·
  <a href="#documentation">Documentation</a> ·
  <a href="#development">Development</a>
</p>

> [!WARNING]
> **videobook-engine is pre-alpha.** It is under active development: expect breaking changes to the API and the catalog schema between releases. Try it, but don't rely on it yet for data you can't recreate.

`videobook-engine` is the local-first storage engine behind [Videobook](https://github.com/justintanner/videobook). One engine root holds one book. Its artifacts, files, metadata, notebook graphs, sequences and action history live in a single DoltLite catalog, and every semantic change is a revision you can inspect or restore.

There is no project layer. A fresh engine root creates exactly one book; reopening that root always returns the same book.

## Install

```bash
npm install videobook-engine
```

The engine is an ESM package for Node.js 22 or newer. Its native dependencies ship prebuilt binaries for macOS, Linux and Windows x64. The [install notes](https://github.com/justintanner/videobook-engine/blob/main/docs/install.md) cover platform coverage, source builds and npm 12's install-script policy.

## Quick start

```ts
import { createEngine } from "videobook-engine";

const engine = createEngine({
  rootDir: ".videobook",
  initialBookName: "My Story",
});

const book = engine.book.get();
// { bookId: "…", name: "my-story", createdAt: … }

const script = await engine.artifacts.create({
  kind: "script",
  label: "opening draft",
});
if (!script.ok) throw new Error(script.error.message);

const written = await engine.files.write(
  script.value.artifactId,
  "original.md",
  "# Opening\n\nA small cat waits by the window.",
);
if (!written.ok) throw new Error(written.error.message);

const history = engine.history.artifact(script.value.artifactId);
engine.close();
```

`initialBookName` is required only for a new root. Later opens ignore it and return the stored book. [Book roots and names](https://github.com/justintanner/videobook-engine/blob/main/docs/book-roots.md) covers naming rules and faster disposable roots for tests.

## What it does

- **One catalog per book.** Book state, artifacts, files, metadata, notebooks, sequences, prompts and messages share one embedded DoltLite database. Runtime state such as jobs, leases and caches lives beside it and is never versioned.
- **Every change is a revision.** Each semantic mutation creates a Dolt revision that records its operation and write set. Restores are new forward revisions; the engine never rewrites history.
- **Content-addressed files.** File bytes are immutable SHA-256 objects. Workspaces are disposable copies materialized on demand, so deleting one loses nothing.
- **Notebooks and timelines.** Normalized characters, prompts and scenes, notebook graph documents, and a sequence, track and clip timeline model with transactional edit operations.
- **Local similarity search.** Optional CLIP and CLAP embeddings for images, video and audio, plus text similarity. Models are pinned, checksum-verified and loaded from the local cache unless you allow a download.
- **Backups and portable archives.** Snapshot an idle book into a single verified archive, or publish objects and push the catalog to remote storage.

On disk, an engine root looks like this:

```text
rootDir/
  data/
    videobook.db       # Dolt semantic catalog and SQLite runtime state
    objects/sha256/    # content-addressed file objects
  workspaces/
    <artifact UUID>/   # disposable materialized artifact files
```

## API at a glance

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

Public domain operations return `Result<T, EngineError>`. Browser clients can import `videobook-engine/tag-values` and `videobook-engine/book-slug` without loading the native dependencies.

## Documentation

| | Page | What it covers |
|---|------|----------------|
| **Guides** | [Install notes](https://github.com/justintanner/videobook-engine/blob/main/docs/install.md) | Platform coverage, source builds, install scripts and what the package bundles |
| | [Book roots and names](https://github.com/justintanner/videobook-engine/blob/main/docs/book-roots.md) | One book per root, name slugs, disposable roots and artifact identity |
| | [API surface](https://github.com/justintanner/videobook-engine/blob/main/docs/api.md) | Every API group, delete semantics and the API benchmark |
| | [Revisions and restores](https://github.com/justintanner/videobook-engine/blob/main/docs/revisions.md) | Inspecting history, forward restores and future forks |
| | [Similarity](https://github.com/justintanner/videobook-engine/blob/main/docs/similarity.md) | Media and text similarity, offline models and local-media scopes |
| | [Backups](https://github.com/justintanner/videobook-engine/blob/main/docs/backups.md) | Portable book archives and remote object and catalog backup |
| **Reference** | [Storage model](https://github.com/justintanner/videobook-engine/blob/main/docs/storage-model.md) | The on-disk layout and the versioned and local-only tables |
| | [Engine layout](https://github.com/justintanner/videobook-engine/blob/main/docs/engine-layout.md) | Every schema column, relationship and index, and the merge policy |
| | [MVP contracts](https://github.com/justintanner/videobook-engine/blob/main/docs/mvp-contracts.md) | The versioned media-time, sequence, search and edit contracts |
| | [Schema-v4 migration](https://github.com/justintanner/videobook-engine/blob/main/docs/v4-migration.md) | Dry runs, media conversion and switching an application over |
| | [Media limits](https://github.com/justintanner/videobook-engine/blob/main/docs/media-limits.md) | Bounds on local media decoding for search and similarity |
| | [Semantic durability](https://github.com/justintanner/videobook-engine/blob/main/docs/semantic-durability.md) | How semantic commits recover after a crash |
| **Models** | [Model revisions](https://github.com/justintanner/videobook-engine/blob/main/docs/model-revisions.md) | Pinning custom similarity models and reusing them offline |
| | [Model integrity](https://github.com/justintanner/videobook-engine/blob/main/docs/model-integrity.md) | Checksum verification and cache repair |
| | [Model isolation](https://github.com/justintanner/videobook-engine/blob/main/docs/model-isolation.md) | Running local models in isolated worker processes |
| | [Model download policy](https://github.com/justintanner/videobook-engine/blob/main/docs/model-download-policy.md) | When the engine may download a model |
| | [Search provider consent](https://github.com/justintanner/videobook-engine/blob/main/docs/search-provider-consent.md) | Network capabilities and consent for injected providers |
| **Project** | [Edit performance](https://github.com/justintanner/videobook-engine/blob/main/docs/edit-performance.md) | Edit preview and commit latency distributions |
| | [Temporal search performance](https://github.com/justintanner/videobook-engine/blob/main/docs/temporal-search-performance.md) | The 100,000-moment search benchmark and its baseline |
| | [DoltLite staging](https://github.com/justintanner/videobook-engine/blob/main/docs/doltlite-staging.md) | The pinned DoltLite dependency and native merge verification |
| | [Release evidence](https://github.com/justintanner/videobook-engine/blob/main/docs/release-evidence.md) | What was verified for each published release |
| | [MVP requirements](https://github.com/justintanner/videobook-engine/blob/main/docs/mvp-prd.md) | Temporal search, sequence and edit-engine requirements |

## Development

```bash
npm ci
npm run typecheck
npm run lint
npm test
npm run build
```

Tests use real embedded Dolt databases and temporary filesystems. `npm run test:package` packs the engine, installs it in a clean temporary project and runs the quick start above from the installed README.

## Status

- **Pre-alpha.** The API and the catalog schema still change between releases. Recent catalog versions upgrade in place; the [storage model](https://github.com/justintanner/videobook-engine/blob/main/docs/storage-model.md) says which.
- **Platforms.** macOS arm64 and x64, Linux x64 and arm64, and Windows x64. The local similarity models need Apple Silicon on a Mac.
- **Built for Videobook.** The engine is developed alongside [Videobook](https://github.com/justintanner/videobook), which is its main consumer.
