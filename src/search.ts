import { createHash } from "node:crypto";

import type { ArtifactKind, EngineError, Result } from "./engine-types.js";
import type {
  IndexSearchTextInput,
  SearchCoverage,
  SearchHit,
  SearchIndexResult,
  SearchModality,
  SearchPage,
  SearchQuery,
  SearchSignalKind,
  SearchStats,
  SearchTextEntry,
  SearchTextKind,
} from "./mvp-contracts.js";
import type { SearchLocation, SourceRange } from "./mvp-time.js";
import {
  normalizeSearchLocation,
  rationalEquals,
  sourceRangeEndTick,
} from "./mvp-time.js";
import { EngineContext, syncResultOf } from "./context.js";
import { newUuidV7 } from "./ids.js";
import { canonicalJson, EngineFault, parseJson } from "./store.js";

const SEARCH_TEXT_KINDS: readonly SearchTextKind[] = [
  "transcript",
  "ocr",
  "description",
  "metadata",
];
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;
const EXCERPT_MAX = 240;
const EXCERPT_CONTEXT = 100;

type MatchKind = SearchTextKind | "label";

interface IndexedArtifactRow {
  artifact_id: string;
  object_hash: string;
  location_json: string;
  representative_tick: number | null;
  label: string | null;
  kind: ArtifactKind;
  created_at: number;
}

interface EntryRow {
  artifact_id: string;
  ordinal: number;
  kind: SearchTextKind;
  text: string;
  folded: string;
  location_json: string;
  representative_tick: number | null;
}

interface StreamRow {
  artifact_id: string;
  object_hash: string;
  duration_ticks: number;
  time_base_numerator: number;
  time_base_denominator: number;
}

interface Needle {
  phrases: string[];
  terms: string[];
}

interface Match {
  kind: MatchKind;
  ordinal: number;
  text: string;
  location: SearchLocation;
  representativeTick: number | null;
  matched: Set<string>;
  exact: boolean;
}

interface Moment {
  matches: Match[];
  matched: Set<string>;
  exact: boolean;
}

interface PendingHit {
  artifact: IndexedArtifactRow;
  location: SearchLocation;
  representativeTick: number | null;
  score: number;
  signals: Array<{ kind: SearchSignalKind; explanation: string }>;
  excerpt?: string;
}

export function createSearchApi(context: EngineContext) {
  return {
    /** Replace every indexed text entry of one artifact. */
    index: (
      input: IndexSearchTextInput,
    ): Result<SearchIndexResult, EngineError> =>
      syncResultOf(() => indexSearchText(context, input)),
    /** Drop one artifact from the index; returns the entries removed. */
    remove: (artifact: string): Result<number, EngineError> =>
      syncResultOf(() => removeSearchText(context, artifact)),
    /** Match text against labels and indexed entries, ordered by artifact date. */
    query: (query: SearchQuery): Result<SearchPage, EngineError> =>
      syncResultOf(() => querySearchText(context, query)),
    coverage: (artifact?: string): Result<SearchCoverage, EngineError> =>
      syncResultOf(() => searchCoverage(context, artifact)),
    stats: (): SearchStats => searchStats(context),
  };
}

/** Case- and width-insensitive form used for both indexed text and queries. */
function foldSearchText(text: string): string {
  return text.normalize("NFKC").toLowerCase();
}

