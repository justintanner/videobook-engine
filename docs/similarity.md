# Similarity

Custom remote similarity models require a full commit SHA in `modelRevision`; their vectors are isolated by repository and revision. Built-in defaults keep their existing pins. Older compatibility image/video vector caches require reindexing because they cannot distinguish custom models from the default; temporal indexes retain their identities. See [model revisions](model-revisions.md) for custom configuration, offline reuse, and local directories.

Injected providers must explicitly declare network capabilities; remote access requires application-owned consent. See [search provider consent](search-provider-consent.md) for registration, revocation, and the migration for existing custom providers.

Similarity is opt-in. Provide a media embedding provider or use the built-in
local CLIP configuration. Text similarity is enabled separately.

Local model loaders, including temporal CLIP/CLAP providers, use cached files by default. Downloads require `allowModelDownload: true` during an explicit preparation step. Missing cached models return `OFFLINE`; after preparing the models, reopen providers with downloads disabled or omitted for offline use. Built-in model revisions remain pinned during file discovery and loading.

Model files are checksum-verified before inference, including cached files and external ONNX weights. Corrupted files fail with `MODEL_UNAVAILABLE`. Built-in caches can be verified offline; custom remote-model caches without integrity metadata require explicit preparation. See [model integrity](model-integrity.md) for verification, cache repair, and supported upstream metadata.

Search, similarity indexing, edits, and history restoration do not implicitly
download missing media from a configured object store. Application workflows
that read media through several Engine APIs can apply the same per-book policy:

```ts
const result = await engine.withLocalMedia(async () => {
  return engine.files.manifest(artifactId);
});
```

The scope follows asynchronous calls and is isolated from concurrent explicit
reads and other Engine instances. Missing bytes return `MEDIA_MISSING` with the
object hash; retrieve them explicitly through `engine.files.read` outside the
scope before retrying. History restoration commits the requested metadata and
defers workspace hydration when bytes are missing or forgotten.

`withLocalMedia` controls implicit object downloads. It does not sandbox arbitrary
callback networking or disable explicit backup, and model/provider network
access continues to follow the separate preparation and consent policies above.


```ts
const engine = createEngine({
  rootDir: ".videobook",
  initialBookName: "Reference Library",
  similarity: {
    audio: {},
    text: {},
  },
});

await engine.similarity.index(imageArtifactId);
await engine.similarity.index(similarImageArtifactId);

const matches = await engine.similarity.findSimilar(imageArtifactId, {
  limit: 10,
  minScore: 0.7,
});
```

Image, video, and audio sources must be named `original.<extension>`. Audio
similarity is opt-in through `similarity.audio` and uses local CLAP embeddings
without Python. Supported audio extensions are MP3, WAV, OGG, FLAC, AAC, and
M4A. Text similarity supports `original.md`, `original.txt`, and
`original.json` for `script`, `character`, `prompt`, `scene`, and `final`
artifacts. All similarity queries search the single book-wide pool while
preserving media kind and embedding-space boundaries.
