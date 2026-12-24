import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { DatabaseSync } from "@dolthub/doltlite";
import { afterEach, describe, expect, it } from "vitest";

import {
  createEngine,
  type Artifact,
  type ArtifactStream,
  type Engine,
  type SearchLocation,
  type SearchTextEntry,
} from "../src/index.js";
import { closeCatalogDatabase } from "../src/catalog-close.js";
import { OBSOLETE_RUNTIME_TABLES } from "../src/schema.js";

const roots: string[] = [];
const engines: Engine[] = [];

afterEach(async () => {
  for (const engine of engines.splice(0)) engine.close();
  await Promise.all(roots.splice(0).map((root) =>
    rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 25 })));
});

function value<T>(
  result:
    | { ok: true; value: T }
    | { ok: false; error: { message: string } },
): T {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

async function open(root?: string): Promise<{ engine: Engine; root: string }> {
  const target = root ?? await mkdtemp(path.join(tmpdir(), "videobook-search-"));
  if (!root) roots.push(target);
  const engine = createEngine({
    dataDir: path.join(target, "data"),
    workspaceDir: path.join(target, "workspace"),
    ...(root ? {} : { initialBookName: "plain-search" }),
  });
  engines.push(engine);
  await engine.ready;
  return { engine, root: target };
}

interface Still {
  artifact: Artifact;
  objectHash: string;
  location: SearchLocation;
}

async function still(engine: Engine, label: string): Promise<Still> {
  const artifact = value(await engine.artifacts.create({ kind: "image", label }));
  value(await engine.files.write(artifact.artifactId, "original.jpg", `${label} bytes`));
  const objectHash = value(await engine.files.manifest(artifact.artifactId))
    .files[0]!.objectHash;
  return {
    artifact,
    objectHash,
    location: {
      kind: "still",
      artifactId: artifact.artifactId,
      sourcePath: "original.jpg",
      objectHash,
    },
  };
}

async function indexedStill(
  engine: Engine,
  label: string,
  ...texts: string[]
): Promise<Still> {
  const image = await still(engine, label);
  value(engine.search.index({
    artifactId: image.artifact.artifactId,
    objectHash: image.objectHash,
    location: image.location,
    entries: texts.map((text) => ({ kind: "description", text })),
  }));
  await delay(3);
  return image;
}

async function video(
  engine: Engine,
  label: string,
): Promise<{ artifact: Artifact; stream: ArtifactStream }> {
  const artifact = value(await engine.artifacts.create({ kind: "video", label }));
  value(await engine.files.write(artifact.artifactId, "original.mp4", `${label} bytes`));
  const objectHash = value(await engine.files.manifest(artifact.artifactId))
    .files[0]!.objectHash;
  const stream = value(await engine.streams.register({
    artifactId: artifact.artifactId,
    sourcePath: "original.mp4",
    objectHash,
    streamIndex: 0,
    kind: "video",
    timeBase: { numerator: 1, denominator: 1_000 },
    durationTicks: 30_000,
    codec: "h264",
    video: {
      width: 1080,
      height: 1920,
      rotationDegrees: 0,
      pixelAspect: { numerator: 1, denominator: 1 },
    },
  }));
  return { artifact, stream };
}

function moment(
  stream: ArtifactStream,
  startTick: number,
  durationTicks: number,
): SearchLocation {
  return {
    kind: "timed",
    artifactId: stream.artifactId,
    range: {
      streamId: stream.streamId,
      objectHash: stream.objectHash,
      startTick,
      durationTicks,
      timeBase: stream.timeBase,
    },
  };
}

function indexVideo(
  engine: Engine,
  stream: ArtifactStream,
  entries: SearchTextEntry[],
): void {
  value(engine.search.index({
    artifactId: stream.artifactId,
    objectHash: stream.objectHash,
    location: moment(stream, 0, stream.durationTicks),
    entries,
  }));
}

function ids(engine: Engine, query: Parameters<Engine["search"]["query"]>[0]): string[] {
  return value(engine.search.query(query)).hits.map((hit) => hit.artifactId);
}

describe("plain text search", () => {
  it("requires every term, across the label and the indexed text, ignoring case and width", async () => {
    const { engine } = await open();
    const kite = await indexedStill(engine, "Beach day", "A red kite over the water");
    const dog = await indexedStill(engine, "Park", "A red dog on the grass");

    expect(ids(engine, { text: "RED" })).toEqual([dog.artifact.artifactId, kite.artifact.artifactId]);
    expect(ids(engine, { text: "red kite" })).toEqual([kite.artifact.artifactId]);
    expect(value(engine.search.query({ text: "beach kite" })).hits).toMatchObject([{
      artifactId: kite.artifact.artifactId,
      location: kite.location,
      score: 1,
      signals: [{ kind: "metadata", rank: 1, score: 1 }],
      excerpt: "A red kite over the water",
    }]);
    expect(ids(engine, { text: "ｋｉｔｅ" })).toEqual([kite.artifact.artifactId]);
    expect(ids(engine, { text: "red cat" })).toEqual([]);
    expect(ids(engine, { text: '"red dog"' })).toEqual([dog.artifact.artifactId]);
    expect(ids(engine, { text: '"dog red"' })).toEqual([]);
  });

  it("matches text without word boundaries", async () => {
    const { engine } = await open();
    const thai = await indexedStill(engine, "ตลาด", "แมวสีส้มนอนอยู่บนโต๊ะ");

    expect(ids(engine, { text: "แมว" })).toEqual([thai.artifact.artifactId]);
    expect(ids(engine, { text: "ตลาด" })).toEqual([thai.artifact.artifactId]);
    expect(ids(engine, { text: "สุนัข" })).toEqual([]);
  });

  it("orders hits by artifact date and filters on it", async () => {
    const { engine } = await open();
    const first = await indexedStill(engine, "One", "sunset over hills");
    const second = await indexedStill(engine, "Two", "sunset over water");
    const third = await indexedStill(engine, "Three", "sunset over roofs");
    const newestFirst = [third, second, first].map((item) => item.artifact.artifactId);

    expect(ids(engine, { text: "sunset" })).toEqual(newestFirst);
    expect(ids(engine, { text: "sunset", order: "oldest" })).toEqual([...newestFirst].reverse());
    expect(ids(engine, {})).toEqual(newestFirst);
    expect(ids(engine, { createdAfter: first.artifact.createdAt })).toEqual(newestFirst.slice(0, 2));
    expect(ids(engine, { text: "sunset", createdBefore: third.artifact.createdAt }))
      .toEqual(newestFirst.slice(1));
    expect(value(engine.search.query({ text: "sunset" })).hits.map((hit) => hit.artifactCreatedAt))
      .toEqual([third, second, first].map((item) => item.artifact.createdAt));
  });

  it("pages with a cursor that belongs to one query", async () => {
    const { engine } = await open();
    const made: string[] = [];
    for (const label of ["a", "b", "c", "d", "e"]) {
      made.unshift((await indexedStill(engine, label, "harbour at dawn")).artifact.artifactId);
    }
    const first = value(engine.search.query({ text: "harbour", limit: 2 }));
    const second = value(engine.search.query({ text: "harbour", limit: 2, cursor: first.nextCursor }));
    const third = value(engine.search.query({ text: "harbour", limit: 2, cursor: second.nextCursor }));

    expect([...first.hits, ...second.hits, ...third.hits].map((hit) => hit.artifactId)).toEqual(made);
    expect(third.nextCursor).toBeUndefined();
    expect(third.hits[0]?.signals[0]?.rank).toBe(5);
    expect(engine.search.query({ text: "dawn", cursor: first.nextCursor }))
      .toMatchObject({ ok: false, error: { code: "INVALID_INPUT" } });
  });

  it("returns the moments that matched, with their own locations", async () => {
    const { engine } = await open();
    const { artifact, stream } = await video(engine, "Interview");
    indexVideo(engine, stream, [
      { kind: "description", text: "Two people talk in a studio" },
      { kind: "transcript", text: "Welcome back to the show", location: moment(stream, 1_000, 2_000), representativeTick: 2_000 },
      { kind: "transcript", text: "Today we talk about kites", location: moment(stream, 3_000, 9_000), representativeTick: 7_500 },
      { kind: "ocr", text: "KITE WEEK", location: moment(stream, 12_000, 500) },
    ]);

    const hits = value(engine.search.query({ text: "kite" })).hits;
    expect(hits.map((hit) => [hit.signals[0]?.kind, hit.location])).toEqual([
      ["speech", moment(stream, 3_000, 9_000)],
      ["ocr", moment(stream, 12_000, 500)],
    ]);
    expect(hits[0]).toMatchObject({
      artifactId: artifact.artifactId,
      artifactLabel: "Interview",
      artifactKind: "video",
      representativeTick: 7_500,
      score: 1,
      excerpt: "Today we talk about kites",
    });
    expect(value(engine.search.query({ text: "kite", modalities: ["ocr"] })).hits
      .map((hit) => hit.signals[0]?.kind)).toEqual(["ocr"]);
    expect(value(engine.search.query({ text: "interview", modalities: ["speech"] })).hits).toEqual([]);
    expect(value(engine.search.query({ text: "interview" })).hits[0]).toMatchObject({
      location: moment(stream, 0, 30_000),
      signals: [{ kind: "metadata", explanation: "Query text matched the label" }],
    });
    expect(value(engine.search.query({ text: "kite", durationMs: { max: 1_000 } })).hits
      .map((hit) => hit.location)).toEqual([moment(stream, 12_000, 500)]);
    expect(value(engine.search.query({ text: "talk", distinctArtifacts: true })).hits).toHaveLength(1);
    expect(value(engine.search.query({ text: "talk" })).hits).toHaveLength(2);
    expect(value(engine.search.query({ text: "talk kites" })).hits.map((hit) => hit.location))
      .toEqual([moment(stream, 3_000, 9_000)]);
    expect(value(engine.search.query({ text: "studio show" })).hits.map((hit) => [hit.score, hit.location]))
      .toEqual([[0.5, moment(stream, 0, 30_000)], [0.5, moment(stream, 1_000, 2_000)]]);
    expect(value(engine.search.query({ text: '"talk about" studio' })).hits[0]?.signals[0])
      .toMatchObject({ kind: "speech", explanation: "Exact quoted text matched this moment" });
  });

  it("filters by artifact kind, source artifact and orientation", async () => {
    const { engine } = await open();
    const image = await indexedStill(engine, "Poster", "kite festival poster");
    const { artifact, stream } = await video(engine, "Clip");
    indexVideo(engine, stream, [{ kind: "description", text: "kite festival crowd" }]);

    expect(ids(engine, { text: "kite", artifactKinds: ["image"] })).toEqual([image.artifact.artifactId]);
    expect(ids(engine, { text: "kite", sourceArtifactIds: [artifact.artifactId] })).toEqual([artifact.artifactId]);
    expect(ids(engine, { text: "kite", orientations: ["portrait"] })).toEqual([artifact.artifactId]);
    expect(ids(engine, { text: "kite", sourceArtifactIds: [] })).toEqual([]);
  });

  it("replaces, removes and forgets an artifact's entries", async () => {
    const { engine } = await open();
    const image = await indexedStill(engine, "Draft", "first description");
    const other = await indexedStill(engine, "Other", "kept description");
    expect(engine.search.stats()).toEqual({ artifacts: 2, entries: 2 });

    value(engine.search.index({
      artifactId: image.artifact.artifactId,
      objectHash: image.objectHash,
      location: image.location,
      entries: [{ kind: "description", text: "second" }, { kind: "ocr", text: "SALE" }],
    }));
    expect(ids(engine, { text: "first" })).toEqual([]);
    expect(ids(engine, { text: "sale" })).toEqual([image.artifact.artifactId]);
    expect(value(engine.search.coverage(image.artifact.artifactId))).toEqual({
      state: "ready",
      indexedArtifactCount: 1,
      staleArtifactCount: 0,
      totalArtifactCount: 1,
      entryCount: 2,
      partialResults: false,
    });

    expect(value(engine.search.remove(image.artifact.artifactId))).toBe(2);
    expect(value(engine.search.coverage(image.artifact.artifactId)).state).toBe("not-indexed");
    expect(ids(engine, { text: "draft" })).toEqual([]);

    value(await engine.artifacts.delete(other.artifact.artifactId, { deleteOwnedMedia: true }));
    expect(engine.search.stats()).toEqual({ artifacts: 0, entries: 0 });
  });

  it("hides an index whose source object the artifact no longer has", async () => {
    const { engine } = await open();
    const image = await indexedStill(engine, "Photo", "old pixels");
    await indexedStill(engine, "Current", "new pixels");

    value(await engine.files.write(image.artifact.artifactId, "original.jpg", "replaced bytes"));
    expect(ids(engine, { text: "pixels" })).toHaveLength(1);
    expect(value(engine.search.coverage(image.artifact.artifactId)).state).toBe("stale");
    expect(value(engine.search.coverage())).toMatchObject({
      state: "partial",
      indexedArtifactCount: 1,
      staleArtifactCount: 1,
      partialResults: true,
    });
  });

  it("rejects text and locations that do not belong to the indexed object", async () => {
    const { engine } = await open();
    const image = await still(engine, "Image");
    const other = await still(engine, "Other");
    const { stream } = await video(engine, "Clip");
    const index = (entries: SearchTextEntry[], objectHash = image.objectHash) =>
      engine.search.index({
        artifactId: image.artifact.artifactId,
        objectHash,
        location: image.location,
        entries,
      });

    expect(index([{ kind: "description", text: "  " }])).toMatchObject({ ok: false, error: { code: "INVALID_INPUT" } });
    expect(index([{ kind: "description", text: "x", location: other.location }]))
      .toMatchObject({ ok: false, error: { code: "INVALID_INPUT" } });
    expect(index([{ kind: "description", text: "x", location: moment(stream, 0, 10) }]))
      .toMatchObject({ ok: false, error: { code: "INVALID_INPUT" } });
    expect(index([], other.objectHash)).toMatchObject({ ok: false, error: { code: "OBJECT_UNAVAILABLE" } });
    expect(engine.search.index({
      artifactId: stream.artifactId,
      objectHash: stream.objectHash,
      location: moment(stream, 0, stream.durationTicks),
      entries: [{ kind: "transcript", text: "x", location: moment(stream, 29_000, 2_000) }],
    })).toMatchObject({ ok: false, error: { code: "INVALID_RANGE" } });
    expect(engine.search.stats()).toEqual({ artifacts: 0, entries: 0 });
  });

  it("keeps the index out of versioned history and drops entries a restore orphans", async () => {
    const { engine } = await open();
    const kept = await indexedStill(engine, "Kept", "lighthouse");
    const revision = engine.head;
    const later = await still(engine, "Later");
    const head = engine.head;
    value(engine.search.index({
      artifactId: later.artifact.artifactId,
      objectHash: later.objectHash,
      location: later.location,
      entries: [{ kind: "description", text: "lighthouse" }],
    }));
    expect(engine.head).toBe(head);

    value(await engine.history.restore(revision));
    expect(ids(engine, { text: "lighthouse" })).toEqual([kept.artifact.artifactId]);
    expect(engine.search.stats()).toEqual({ artifacts: 1, entries: 1 });
  });
});

describe("catalogs from the vector search engine", () => {
  it("drops the old index tables and saved graphs on open without a commit", async () => {
    const { engine, root } = await open();
    const image = await indexedStill(engine, "Survivor", "still searchable");
    const head = engine.head;
    engine.close();

    const dataDir = path.join(root, "data");
    const db = new DatabaseSync(path.join(dataDir, "videobook.db"));
    db.exec(`
      CREATE TABLE runtime_index_manifests (manifest_id TEXT PRIMARY KEY, embedding_space TEXT NOT NULL);
      CREATE TABLE runtime_index_generations (
        embedding_space TEXT NOT NULL, generation TEXT NOT NULL,
        manifest_id TEXT NOT NULL REFERENCES runtime_index_manifests(manifest_id) ON DELETE RESTRICT,
        PRIMARY KEY(embedding_space, generation));
      CREATE TABLE runtime_index_coverage (
        artifact_id TEXT NOT NULL,
        manifest_id TEXT NOT NULL REFERENCES runtime_index_manifests(manifest_id) ON DELETE CASCADE);
      CREATE TABLE runtime_media_segments (
        segment_id TEXT PRIMARY KEY,
        manifest_id TEXT NOT NULL REFERENCES runtime_index_manifests(manifest_id) ON DELETE CASCADE);
      CREATE TABLE runtime_segment_text (
        text_id TEXT PRIMARY KEY,
        segment_id TEXT NOT NULL REFERENCES runtime_media_segments(segment_id) ON DELETE CASCADE);
      CREATE TABLE runtime_segment_embeddings (
        embedding_id TEXT PRIMARY KEY, vector_blob BLOB NOT NULL,
        segment_id TEXT NOT NULL REFERENCES runtime_media_segments(segment_id) ON DELETE CASCADE);
      CREATE TABLE runtime_segment_fingerprints (
        fingerprint_id TEXT PRIMARY KEY,
        segment_id TEXT NOT NULL REFERENCES runtime_media_segments(segment_id) ON DELETE CASCADE);
      CREATE TABLE runtime_index_batches (batch_key TEXT PRIMARY KEY);
      CREATE TABLE runtime_similarity_embeddings (id INTEGER PRIMARY KEY, vector_blob BLOB NOT NULL);
      CREATE TABLE runtime_text_similarity_documents (id INTEGER PRIMARY KEY);
      CREATE TABLE runtime_text_similarity_chunks (
        id INTEGER PRIMARY KEY,
        document_id INTEGER NOT NULL REFERENCES runtime_text_similarity_documents(id) ON DELETE CASCADE);
      INSERT INTO runtime_index_manifests VALUES ('m', 'space');
      INSERT INTO runtime_index_generations VALUES ('space', 'g', 'm');
      INSERT INTO runtime_media_segments VALUES ('s', 'm');
      INSERT INTO runtime_segment_text VALUES ('t', 's');
      INSERT INTO runtime_segment_embeddings VALUES ('e', x'00', 's');
      INSERT INTO runtime_text_similarity_documents VALUES (1);
      INSERT INTO runtime_text_similarity_chunks VALUES (1, 1);
    `);
    closeCatalogDatabase(db);
    await mkdir(path.join(dataDir, "runtime-search"), { recursive: true });
    await writeFile(path.join(dataDir, "runtime-search", "graph.usearch"), "graph");

    const { engine: reopened } = await open(root);
    expect(reopened.head).toBe(head);
    expect(existsSync(path.join(dataDir, "runtime-search"))).toBe(false);
    expect(ids(reopened, { text: "searchable" })).toEqual([image.artifact.artifactId]);
    const counts = reopened.catalogIntegrity().tableRowCounts;
    for (const table of OBSOLETE_RUNTIME_TABLES) expect(counts).not.toHaveProperty(table);
    expect(counts).toMatchObject({ runtime_search_artifacts: 1, runtime_search_text: 1 });
    expect(reopened.catalogIntegrity().doltStatus.filter((entry) => entry.staged === 1)).toEqual([]);
  });
});
