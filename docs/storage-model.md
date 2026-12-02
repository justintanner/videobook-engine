# Storage model

Each engine root owns exactly one book:

```text
rootDir/
  data/
    videobook.db       # Dolt semantic catalog and SQLite runtime state
    objects/sha256/    # content-addressed file objects
  workspaces/
    <artifact UUID>/   # disposable materialized artifact files
```

Semantic tables are committed as Dolt revisions. Runtime tables (jobs, leases,
views, caches, settings, and logs) share the same database, match the
versioned `runtime_%` ignore policy, and are never staged. Semantic surrogate
identities are UUIDv7 values. Artifact labels are free-text display names and can be
reused after hard deletion; immutable CAS objects remain available to history.

The current catalog format is schema version 28. Valid catalogs at schema
versions 22 through 27 upgrade in place. Catalogs with cells outside the fixed 64-by-8
notebook grid are rejected, and other catalog versions require an explicit migration
or a fresh engine root.

The 36 versioned semantic tables are `engine_schema`, `book`, `artifacts`,
`objects`, `artifact_files`, `artifact_streams`, `book_metadata`,
`artifact_metadata`, `entities`, `artifact_tags`, `artifact_tag_dismissals`,
`artifact_tag_snapshots`, `notebooks`, `notebook_fields`, `cells`,
`notebook_cell_executions`, `notebook_generation_plans`,
`notebook_run_plans`, `edges`, `runs`, `cell_references`,
`pinned_search_results`, `transcripts`, `transcript_segments`,
`transcript_words`, `sequences`, `sequence_tracks`, `sequence_clips`,
`clip_links`, `clip_transforms`, `transitions`, `caption_cues`,
`audio_waveforms`, `prompt_entries`, `messages`, and `generations`. Dolt's versioned
`dolt_ignore` configuration table carries the local-table policy. Provenance
is the commit log itself: every semantic commit carries its operation,
parameters, and write set in a structured commit message, authored by the
configured engine identity.

The 24 local-only tables are `runtime_meta`, `runtime_jobs`, `job_runs`,
`runtime_resource_leases`, `runtime_object_publications`,
`runtime_workspace_entries`, `runtime_artifact_views`,
`runtime_pending_tasks`, `runtime_generation_errors`, `runtime_settings`,
`runtime_logs`, `runtime_usage`, `runtime_commit_outbox`, `runtime_index_manifests`,
`runtime_index_generations`, `runtime_index_coverage`,
`runtime_media_segments`, `runtime_segment_text`,
`runtime_segment_embeddings`, `runtime_segment_fingerprints`,
`runtime_index_batches`, `runtime_similarity_embeddings`,
`runtime_text_similarity_documents`, and `runtime_text_similarity_chunks`.

See [the complete engine layout](engine-layout.md) for every schema
column, relationship, index, runtime/CAS structure, current editing contract,
and the additional normalized structures a full non-linear editor will need.