function indexSearchText(
  context: EngineContext,
  input: IndexSearchTextInput,
): SearchIndexResult {
  const artifact = context.artifactRow(input.artifactId);
  requiredText(input.objectHash, "Search index object hash");
  assertArtifactObject(context, artifact.artifact_id, input.objectHash);
  const streams = new Map<string, StreamRow | undefined>();
  const source = { artifactId: artifact.artifact_id, objectHash: input.objectHash };
  const location = normalizeEntryLocation(context, source, input.location, streams);
  const tick = optionalTick(input.representativeTick);
  const entries = input.entries.map((entry) => ({
    kind: searchTextKind(entry.kind),
    text: requiredText(entry.text, "Search text").trim(),
    location: entry.location
      ? normalizeEntryLocation(context, source, entry.location, streams)
      : location,
    representativeTick: entry.location
      ? optionalTick(entry.representativeTick)
      : optionalTick(entry.representativeTick) ?? tick,
  }));
  return context.store.runtime((now) => {
    context.store.db
      .prepare("DELETE FROM runtime_search_text WHERE artifact_id=?")
      .run(artifact.artifact_id);
    context.store.db
      .prepare(
        `INSERT INTO runtime_search_artifacts(
           artifact_id, object_hash, location_json, representative_tick,
           entry_count, indexed_at
         ) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(artifact_id) DO UPDATE SET
           object_hash=excluded.object_hash,
           location_json=excluded.location_json,
           representative_tick=excluded.representative_tick,
           entry_count=excluded.entry_count,
           indexed_at=excluded.indexed_at`,
      )
      .run(
        artifact.artifact_id,
        input.objectHash,
        canonicalJson(location),
        tick ?? null,
        entries.length,
        now,
      );
    const insert = context.store.db.prepare(
      `INSERT INTO runtime_search_text(
         entry_id, artifact_id, ordinal, kind, text, folded,
         location_json, representative_tick, artifact_created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    entries.forEach((entry, ordinal) => {
      insert.run(
        newUuidV7(),
        artifact.artifact_id,
        ordinal,
        entry.kind,
        entry.text,
        foldSearchText(entry.text),
        canonicalJson(entry.location),
        entry.representativeTick ?? null,
        artifact.created_at,
      );
    });
    return {
      artifactId: artifact.artifact_id,
      objectHash: input.objectHash,
      entryCount: entries.length,
      indexedAt: now,
    };
  });
}

function removeSearchText(context: EngineContext, reference: string): number {
  const artifact = context.artifactRow(reference);
  return context.store.runtime(() => {
    const removed = context.store.db
      .prepare("DELETE FROM runtime_search_text WHERE artifact_id=?")
      .run(artifact.artifact_id);
    context.store.db
      .prepare("DELETE FROM runtime_search_artifacts WHERE artifact_id=?")
      .run(artifact.artifact_id);
    return Number(removed.changes);
  });
}

function querySearchText(context: EngineContext, query: SearchQuery): SearchPage {
  validateQuery(query);
  const needle = parseNeedle(query.text);
  const kinds = allowedKinds(query.modalities);
  const artifacts = indexedArtifacts(context, query)
    .filter(artifactFilter(context, query));
  const pending = needle
    ? textHits(context, artifacts, needle, kinds, query)
    : artifacts.flatMap(artifactHit);
  const matching = pending.filter((hit) =>
    locationMatchesDuration(hit.location, query.durationMs));
  const offset = decodeCursor(query.cursor, queryKey(query));
  const limit = Math.min(query.limit ?? DEFAULT_LIMIT, MAX_LIMIT);
  return {
    hits: matching
      .slice(offset, offset + limit)
      .map((hit, index) => toSearchHit(hit, offset + index + 1)),
    ...(offset + limit < matching.length
      ? { nextCursor: encodeCursor(queryKey(query), offset + limit) }
      : {}),
    coverage: searchCoverage(context),
  };
}

function validateQuery(query: SearchQuery): void {
  if (query.text !== undefined && typeof query.text !== "string") {
    throw new EngineFault({ code: "INVALID_INPUT", message: "Search text must be a string" });
  }
  if (query.limit !== undefined) safeIntegerAtLeast(query.limit, 1, "Search limit");
  if (query.order !== undefined && query.order !== "newest" && query.order !== "oldest") {
    throw new EngineFault({ code: "INVALID_INPUT", message: "Search order must be newest or oldest" });
  }
  for (const modality of query.modalities ?? []) {
    if (!["auto", "speech", "ocr", "metadata"].includes(modality)) {
      throw new EngineFault({
        code: "INVALID_INPUT",
        message: `Search modality must be auto, speech, ocr or metadata: ${String(modality)}`,
      });
    }
  }
}

function parseNeedle(text: string | undefined): Needle | null {
  if (!text?.trim()) return null;
  const folded = foldSearchText(text);
  const phrases = [...folded.matchAll(/"([^"]+)"/g)]
    .map((match) => match[1]!.trim())
    .filter(Boolean);
  const terms = folded
    .replace(/"[^"]+"/g, " ")
    .replaceAll('"', " ")
    .split(/\s+/)
    .filter(Boolean);
  const unique = (values: string[]) => [...new Set(values)];
  return phrases.length + terms.length === 0
    ? null
    : { phrases: unique(phrases), terms: unique(terms) };
}

function allowedKinds(modalities: SearchModality[] | undefined): Set<MatchKind> {
  if (!modalities || modalities.length === 0 || modalities.includes("auto")) {
    return new Set<MatchKind>([...SEARCH_TEXT_KINDS, "label"]);
  }
  return new Set<MatchKind>([
    ...(modalities.includes("speech") ? ["transcript" as const] : []),
    ...(modalities.includes("ocr") ? ["ocr" as const] : []),
    ...(modalities.includes("metadata")
      ? ["description" as const, "metadata" as const, "label" as const]
      : []),
  ]);
}

function indexedArtifacts(
  context: EngineContext,
  query: SearchQuery,
): IndexedArtifactRow[] {
  const clauses = [
    `EXISTS (SELECT 1 FROM artifact_files f
             WHERE f.artifact_id=s.artifact_id AND f.object_hash=s.object_hash)`,
  ];
  const params: Array<string | number> = [];
  if (query.artifactKinds) {
    if (query.artifactKinds.length === 0) return [];
    clauses.push(`a.kind IN (${query.artifactKinds.map(() => "?").join(",")})`);
    params.push(...query.artifactKinds);
  }
  if (query.sourceArtifactIds) {
    if (query.sourceArtifactIds.length === 0) return [];
    clauses.push(`a.artifact_id IN (${query.sourceArtifactIds.map(() => "?").join(",")})`);
    params.push(...query.sourceArtifactIds);
  }
  if (query.createdAfter !== undefined) {
    clauses.push("a.created_at > ?");
    params.push(query.createdAfter);
  }
  if (query.createdBefore !== undefined) {
    clauses.push("a.created_at < ?");
    params.push(query.createdBefore);
  }
  const direction = query.order === "oldest" ? "ASC" : "DESC";
  return context.store.db
    .prepare(
      `SELECT s.artifact_id, s.object_hash, s.location_json,
              s.representative_tick, a.label, a.kind, a.created_at
       FROM artifacts a
       JOIN runtime_search_artifacts s ON s.artifact_id=a.artifact_id
       WHERE ${clauses.join(" AND ")}
       ORDER BY a.created_at ${direction}, a.artifact_id ${direction}`,
    )
    .all(...params) as unknown as IndexedArtifactRow[];
}

function artifactFilter(
  context: EngineContext,
  query: SearchQuery,
): (artifact: IndexedArtifactRow) => boolean {
  return (artifact) =>
    (!query.labels || artifactHasLabels(context, artifact.artifact_id, query.labels))
    && (!query.orientations
      || query.orientations.includes(artifactOrientation(context, artifact.artifact_id)));
}

function artifactHasLabels(
  context: EngineContext,
  artifactId: string,
  requested: string[],
): boolean {
  const row = context.store.db
    .prepare(
      `SELECT value_json FROM artifact_metadata
       WHERE artifact_id=? AND key='labels'`,
    )
    .get(artifactId) as unknown as { value_json: string } | undefined;
  const labels = row ? parseJson<string[]>(row.value_json, []) : [];
  return requested.every((label) => labels.includes(label));
}

function artifactOrientation(
  context: EngineContext,
  artifactId: string,
): "landscape" | "portrait" | "square" {
  const row = context.store.db
    .prepare(
      `SELECT profile_json FROM artifact_streams
       WHERE artifact_id=? AND kind='video'
       ORDER BY stream_index LIMIT 1`,
    )
    .get(artifactId) as unknown as { profile_json: string } | undefined;
  const profile = row
    ? parseJson<{ video?: { width?: number; height?: number } }>(row.profile_json, {})
    : {};
  const width = profile.video?.width ?? 1;
  const height = profile.video?.height ?? 1;
  if (width === height) return "square";
  return width > height ? "landscape" : "portrait";
}

function textHits(
  context: EngineContext,
  artifacts: IndexedArtifactRow[],
  needle: Needle,
  kinds: Set<MatchKind>,
  query: SearchQuery,
): PendingHit[] {
  const entries = matchingEntries(context, needle, kinds);
  return artifacts.flatMap((artifact) => {
    const matches = artifactMatches(artifact, entries.get(artifact.artifact_id) ?? [], needle, kinds);
    if (!coversNeedle(matches, needle)) return [];
    const moments = relevantMoments(momentsOf(matches), needle).sort((left, right) =>
      Number(right.exact) - Number(left.exact)
      || right.matched.size - left.matched.size
      || left.matches[0]!.ordinal - right.matches[0]!.ordinal);
    return (query.distinctArtifacts ? moments.slice(0, 1) : moments)
      .map((moment) => momentHit(artifact, moment, needle));
  });
}

/** Moments that hold the whole query; every matching moment when none does. */
function relevantMoments(moments: Moment[], needle: Needle): Moment[] {
  const wanted = needle.terms.length + needle.phrases.length;
  const complete = moments.filter((moment) => moment.matched.size === wanted);
  return complete.length > 0 ? complete : moments;
}

/** Matches that point at the same place become one moment. */
function momentsOf(matches: Match[]): Moment[] {
  const moments = new Map<string, Moment>();
  for (const match of matches) {
    const key = canonicalJson(match.location);
    const moment = moments.get(key);
    if (!moment) {
      moments.set(key, { matches: [match], matched: new Set(match.matched), exact: match.exact });
      continue;
    }
    moment.matches.push(match);
    for (const value of match.matched) moment.matched.add(value);
    moment.exact ||= match.exact;
  }
  return [...moments.values()];
}

function matchingEntries(
  context: EngineContext,
  needle: Needle,
  kinds: Set<MatchKind>,
): Map<string, EntryRow[]> {
  const textKinds = SEARCH_TEXT_KINDS.filter((kind) => kinds.has(kind));
  const wanted = [...needle.phrases, ...needle.terms];
  const byArtifact = new Map<string, EntryRow[]>();
  if (textKinds.length === 0) return byArtifact;
  const rows = context.store.db
    .prepare(
      `SELECT artifact_id, ordinal, kind, text, folded,
              location_json, representative_tick
       FROM runtime_search_text
       WHERE kind IN (${textKinds.map(() => "?").join(",")})
         AND (${wanted.map(() => "instr(folded, ?) > 0").join(" OR ")})
       ORDER BY artifact_created_at DESC, artifact_id DESC, ordinal`,
    )
    .all(...textKinds, ...wanted) as unknown as EntryRow[];
  for (const row of rows) {
    const list = byArtifact.get(row.artifact_id);
    if (list) list.push(row);
    else byArtifact.set(row.artifact_id, [row]);
  }
  return byArtifact;
}

function artifactMatches(
  artifact: IndexedArtifactRow,
  entries: EntryRow[],
  needle: Needle,
  kinds: Set<MatchKind>,
): Match[] {
  const whole = parseJson<SearchLocation | null>(artifact.location_json, null);
  const label = kinds.has("label") && artifact.label && whole
    ? textMatch(needle, foldSearchText(artifact.label), {
        kind: "label",
        ordinal: -1,
        text: artifact.label,
        location: whole,
        representativeTick: artifact.representative_tick,
      })
    : null;
  return [
    ...(label ? [label] : []),
    ...entries.flatMap((entry) => {
      const location = parseJson<SearchLocation | null>(entry.location_json, null);
      const match = location && textMatch(needle, entry.folded, {
        kind: entry.kind,
        ordinal: entry.ordinal,
        text: entry.text,
        location,
        representativeTick: entry.representative_tick,
      });
      return match ? [match] : [];
    }),
  ];
}

function textMatch(
  needle: Needle,
  folded: string,
  source: Omit<Match, "matched" | "exact">,
): Match | null {
  const phrases = needle.phrases.filter((phrase) => folded.includes(phrase));
  const terms = needle.terms.filter((term) => folded.includes(term));
  if (phrases.length + terms.length === 0) return null;
  return {
    ...source,
    matched: new Set([...phrases.map((phrase) => `"${phrase}"`), ...terms]),
    exact: phrases.length > 0,
  };
}

function coversNeedle(matches: Match[], needle: Needle): boolean {
  const covered = new Set(matches.flatMap((match) => [...match.matched]));
  return needle.terms.every((term) => covered.has(term))
    && needle.phrases.every((phrase) => covered.has(`"${phrase}"`));
}

function momentHit(
  artifact: IndexedArtifactRow,
  moment: Moment,
  needle: Needle,
): PendingHit {
  const best = [...moment.matches].sort((left, right) =>
    Number(left.kind === "label") - Number(right.kind === "label")
    || Number(right.exact) - Number(left.exact)
    || right.matched.size - left.matched.size
    || left.ordinal - right.ordinal)[0]!;
  const kinds = new Map<SearchSignalKind, Match>();
  for (const match of moment.matches) {
    if (!kinds.has(signalKind(match.kind))) kinds.set(signalKind(match.kind), match);
  }
  return {
    artifact,
    location: best.location,
    representativeTick: moment.matches
      .find((match) => match.representativeTick !== null)?.representativeTick ?? null,
    score: moment.matched.size / (needle.terms.length + needle.phrases.length),
    signals: [...kinds].map(([kind, match]) => ({ kind, explanation: explanation(match) })),
    excerpt: excerptAround(best.text, firstMatchIndex(best, needle)),
  };
}

function explanation(match: Match): string {
  if (match.kind === "label") return "Query text matched the label";
  return match.exact
    ? "Exact quoted text matched this moment"
    : "Query terms matched indexed text";
}

function artifactHit(artifact: IndexedArtifactRow): PendingHit[] {
  const location = parseJson<SearchLocation | null>(artifact.location_json, null);
  return location
    ? [{ artifact, location, representativeTick: artifact.representative_tick, score: 1, signals: [] }]
    : [];
}

function signalKind(kind: MatchKind): SearchSignalKind {
  if (kind === "transcript") return "speech";
  return kind === "ocr" ? "ocr" : "metadata";
}

function firstMatchIndex(match: Match, needle: Needle): number {
  const folded = foldSearchText(match.text);
  const positions = [...needle.phrases, ...needle.terms]
    .map((value) => folded.indexOf(value))
    .filter((index) => index >= 0);
  return positions.length === 0 ? 0 : Math.min(...positions);
}

function excerptAround(text: string, index: number): string {
  if (text.length <= EXCERPT_MAX) return text;
  const start = Math.max(0, Math.min(index, text.length) - EXCERPT_CONTEXT);
  const end = Math.min(text.length, start + EXCERPT_MAX);
  return `${start > 0 ? "…" : ""}${text.slice(start, end).trim()}${end < text.length ? "…" : ""}`;
}

function toSearchHit(hit: PendingHit, rank: number): SearchHit {
  return {
    artifactId: hit.artifact.artifact_id,
    ...(hit.artifact.label ? { artifactLabel: hit.artifact.label } : {}),
    artifactKind: hit.artifact.kind,
    artifactCreatedAt: hit.artifact.created_at,
    location: hit.location,
    ...(hit.representativeTick === null
      ? {}
      : { representativeTick: hit.representativeTick }),
    score: hit.score,
    signals: hit.signals.map((signal) => ({ ...signal, rank, score: hit.score })),
    ...(hit.excerpt ? { excerpt: hit.excerpt } : {}),
  };
}

function locationMatchesDuration(
  location: SearchLocation,
  requested: SearchQuery["durationMs"],
): boolean {
  if (!requested || location.kind !== "timed") return true;
  const durationMs = rangeDurationMs(location.range);
  return (requested.min === undefined || durationMs >= requested.min)
    && (requested.max === undefined || durationMs <= requested.max);
}

function rangeDurationMs(range: SourceRange): number {
  return range.durationTicks * range.timeBase.numerator * 1_000
    / range.timeBase.denominator;
}

function searchCoverage(
  context: EngineContext,
  reference?: string,
): SearchCoverage {
  const artifactId = reference
    ? context.artifactRow(reference).artifact_id
    : undefined;
  const scope = artifactId ? "WHERE s.artifact_id=?" : "";
  const params = artifactId ? [artifactId] : [];
  const row = context.store.db
    .prepare(
      `SELECT COUNT(*) AS indexed,
              COALESCE(SUM(s.entry_count), 0) AS entries,
              COALESCE(SUM(CASE WHEN EXISTS (
                SELECT 1 FROM artifact_files f
                WHERE f.artifact_id=s.artifact_id AND f.object_hash=s.object_hash
              ) THEN 0 ELSE 1 END), 0) AS stale
       FROM runtime_search_artifacts s ${scope}`,
    )
    .get(...params) as unknown as { indexed: number; entries: number; stale: number };
  const total = artifactId
    ? 1
    : (context.store.db
        .prepare("SELECT COUNT(*) AS count FROM artifacts")
        .get() as unknown as { count: number }).count;
  const stale = Number(row.stale);
  const current = Number(row.indexed) - stale;
  const state = coverageState(current, stale, Boolean(artifactId));
  return {
    state,
    indexedArtifactCount: current,
    staleArtifactCount: stale,
    totalArtifactCount: total,
    entryCount: Number(row.entries),
    partialResults: state !== "ready",
  };
}

function coverageState(
  current: number,
  stale: number,
  single: boolean,
): SearchCoverage["state"] {
  if (current === 0 && stale === 0) return "not-indexed";
  if (stale === 0) return "ready";
  return single || current === 0 ? "stale" : "partial";
}

function searchStats(context: EngineContext): SearchStats {
  const count = (table: string) =>
    Number((context.store.db
      .prepare(`SELECT COUNT(*) AS count FROM ${table}`)
      .get() as unknown as { count: number }).count);
  return {
    artifacts: count("runtime_search_artifacts"),
    entries: count("runtime_search_text"),
  };
}

function normalizeEntryLocation(
  context: EngineContext,
  source: { artifactId: string; objectHash: string },
  input: SearchLocation,
  streams: Map<string, StreamRow | undefined>,
): SearchLocation {
  const location = normalizeSearchLocation(input);
  if (location.artifactId !== source.artifactId) {
    throw new EngineFault({
      code: "INVALID_INPUT",
      message: "Search location does not belong to the indexed artifact",
    });
  }
  if (location.kind !== "timed") {
    if (location.objectHash !== source.objectHash) {
      throw new EngineFault({
        code: "INVALID_INPUT",
        message: "Search location does not match the indexed object",
      });
    }
    return location;
  }
  const range = location.range;
  if (!streams.has(range.streamId)) {
    streams.set(range.streamId, context.store.db
      .prepare(
        `SELECT artifact_id, object_hash, duration_ticks,
                time_base_numerator, time_base_denominator
         FROM artifact_streams WHERE stream_id=?`,
      )
      .get(range.streamId) as unknown as StreamRow | undefined);
  }
  const stream = streams.get(range.streamId);
  if (
    !stream
    || stream.artifact_id !== source.artifactId
    || stream.object_hash !== source.objectHash
    || range.objectHash !== source.objectHash
    || sourceRangeEndTick(range) > stream.duration_ticks
    || !rationalEquals(range.timeBase, {
      numerator: stream.time_base_numerator,
      denominator: stream.time_base_denominator,
    })
  ) {
    throw new EngineFault({
      code: "INVALID_RANGE",
      message: "Search location range exceeds or mismatches its source stream",
    });
  }
  return location;
}

function assertArtifactObject(
  context: EngineContext,
  artifactId: string,
  objectHash: string,
): void {
  const object = context.store.db
    .prepare(
      `SELECT 1 AS present FROM artifact_files
       WHERE artifact_id=? AND object_hash=? LIMIT 1`,
    )
    .get(artifactId, objectHash);
  if (!object) {
    throw new EngineFault({
      code: "OBJECT_UNAVAILABLE",
      message: "Artifact does not currently reference the requested object",
      details: { artifactId, objectHash },
    });
  }
}

function searchTextKind(kind: SearchTextEntry["kind"]): SearchTextKind {
  if (!SEARCH_TEXT_KINDS.includes(kind)) {
    throw new EngineFault({
      code: "INVALID_INPUT",
      message: `Search text kind must be one of ${SEARCH_TEXT_KINDS.join(", ")}`,
    });
  }
  return kind;
}

function optionalTick(value: number | undefined): number | undefined {
  if (value === undefined) return undefined;
  safeIntegerAtLeast(value, 0, "Representative tick");
  return value;
}

function queryKey(query: SearchQuery): string {
  const { cursor: _cursor, limit: _limit, ...identity } = query;
  return createHash("sha256").update(canonicalJson(identity)).digest("hex");
}

function encodeCursor(query: string, offset: number): string {
  return Buffer.from(canonicalJson({ query, offset }), "utf8").toString("base64url");
}

function decodeCursor(cursor: string | undefined, query: string): number {
  if (!cursor) return 0;
  const parsed = parseJson<{ query?: string; offset?: number }>(
    Buffer.from(cursor, "base64url").toString("utf8"),
    {},
  );
  if (
    parsed.query !== query
    || !Number.isSafeInteger(parsed.offset)
    || (parsed.offset ?? -1) < 0
  ) {
    throw new EngineFault({
      code: "INVALID_INPUT",
      message: "Search cursor belongs to another query",
    });
  }
  return parsed.offset!;
}

function requiredText(value: string, label: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new EngineFault({ code: "INVALID_INPUT", message: `${label} is required` });
  }
  return value;
}

function safeIntegerAtLeast(value: number, minimum: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < minimum) {
    throw new EngineFault({
      code: "INVALID_INPUT",
      message: `${label} must be an integer of at least ${minimum}`,
    });
  }
}
