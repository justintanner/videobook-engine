import type {
  EntityDocument,
  EntityType,
  NotebookCell,
  NotebookCellExecution,
  NotebookCellReference,
  NotebookDocument,
  NotebookEdge,
  NotebookGenerationPlan,
  NotebookReferenceKind,
  NotebookRun,
  NotebookRunPlan,
  PinnedSearchResult,
} from "./notebook/types.js";
import type { EngineError, Result, Revision } from "./engine-types.js";
import type { PinnedSearchSignal, SearchQuery } from "./mvp-contracts.js";
import type { SearchLocation } from "./mvp-time.js";
import { ok } from "./engine-types.js";
import { normalizeSearchLocation } from "./mvp-time.js";
import { EngineContext, resultOf, syncResultOf } from "./context.js";
import { assertUuidV7, newUuidV7 } from "./ids.js";
import {
  LEGACY_NOTEBOOK_CELL_TYPE_ALIASES,
  NOTEBOOK_CELL_TYPES,
} from "./schema.js";
import {
  firstEmptyNotebookGridSlots,
  firstEmptyNotebookGridRow,
  notebookCellOccupiedSlots,
  notebookOccupiedSlots,
  isNotebookGridSlot,
  NOTEBOOK_GRID_ADDRESS_RANGE,
} from "./notebook-grid.js";
import {
  canonicalJson,
  commitDateIso,
  parseCommitMessage,
  parseJson,
} from "./store.js";
import { EngineFault } from "./store.js";

interface EntityRow {
  entity_id: string;
  type: EntityType;
  name: string;
  description: string | null;
  prompt: string | null;
  data_json: string;
  created_at: number;
}

interface NotebookRow {
  notebook_id: string;
  name: string;
  created_at: number;
}

interface NotebookFieldRow {
  field:
    | "description"
    | "lifecycle_state"
    | "workflow_version"
    | "analysis_revision"
    | "fixture";
  value_json: string;
}

interface NotebookCellExecutionRow {
  cell_id: string;
  fingerprint: string | null;
  status: string | null;
  output_artifact_id: string | null;
  provider_artifact_id: string | null;
  run_id: string | null;
  completed_at: string | null;
  started_at: string | null;
  updated_at: string | null;
  tool: string | null;
  error: string | null;
  stale: number;
  fixture_baseline: number;
}

interface NotebookGenerationPlanRow {
  plan_id: string;
  cell_id: string;
  status: string;
  plan_json: string;
  output_artifact_id: string | null;
  error: string | null;
  created_at: string;
  updated_at: string;
}

interface NotebookRunPlanRow {
  plan_id: string;
  status: string;
  plan_json: string;
  paid_cell_ids_json: string;
  cell_fingerprints_json: string;
  known_cost_usd: number;
  unknown_cost_count: number;
  created_at: string;
  updated_at: string;
  run_id: string | null;
  outputs_json: string | null;
  error: string | null;
}

interface NotebookCellRow {
  cell_id: string;
  type: string;
  label: string | null;
  grid_row: number;
  grid_column: number;
  output_entity_id: string | null;
  prompt: string | null;
  provider: string | null;
  model: string | null;
  operation: string | null;
  tool: string | null;
  inputs_json: string;
  output_artifact_id: string | null;
}

const NOTEBOOK_CELL_TYPE_SET = new Set<NotebookCell["type"]>(
  NOTEBOOK_CELL_TYPES,
);

interface NotebookEdgeRow {
  edge_id: string;
  source_cell_id: string;
  target_cell_id: string;
  target_input: string;
}

interface NotebookReferenceRow {
  cell_id: string;
  reference_id: string;
  kind: NotebookReferenceKind;
  target_id: string;
  snapshot_json: string;
  ordinal: number;
}

interface PinnedSearchResultRow {
  cell_id: string;
  result_id: string;
  artifact_id: string;
  object_hash: string;
  location_json: string;
  representative_json: string | null;
  query_json: string;
  signals_json: string;
  selected_revision: string;
  ordinal: number;
  created_at: number;
}

type NewNotebookCell = Omit<NotebookCell, "id"> & { id?: string };
type NewNotebookEdge = Omit<NotebookEdge, "id"> & { id?: string };

export function createEntitiesApi(context: EngineContext) {
  return {
    create: (
      type: EntityType,
      name: string,
      input: Partial<EntityDocument> = {},
    ): Promise<Result<EntityDocument, EngineError>> =>
      createEntity(context, type, name, input),
    list: (type?: EntityType): EntityDocument[] => listEntities(context, type),
    read: (entityId: string): Result<EntityDocument, EngineError> =>
      syncResultOf(() => requiredEntity(context, entityId)),
    write: (entity: EntityDocument): Promise<Result<Revision, EngineError>> =>
      writeEntity(context, entity),
    delete: (
      entityId: string,
    ): Promise<Result<{ entityId: string }, EngineError>> =>
      deleteEntity(context, entityId),
  };
}

export type WriteNotebookOptions = {
  operation?: string;
  details?: Record<string, unknown>;
  artifactId?: string;
};

export type CellHistoryEntry = {
  commitHash: string;
  commitDate: string;
  committer: string;
  operation?: string;
  operationId?: string;
  artifactId?: string;
  details?: Record<string, unknown>;
  cell: NotebookCell;
};

export type ExecutionHistoryEntry = {
  commitHash: string;
  commitDate: string;
  committer: string;
  operation?: string;
  operationId?: string;
  artifactId?: string;
  details?: Record<string, unknown>;
  execution: NotebookCellExecution;
  cellId: string;
  notebookId: string;
};

export function createNotebooksApi(context: EngineContext) {
  return {
    create: (name: string): Promise<Result<NotebookDocument, EngineError>> =>
      createNotebook(context, name),
    createCell: (input: NewNotebookCell): NotebookCell => ({
      ...input,
      id: callerOrNewId(input.id, "Cell ID"),
    }),
    createEdge: (input: NewNotebookEdge): NotebookEdge => ({
      ...input,
      id: callerOrNewId(input.id, "Edge ID"),
    }),
    list: (): NotebookDocument[] => listNotebooks(context),
    read: (notebookId: string): Result<NotebookDocument, EngineError> =>
      syncResultOf(() => requiredNotebook(context, notebookId)),
    write: (
      notebook: NotebookDocument,
      options?: WriteNotebookOptions,
    ): Promise<Result<Revision, EngineError>> =>
      writeNotebook(context, notebook, options),
    cellHistory: (
      notebookId: string,
      cellId: string,
      options?: { limit?: number },
    ): CellHistoryEntry[] => cellHistory(context, notebookId, cellId, options),
    executionHistory: (
      notebookId: string,
      cellId: string,
      options?: { limit?: number },
    ): ExecutionHistoryEntry[] =>
      executionHistory(context, notebookId, cellId, options),
    insertCell: (
      notebookId: string,
      cell: NotebookCell,
    ): Promise<Result<Revision, EngineError>> =>
      insertNotebookCell(context, notebookId, cell),
    updateCell: (
      notebookId: string,
      cell: NotebookCell,
    ): Promise<Result<Revision, EngineError>> =>
      updateNotebookCell(context, notebookId, cell),
    moveCell: (
      notebookId: string,
      cellId: string,
      slot: NotebookCell["slot"],
    ): Promise<Result<Revision, EngineError>> =>
      moveNotebookCell(context, notebookId, cellId, slot),
    removeCell: (
      notebookId: string,
      cellId: string,
    ): Promise<Result<Revision, EngineError>> =>
      removeNotebookCell(context, notebookId, cellId),
    delete: (
      notebookId: string,
    ): Promise<Result<{ notebookId: string }, EngineError>> =>
      deleteNotebook(context, notebookId),
    recordRun: (run: NotebookRun): Promise<Result<Revision, EngineError>> =>
      recordNotebookRun(context, run),
  };
}

async function createEntity(
  context: EngineContext,
  type: EntityType,
  name: string,
  input: Partial<EntityDocument>,
): Promise<Result<EntityDocument, EngineError>> {
  return resultOf(async () => {
    validateEntityType(type);
    const normalizedName = requiredText(name, "Entity name");
    const entityId = newUuidV7();
    const mutation = await context.store.semantic(
      {
        operation: "create_entity",
        tables: ["entities"],
        details: { entityId, type, name: normalizedName },
        writeSet: [`entity:${entityId}`],
      },
      (_operationId, now) => {
        context.store.db
          .prepare(
            `INSERT INTO entities(
              entity_id, type, name, description, prompt, data_json, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            entityId,
            type,
            normalizedName,
            input.description ?? null,
            input.prompt ?? null,
            canonicalJson(input.data ?? {}),
            now,
          );
      },
    );
    return ok(requiredEntity(context, entityId), mutation.revision);
  });
}

function listEntities(
  context: EngineContext,
  type?: EntityType,
): EntityDocument[] {
  if (type) validateEntityType(type);
  const rows = type
    ? (context.store.db
        .prepare(
          `${ENTITY_SELECT}
           WHERE type=? ORDER BY created_at, entity_id`,
        )
        .all(type) as unknown as EntityRow[])
    : (context.store.db
        .prepare(`${ENTITY_SELECT} ORDER BY created_at, entity_id`)
        .all() as unknown as EntityRow[]);
  return rows.map(rowToEntity);
}

async function writeEntity(
  context: EngineContext,
  entity: EntityDocument,
): Promise<Result<Revision, EngineError>> {
  return resultOf(async () => {
    assertUuidV7(entity.id, "Entity ID");
    requiredEntity(context, entity.id);
    validateEntityType(entity.type);
    const name = requiredText(entity.name, "Entity name");
    const mutation = await context.store.semantic(
      {
        operation: "write_entity",
        tables: ["entities"],
        details: { entityId: entity.id, type: entity.type },
        writeSet: [`entity:${entity.id}`],
      },
      () => {
        context.store.db
          .prepare(
            `UPDATE entities
             SET type=?, name=?, description=?, prompt=?, data_json=?
             WHERE entity_id=?`,
          )
          .run(
            entity.type,
            name,
            entity.description ?? null,
            entity.prompt ?? null,
            canonicalJson(entity.data),
            entity.id,
          );
      },
    );
    return ok(revisionFor(context, mutation.revision), mutation.revision);
  });
}

async function deleteEntity(
  context: EngineContext,
  entityId: string,
): Promise<Result<{ entityId: string }, EngineError>> {
  return resultOf(async () => {
    assertUuidV7(entityId, "Entity ID");
    requiredEntity(context, entityId);
    const cells = context.store.db
      .prepare(
        `SELECT notebook_id, cell_id FROM cells
         WHERE output_entity_id=? ORDER BY notebook_id, cell_id`,
      )
      .all(entityId) as unknown as Array<{
      notebook_id: string;
      cell_id: string;
    }>;
    const taggedArtifacts = context.store.db
      .prepare(
        `SELECT artifact_id, facet, tag_key FROM artifact_tags
         WHERE entity_id=? ORDER BY artifact_id, facet, tag_key`,
      )
      .all(entityId) as unknown as Array<{
      artifact_id: string;
      facet: string;
      tag_key: string;
    }>;
    if (cells.length > 0 || taggedArtifacts.length > 0) {
      throw new EngineFault({
        code: "IN_USE",
        message: `Entity is still referenced: ${entityId}`,
        details: {
          references: [
            ...cells.map((cell) => ({
              kind: "cell.output_entity",
              id: `${cell.notebook_id}/${cell.cell_id}`,
            })),
            ...taggedArtifacts.map((tag) => ({
              kind: "artifact_tag.entity",
              id: `${tag.artifact_id}/${tag.facet}:${tag.tag_key}`,
            })),
          ],
        },
      });
    }
    const mutation = await context.store.semantic(
      {
        operation: "delete_entity",
        tables: ["entities"],
        details: { entityId },
        writeSet: [`entity:${entityId}`],
      },
      () => {
        context.store.db
          .prepare("DELETE FROM entities WHERE entity_id=?")
          .run(entityId);
      },
    );
    return ok({ entityId }, mutation.revision);
  });
}

async function createNotebook(
  context: EngineContext,
  name: string,
): Promise<Result<NotebookDocument, EngineError>> {
  return resultOf(async () => {
    const normalizedName = requiredText(name, "Notebook name");
    const notebookId = newUuidV7();
    const mutation = await context.store.semantic(
      {
        operation: "create_notebook",
        tables: ["notebooks"],
        details: { notebookId, name: normalizedName },
        writeSet: [`notebook:${notebookId}`],
      },
      (_operationId, now) => {
        context.store.db
          .prepare(
            `INSERT INTO notebooks(
              notebook_id, name, created_at
            ) VALUES (?, ?, ?)`,
          )
          .run(notebookId, normalizedName, now);
      },
    );
    return ok(requiredNotebook(context, notebookId), mutation.revision);
  });
}

function listNotebooks(context: EngineContext): NotebookDocument[] {
  const rows = context.store.db
    .prepare(`${NOTEBOOK_SELECT} ORDER BY created_at, notebook_id`)
    .all() as unknown as NotebookRow[];
  return rows.map((row) => notebookFromRows(context, row));
}

async function writeNotebook(
  context: EngineContext,
  notebook: NotebookDocument,
  options?: WriteNotebookOptions,
): Promise<Result<Revision, EngineError>> {
  return resultOf(async () => {
    assertUuidV7(notebook.id, "Notebook ID");
    requiredNotebook(context, notebook.id);
    validateNotebook(context, notebook);
    const mutation = await context.store.semantic(
      {
        operation: options?.operation ?? "write_notebook",
        tables: [
          "notebooks",
          "notebook_fields",
          "cells",
          "notebook_cell_executions",
          "notebook_generation_plans",
          "notebook_run_plans",
          "edges",
          "cell_references",
          "pinned_search_results",
        ],
        details: { notebookId: notebook.id, ...options?.details },
        ...(options?.artifactId ? { artifactId: options.artifactId } : {}),
        writeSet: [
          `notebook:${notebook.id}`,
          ...notebook.cells.map((cell) => `cell:${notebook.id}:${cell.id}`),
          ...notebook.edges.map((edge) => `edge:${notebook.id}:${edge.id}`),
        ],
      },
      () => {
        context.store.db
          .prepare(`UPDATE notebooks SET name=? WHERE notebook_id=?`)
          .run(requiredText(notebook.name, "Notebook name"), notebook.id);
        synchronizeNotebookChildren(context, notebook);
        synchronizeNotebookState(context, notebook);
      },
    );
    return ok(revisionFor(context, mutation.revision), mutation.revision);
  });
}

function cellHistory(
  context: EngineContext,
  notebookId: string,
  cellId: string,
  options?: { limit?: number },
): CellHistoryEntry[] {
  assertUuidV7(notebookId, "Notebook ID");
  assertUuidV7(cellId, "Cell ID");
  const limit = Math.max(1, Math.min(options?.limit ?? 50, 500));
  const commitMeta = commitMetaByHash(context);
  type HistoryCellRow = NotebookCellRow & {
    notebook_id: string;
    commit_hash: string;
    committer: string;
    commit_date: string;
  };
  let rows: HistoryCellRow[];
  try {
    rows = context.store.db
      .prepare(
        `SELECT notebook_id, cell_id, type, label, grid_row, grid_column,
                output_entity_id, prompt, provider, model, operation, tool,
                inputs_json, output_artifact_id, commit_hash, committer, commit_date
         FROM dolt_history_cells
         WHERE notebook_id=? AND cell_id=?
         ORDER BY commit_date DESC
         LIMIT ?`,
      )
      .all(notebookId, cellId, limit) as unknown as HistoryCellRow[];
  } catch {
    rows = (
      context.store.db.doltHistoryOf("cells") as unknown as HistoryCellRow[]
    )
      .filter(
        (row) => row.notebook_id === notebookId && row.cell_id === cellId,
      )
      .sort((left, right) =>
        right.commit_date.localeCompare(left.commit_date),
      )
      .slice(0, limit);
  }
  return rows.map((row) => {
    const meta = commitMeta.get(row.commit_hash);
    return {
      commitHash: row.commit_hash,
      commitDate: commitDateIso(row.commit_date),
      committer: row.committer,
      ...(meta?.operation ? { operation: meta.operation } : {}),
      ...(meta?.operationId ? { operationId: meta.operationId } : {}),
      ...(meta?.artifactId ? { artifactId: meta.artifactId } : {}),
      ...(meta?.details ? { details: meta.details } : {}),
      cell: rowToCell(row, [], []),
    };
  });
}

function executionHistory(
  context: EngineContext,
  notebookId: string,
  cellId: string,
  options?: { limit?: number },
): ExecutionHistoryEntry[] {
  assertUuidV7(notebookId, "Notebook ID");
  assertUuidV7(cellId, "Cell ID");
  const limit = Math.max(1, Math.min(options?.limit ?? 50, 500));
  const commitMeta = commitMetaByHash(context);
  type HistoryExecutionRow = NotebookCellExecutionRow & {
    notebook_id: string;
    commit_hash: string;
    committer: string;
    commit_date: string;
  };
  let rows: HistoryExecutionRow[];
  try {
    rows = context.store.db
      .prepare(
        `SELECT notebook_id, cell_id, fingerprint, status, output_artifact_id,
                provider_artifact_id, run_id, completed_at, started_at,
                updated_at, tool, error, stale, fixture_baseline,
                commit_hash, committer, commit_date
         FROM dolt_history_notebook_cell_executions
         WHERE notebook_id=? AND cell_id=?
         ORDER BY commit_date DESC
         LIMIT ?`,
      )
      .all(notebookId, cellId, limit) as unknown as HistoryExecutionRow[];
  } catch {
    rows = (
      context.store.db.doltHistoryOf(
        "notebook_cell_executions",
      ) as unknown as HistoryExecutionRow[]
    )
      .filter(
        (row) => row.notebook_id === notebookId && row.cell_id === cellId,
      )
      .sort((left, right) =>
        right.commit_date.localeCompare(left.commit_date),
      )
      .slice(0, limit);
  }
  return rows.map((row) => {
    const meta = commitMeta.get(row.commit_hash);
    return {
      commitHash: row.commit_hash,
      commitDate: commitDateIso(row.commit_date),
      committer: row.committer,
      notebookId: row.notebook_id,
      cellId: row.cell_id,
      ...(meta?.operation ? { operation: meta.operation } : {}),
      ...(meta?.operationId ? { operationId: meta.operationId } : {}),
      ...(meta?.artifactId ? { artifactId: meta.artifactId } : {}),
      ...(meta?.details ? { details: meta.details } : {}),
      execution: executionFromRow(row),
    };
  });
}

function commitMetaByHash(
  context: EngineContext,
): Map<
  string,
  {
    operation?: string;
    operationId?: string;
    artifactId?: string;
    details?: Record<string, unknown>;
  }
> {
  const map = new Map<
    string,
    {
      operation?: string;
      operationId?: string;
      artifactId?: string;
      details?: Record<string, unknown>;
    }
  >();
  for (const commit of context.store.db.doltLog()) {
    const parsed = parseCommitMessage(commit.message);
    if (!parsed) continue;
    map.set(commit.commit_hash, {
      operation: parsed.operation,
      operationId: parsed.operationId,
      ...(parsed.artifactId ? { artifactId: parsed.artifactId } : {}),
      details: parsed.details,
    });
  }
  return map;
}

async function insertNotebookCell(
  context: EngineContext,
  notebookId: string,
  cell: NotebookCell,
): Promise<Result<Revision, EngineError>> {
  return resultOf(async () => {
    assertUuidV7(notebookId, "Notebook ID");
    const notebook = requiredNotebook(context, notebookId);
    if (notebook.cells.some((existing) => existing.id === cell.id)) {
      throw new Error(`Cell already exists: ${cell.id}`);
    }
    const prospective = { ...notebook, cells: [...notebook.cells, cell] };
    validateCellFields(context, prospective, cell);
    assertCellSlotFree(context, notebookId, cell);
    const mutation = await context.store.semantic(
      {
        operation: "insert_cell",
        tables: ["cells", "cell_references", "pinned_search_results"],
        details: { notebookId, cellId: cell.id },
        writeSet: [`notebook:${notebookId}`, `cell:${notebookId}:${cell.id}`],
      },
      () => {
        upsertNotebookCell(context, notebookId, cell);
        repairCellSlots(context, notebookId, cell.id);
      },
    );
    return ok(revisionFor(context, mutation.revision), mutation.revision);
  });
}

async function updateNotebookCell(
  context: EngineContext,
  notebookId: string,
  cell: NotebookCell,
): Promise<Result<Revision, EngineError>> {
  return resultOf(async () => {
    assertUuidV7(notebookId, "Notebook ID");
    const notebook = requiredNotebook(context, notebookId);
    if (!notebook.cells.some((existing) => existing.id === cell.id)) {
      throw new EngineFault({
        code: "NOT_FOUND",
        message: `Cell not found: ${cell.id}`,
      });
    }
    const prospective = {
      ...notebook,
      cells: notebook.cells.map((existing) =>
        existing.id === cell.id ? cell : existing,
      ),
    };
    validateCellFields(context, prospective, cell);
    assertCellSlotFree(context, notebookId, cell);
    const mutation = await context.store.semantic(
      {
        operation: "update_cell",
        tables: ["cells", "cell_references", "pinned_search_results"],
        details: { notebookId, cellId: cell.id },
        writeSet: [`notebook:${notebookId}`, `cell:${notebookId}:${cell.id}`],
      },
      () => {
        upsertNotebookCell(context, notebookId, cell);
        repairCellSlots(context, notebookId, cell.id);
      },
    );
    return ok(revisionFor(context, mutation.revision), mutation.revision);
  });
}

async function moveNotebookCell(
  context: EngineContext,
  notebookId: string,
  cellId: string,
  slot: NotebookCell["slot"],
): Promise<Result<Revision, EngineError>> {
  return resultOf(async () => {
    assertUuidV7(notebookId, "Notebook ID");
    assertUuidV7(cellId, "Cell ID");
    const notebook = requiredNotebook(context, notebookId);
    const existing = notebook.cells.find((cell) => cell.id === cellId);
    if (!existing) {
      throw new EngineFault({
        code: "NOT_FOUND",
        message: `Cell not found: ${cellId}`,
      });
    }
    return updateNotebookCell(context, notebookId, { ...existing, slot });
  });
}

async function removeNotebookCell(
  context: EngineContext,
  notebookId: string,
  cellId: string,
): Promise<Result<Revision, EngineError>> {
  return resultOf(async () => {
    assertUuidV7(notebookId, "Notebook ID");
    assertUuidV7(cellId, "Cell ID");
    requiredNotebook(context, notebookId);
    const found = context.store.db
      .prepare(
        "SELECT 1 AS present FROM cells WHERE notebook_id=? AND cell_id=?",
      )
      .get(notebookId, cellId);
    if (!found) {
      throw new EngineFault({
        code: "NOT_FOUND",
        message: `Cell not found: ${cellId}`,
      });
    }
    const mutation = await context.store.semantic(
      {
        operation: "remove_cell",
        tables: [
          "cells",
          "generations",
          "notebook_cell_executions",
          "notebook_generation_plans",
          "edges",
          "cell_references",
          "pinned_search_results",
        ],
        details: { notebookId, cellId },
        writeSet: [`notebook:${notebookId}`, `cell:${notebookId}:${cellId}`],
      },
      () => {
        context.store.db
          .prepare("DELETE FROM cells WHERE notebook_id=? AND cell_id=?")
          .run(notebookId, cellId);
        repairCellSlots(context, notebookId);
      },
    );
    return ok(revisionFor(context, mutation.revision), mutation.revision);
  });
}

function assertCellSlotFree(
  context: EngineContext,
  notebookId: string,
  cell: NotebookCell,
): void {
  const requested = new Set(notebookCellOccupiedSlots(cell).map(
    (slot) => `${slot.row}:${slot.column}`,
  ));
  const others = requiredNotebook(context, notebookId).cells.filter(
    (existing) => existing.id !== cell.id,
  );
  if (notebookOccupiedSlots(others).some(
    (slot) => requested.has(`${slot.row}:${slot.column}`),
  )) {
    throw new Error(`Cell slot is occupied: ${cell.slot.row}:${cell.slot.column}`);
  }
}

function repairCellSlots(
  context: EngineContext,
  notebookId: string,
  protectedCellId?: string,
): void {
  const rows = context.store.db.prepare(
    `SELECT cell_id, type, grid_row, grid_column FROM cells
     WHERE notebook_id=? ORDER BY grid_row, grid_column, cell_id`,
  ).all(notebookId) as unknown as Array<{
    cell_id: string;
    type: string;
    grid_row: number;
    grid_column: number;
  }>;
  const ranked = [...rows].sort((left, right) =>
    Number(right.cell_id === protectedCellId) - Number(left.cell_id === protectedCellId)
    || Number(right.type === "timeline") - Number(left.type === "timeline"),
  );
  const occupied: NotebookCell["slot"][] = [];
  const keys = new Set<string>();
  const displaced: typeof rows = [];
  for (const row of ranked) {
    const slots = notebookCellOccupiedSlots({
      type: row.type,
      slot: { row: row.grid_row, column: row.grid_column },
    });
    if (slots.some((slot) => keys.has(`${slot.row}:${slot.column}`))) {
      displaced.push(row);
      continue;
    }
    occupied.push(...slots);
    for (const slot of slots) keys.add(`${slot.row}:${slot.column}`);
  }
  const move = context.store.db.prepare(
    `UPDATE cells SET grid_row=?, grid_column=? WHERE notebook_id=? AND cell_id=?`,
  );
  for (const row of displaced) {
    const slot = row.type === "timeline"
      ? firstEmptyNotebookGridRow(occupied)
      : firstEmptyNotebookGridSlots(occupied, 1)[0]!;
    move.run(slot.row, slot.column, notebookId, row.cell_id);
    occupied.push(...notebookCellOccupiedSlots({ type: row.type, slot }));
  }
}

function upsertNotebookCell(
  context: EngineContext,
  notebookId: string,
  cell: NotebookCell,
): void {
  const normalized = normalizeCellForWrite(cell);
  context.store.db
    .prepare(
      `INSERT INTO cells(
        notebook_id, cell_id, type, label, grid_row, grid_column,
        output_entity_id, prompt, provider, model, operation, tool,
        inputs_json, output_artifact_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(notebook_id, cell_id) DO UPDATE SET
        type=excluded.type,
        label=excluded.label,
        grid_row=excluded.grid_row,
        grid_column=excluded.grid_column,
        output_entity_id=excluded.output_entity_id,
        prompt=excluded.prompt,
        provider=excluded.provider,
        model=excluded.model,
        operation=excluded.operation,
        tool=excluded.tool,
        inputs_json=excluded.inputs_json,
        output_artifact_id=excluded.output_artifact_id`,
    )
    .run(
      notebookId,
      normalized.id,
      normalized.type,
      normalized.label?.trim() || null,
      normalized.slot.row,
      normalized.slot.column,
      normalized.outputEntityId ?? null,
      normalized.prompt ?? null,
      normalized.provider ?? null,
      normalized.model ?? null,
      normalized.operation ?? null,
      normalized.tool ?? null,
      canonicalJson(normalized.inputs ?? {}),
      normalized.outputArtifactId ?? null,
    );
  synchronizeCellReferences(context, notebookId, normalized);
  synchronizePinnedResults(context, notebookId, normalized);
}

async function deleteNotebook(
  context: EngineContext,
  notebookId: string,
): Promise<Result<{ notebookId: string }, EngineError>> {
  return resultOf(async () => {
    assertUuidV7(notebookId, "Notebook ID");
    requiredNotebook(context, notebookId);
    const mutation = await context.store.semantic(
      {
        operation: "delete_notebook",
        tables: [
          "notebooks",
          "notebook_fields",
          "cells",
          "generations",
          "notebook_cell_executions",
          "notebook_generation_plans",
          "notebook_run_plans",
          "edges",
          "runs",
          "cell_references",
          "pinned_search_results",
        ],
        details: { notebookId },
        writeSet: [`notebook:${notebookId}`],
      },
      () => {
        context.store.db
          .prepare("DELETE FROM notebooks WHERE notebook_id=?")
          .run(notebookId);
      },
    );
    return ok({ notebookId }, mutation.revision);
  });
}

async function recordNotebookRun(
  context: EngineContext,
  run: NotebookRun,
): Promise<Result<Revision, EngineError>> {
  return resultOf(async () => {
    assertUuidV7(run.id, "Notebook run ID");
    assertUuidV7(run.notebookId, "Notebook ID");
    requiredNotebook(context, run.notebookId);
    validateRunStatus(run.status);
    const startedAt = requiredDate(run.startedAt, "Notebook run startedAt");
    const completedAt = requiredDate(
      run.completedAt,
      "Notebook run completedAt",
    );
    if (completedAt < startedAt) {
      throw new Error("Notebook run completedAt must not precede startedAt");
    }
    const mutation = await context.store.semantic(
      {
        operation: "record_notebook_run",
        tables: ["runs"],
        details: { notebookId: run.notebookId, runId: run.id },
        writeSet: [`run:${run.id}`],
      },
      () => {
        context.store.db
          .prepare(
            `INSERT INTO runs(
              run_id, notebook_id, status, started_at,
              completed_at, cell_order_json, outputs_json, error
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            run.id,
            run.notebookId,
            run.status,
            startedAt,
            completedAt,
            canonicalJson(run.cellOrder),
            canonicalJson(run.outputs),
            run.error ?? null,
          );
      },
    );
    return ok(revisionFor(context, mutation.revision), mutation.revision);
  });
}

function requiredEntity(
  context: EngineContext,
  entityId: string,
): EntityDocument {
  const row = context.store.db
    .prepare(`${ENTITY_SELECT} WHERE entity_id=?`)
    .get(entityId) as unknown as EntityRow | undefined;
  if (!row) throw new Error(`Entity not found: ${entityId}`);
  return rowToEntity(row);
}

function rowToEntity(row: EntityRow): EntityDocument {
  return {
    id: row.entity_id,
    type: row.type,
    name: row.name,
    ...(row.description ? { description: row.description } : {}),
    ...(row.prompt ? { prompt: row.prompt } : {}),
    data: parseJson<Record<string, unknown>>(row.data_json, {}),
    createdAt: new Date(row.created_at).toISOString(),
  };
}

function requiredNotebook(
  context: EngineContext,
  notebookId: string,
): NotebookDocument {
  const row = context.store.db
    .prepare(`${NOTEBOOK_SELECT} WHERE notebook_id=?`)
    .get(notebookId) as unknown as NotebookRow | undefined;
  if (!row) throw new Error(`Notebook not found: ${notebookId}`);
  return notebookFromRows(context, row);
}

function notebookFromRows(
  context: EngineContext,
  row: NotebookRow,
): NotebookDocument {
  const fields = context.store.db
    .prepare(
      `SELECT field, value_json
       FROM notebook_fields WHERE notebook_id=?
       ORDER BY field`,
    )
    .all(row.notebook_id) as unknown as NotebookFieldRow[];
  const cells = context.store.db
    .prepare(
      `SELECT cell_id, type, label, grid_row, grid_column, output_entity_id,
              prompt, provider, model, operation, tool,
              inputs_json, output_artifact_id
       FROM cells WHERE notebook_id=?
       ORDER BY grid_row, grid_column, cell_id`,
    )
    .all(row.notebook_id) as unknown as NotebookCellRow[];
  const edges = context.store.db
    .prepare(
      `SELECT edge_id, source_cell_id, target_cell_id, target_input
       FROM edges WHERE notebook_id=? ORDER BY edge_id`,
    )
    .all(row.notebook_id) as unknown as NotebookEdgeRow[];
  const references = context.store.db
    .prepare(
      `SELECT cell_id, reference_id, kind, target_id, snapshot_json, ordinal
       FROM cell_references
       WHERE notebook_id=?
       ORDER BY cell_id, ordinal, reference_id`,
    )
    .all(row.notebook_id) as unknown as NotebookReferenceRow[];
  const pinnedResults = context.store.db
    .prepare(
      `SELECT cell_id, result_id, artifact_id, object_hash, location_json,
              representative_json, query_json, signals_json,
              selected_revision, ordinal, created_at
       FROM pinned_search_results
       WHERE notebook_id=?
       ORDER BY cell_id, ordinal, result_id`,
    )
    .all(row.notebook_id) as unknown as PinnedSearchResultRow[];
  const executions = context.store.db
    .prepare(
      `SELECT cell_id, fingerprint, status, output_artifact_id,
              provider_artifact_id, run_id, completed_at, started_at,
              updated_at, tool, error, stale, fixture_baseline
       FROM notebook_cell_executions
       WHERE notebook_id=? ORDER BY cell_id`,
    )
    .all(row.notebook_id) as unknown as NotebookCellExecutionRow[];
  const generationPlans = context.store.db
    .prepare(
      `SELECT plan_id, cell_id, status, plan_json, output_artifact_id,
              error, created_at, updated_at
       FROM notebook_generation_plans
       WHERE notebook_id=? ORDER BY created_at, plan_id`,
    )
    .all(row.notebook_id) as unknown as NotebookGenerationPlanRow[];
  const runPlans = context.store.db
    .prepare(
      `SELECT plan_id, status, plan_json, paid_cell_ids_json,
              cell_fingerprints_json, known_cost_usd, unknown_cost_count,
              created_at, updated_at, run_id, outputs_json, error
       FROM notebook_run_plans
       WHERE notebook_id=? ORDER BY created_at, plan_id`,
    )
    .all(row.notebook_id) as unknown as NotebookRunPlanRow[];
  const field = new Map(
    fields.map((item) => [
      item.field,
      parseJson<unknown>(item.value_json, null),
    ]),
  );
  return {
    id: row.notebook_id,
    name: row.name,
    ...(typeof field.get("description") === "string"
      ? { description: field.get("description") as string }
      : {}),
    ...(typeof field.get("lifecycle_state") === "string"
      ? { lifecycleState: field.get("lifecycle_state") as string }
      : {}),
    ...(typeof field.get("workflow_version") === "number"
      ? { workflowVersion: field.get("workflow_version") as number }
      : {}),
    ...(typeof field.get("analysis_revision") === "string"
      ? { analysisRevision: field.get("analysis_revision") as string }
      : {}),
    ...(isRecord(field.get("fixture"))
      ? { fixture: field.get("fixture") as NotebookDocument["fixture"] }
      : {}),
    execution: Object.fromEntries(
      executions.map((execution) => [
        execution.cell_id,
        executionFromRow(execution),
      ]),
    ),
    generationPlans: generationPlans.map(generationPlanFromRow),
    notebookRunPlans: runPlans.map(runPlanFromRow),
    cells: cells.map((cell) =>
      rowToCell(
        cell,
        references.filter((reference) => reference.cell_id === cell.cell_id),
        pinnedResults.filter((result) => result.cell_id === cell.cell_id),
      ),
    ),
    edges: edges.map(rowToEdge),
    createdAt: new Date(row.created_at).toISOString(),
  };
}

function validateNotebook(
  context: EngineContext,
  notebook: NotebookDocument,
): void {
  const cellIds = new Set<string>();
  const occupiedSlots = new Set<string>();
  for (const cell of notebook.cells) {
    if (cellIds.has(cell.id)) throw new Error(`Duplicate cell ID: ${cell.id}`);
    cellIds.add(cell.id);
    for (const occupied of notebookCellOccupiedSlots(cell)) {
      const slot = `${occupied.row}:${occupied.column}`;
      if (occupiedSlots.has(slot)) throw new Error(`Duplicate cell slot: ${slot}`);
      occupiedSlots.add(slot);
    }
    validateCellFields(context, notebook, cell);
  }
  const edgeIds = new Set<string>();
  const occupiedInputs = new Set<string>();
  for (const edge of notebook.edges) {
    assertUuidV7(edge.id, "Edge ID");
    if (edgeIds.has(edge.id)) throw new Error(`Duplicate edge ID: ${edge.id}`);
    edgeIds.add(edge.id);
    if (!cellIds.has(edge.source) || !cellIds.has(edge.target)) {
      throw new Error(`Edge ${edge.id} must reference cells in the notebook`);
    }
    const targetInput = requiredText(edge.targetInput, "Edge targetInput");
    const inputKey = `${edge.target}:${targetInput}`;
    if (occupiedInputs.has(inputKey)) {
      throw new Error(`Duplicate target input: ${edge.target} ${targetInput}`);
    }
    occupiedInputs.add(inputKey);
  }
}

function validateCellFields(
  context: EngineContext,
  notebook: NotebookDocument,
  cell: NotebookCell,
): void {
  assertUuidV7(cell.id, "Cell ID");
  if (!NOTEBOOK_CELL_TYPE_SET.has(cell.type)) {
    throw new Error(`Invalid cell type: ${cell.type}`);
  }
  if (!isNotebookGridSlot(cell.slot)) {
    throw new Error(
      `Cell slot must be within ${NOTEBOOK_GRID_ADDRESS_RANGE}: ${cell.id}`,
    );
  }
  if (cell.type === "timeline") {
    if (cell.slot.column !== 0) throw new Error("Timeline must start in column 1");
    if (notebook.cells.some((other) => other.id !== cell.id && other.type === "timeline")) {
      throw new Error("A notebook can contain only one timeline");
    }
    if (cell.outputArtifactId || cell.outputEntityId || cell.tool || cell.operation
      || notebook.edges.some((edge) => edge.source === cell.id || edge.target === cell.id)) {
      throw new Error("Timeline is a sequence view and cannot execute or connect to cells");
    }
  }
  if (cell.type === "goal" && (
    cell.outputArtifactId || cell.outputEntityId || cell.tool || cell.operation
    || notebook.edges.some((edge) => {
      if (edge.source === cell.id) return true;
      if (edge.target !== cell.id) return false;
      const source = notebook.cells.find((candidate) => candidate.id === edge.source);
      return !/^character(?:_[2-8])?$/.test(edge.targetInput)
        || (source?.type !== "image" && source?.type !== "generate_image");
    })
  )) {
    throw new Error("Goal is a saved plan and only accepts character image inputs");
  }
  if (cell.type === "post" && (
    cell.outputEntityId || cell.tool || cell.operation
    || notebook.edges.some((edge) => {
      if (edge.source === cell.id) return true;
      if (edge.target !== cell.id) return false;
      const source = notebook.cells.find((candidate) => candidate.id === edge.source);
      return edge.targetInput !== "post" || !source
        || !["image", "video", "generate_image", "generate_video", "concat", "splice", "split_video"].includes(source.type);
    })
  )) {
    throw new Error("Post is a publication record and only accepts a source media input");
  }
  if (cell.outputEntityId) {
    assertUuidV7(cell.outputEntityId, "Cell output entity ID");
    requiredEntity(context, cell.outputEntityId);
  }
  if (cell.outputArtifactId) {
    assertUuidV7(cell.outputArtifactId, "Cell output artifact ID");
    context.artifactRowById(cell.outputArtifactId);
  }
  validateCellReferences(context, notebook, cell);
  validatePinnedResults(context, cell);
}

function synchronizeNotebookChildren(
  context: EngineContext,
  notebook: NotebookDocument,
): void {
  deleteMissing(
    context,
    "edges",
    "edge_id",
    notebook.id,
    notebook.edges.map((edge) => edge.id),
  );
  deleteMissing(
    context,
    "cells",
    "cell_id",
    notebook.id,
    notebook.cells.map((cell) => cell.id),
  );
  for (const cell of notebook.cells) {
    upsertNotebookCell(context, notebook.id, cell);
  }
  repairCellSlots(context, notebook.id);
  const upsertEdge = context.store.db.prepare(
    `INSERT INTO edges(
      notebook_id, edge_id, source_cell_id, target_cell_id, target_input
    ) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(notebook_id, edge_id) DO UPDATE SET
      source_cell_id=excluded.source_cell_id,
      target_cell_id=excluded.target_cell_id,
      target_input=excluded.target_input`,
  );
  for (const edge of notebook.edges) {
    upsertEdge.run(
      notebook.id,
      edge.id,
      edge.source,
      edge.target,
      edge.targetInput,
    );
  }
}

function synchronizeNotebookState(
  context: EngineContext,
  notebook: NotebookDocument,
): void {
  synchronizeNotebookFields(context, notebook);
  synchronizeCellExecutions(context, notebook);
  synchronizeGenerationPlans(context, notebook);
  synchronizeRunPlans(context, notebook);
}

function synchronizeNotebookFields(
  context: EngineContext,
  notebook: NotebookDocument,
): void {
  const values = new Map<string, unknown>();
  if (notebook.description !== undefined) {
    values.set("description", notebook.description);
  }
  if (notebook.lifecycleState !== undefined) {
    values.set("lifecycle_state", notebook.lifecycleState);
  }
  if (notebook.workflowVersion !== undefined) {
    if (!Number.isSafeInteger(notebook.workflowVersion)) {
      throw new Error("Notebook workflow version must be an integer");
    }
    values.set("workflow_version", notebook.workflowVersion);
  }
  if (notebook.analysisRevision !== undefined) {
    values.set("analysis_revision", notebook.analysisRevision);
  }
  if (notebook.fixture !== undefined) {
    values.set("fixture", notebook.fixture);
  }
  deleteMissingNotebookRows(context, "notebook_fields", "field", notebook.id, [
    ...values.keys(),
  ]);
  const upsert = context.store.db.prepare(
    `INSERT INTO notebook_fields(notebook_id, field, value_json)
     VALUES (?, ?, ?)
     ON CONFLICT(notebook_id, field) DO UPDATE SET
       value_json=excluded.value_json`,
  );
  for (const [field, value] of values) {
    upsert.run(notebook.id, field, canonicalJson(value));
  }
}

function synchronizeCellExecutions(
  context: EngineContext,
  notebook: NotebookDocument,
): void {
  const entries = Object.entries(notebook.execution ?? {});
  const cellIds = new Set(notebook.cells.map((cell) => cell.id));
  for (const [cellId] of entries) {
    if (!cellIds.has(cellId)) {
      throw new Error(`Notebook execution references missing cell: ${cellId}`);
    }
  }
  deleteMissingNotebookRows(
    context,
    "notebook_cell_executions",
    "cell_id",
    notebook.id,
    entries.map(([cellId]) => cellId),
  );
  const upsert = context.store.db.prepare(
    `INSERT INTO notebook_cell_executions(
       notebook_id, cell_id, fingerprint, status, output_artifact_id,
       provider_artifact_id, run_id, completed_at, started_at, updated_at,
       tool, error, stale, fixture_baseline
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(notebook_id, cell_id) DO UPDATE SET
       fingerprint=excluded.fingerprint,
       status=excluded.status,
       output_artifact_id=excluded.output_artifact_id,
       provider_artifact_id=excluded.provider_artifact_id,
       run_id=excluded.run_id,
       completed_at=excluded.completed_at,
       started_at=excluded.started_at,
       updated_at=excluded.updated_at,
       tool=excluded.tool,
       error=excluded.error,
       stale=excluded.stale,
       fixture_baseline=excluded.fixture_baseline`,
  );
  for (const [cellId, execution] of entries) {
    upsert.run(
      notebook.id,
      cellId,
      execution.fingerprint ?? null,
      execution.status ?? null,
      execution.outputArtifactId ?? null,
      execution.providerArtifactId ?? null,
      execution.runId ?? null,
      execution.completedAt ?? null,
      execution.startedAt ?? null,
      execution.updatedAt ?? null,
      execution.tool ?? null,
      execution.error ?? null,
      execution.stale === true ? 1 : 0,
      execution.fixtureBaseline === true ? 1 : 0,
    );
  }
}

function synchronizeGenerationPlans(
  context: EngineContext,
  notebook: NotebookDocument,
): void {
  const plans = notebook.generationPlans ?? [];
  assertUnique(
    plans.map((plan) => plan.planId),
    "generation plan ID",
  );
  deleteMissingNotebookRows(
    context,
    "notebook_generation_plans",
    "plan_id",
    notebook.id,
    plans.map((plan) => plan.planId),
  );
  const upsert = context.store.db.prepare(
    `INSERT INTO notebook_generation_plans(
       notebook_id, plan_id, cell_id, status, plan_json,
       output_artifact_id, error, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(notebook_id, plan_id) DO UPDATE SET
       cell_id=excluded.cell_id,
       status=excluded.status,
       plan_json=excluded.plan_json,
       output_artifact_id=excluded.output_artifact_id,
       error=excluded.error,
       created_at=excluded.created_at,
       updated_at=excluded.updated_at`,
  );
  for (const plan of plans) {
    upsert.run(
      notebook.id,
      requiredText(plan.planId, "Generation plan ID"),
      requiredText(plan.cellId, "Generation plan cell ID"),
      requiredText(plan.status, "Generation plan status"),
      canonicalJson(plan.plan),
      plan.outputArtifactId ?? null,
      plan.error ?? null,
      requiredText(plan.createdAt, "Generation plan created time"),
      requiredText(plan.updatedAt, "Generation plan updated time"),
    );
  }
}

function synchronizeRunPlans(
  context: EngineContext,
  notebook: NotebookDocument,
): void {
  const plans = notebook.notebookRunPlans ?? [];
  assertUnique(
    plans.map((plan) => plan.planId),
    "notebook run plan ID",
  );
  deleteMissingNotebookRows(
    context,
    "notebook_run_plans",
    "plan_id",
    notebook.id,
    plans.map((plan) => plan.planId),
  );
  const upsert = context.store.db.prepare(
    `INSERT INTO notebook_run_plans(
       notebook_id, plan_id, status, plan_json, paid_cell_ids_json,
       cell_fingerprints_json, known_cost_usd, unknown_cost_count,
       created_at, updated_at, run_id, outputs_json, error
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(notebook_id, plan_id) DO UPDATE SET
       status=excluded.status,
       plan_json=excluded.plan_json,
       paid_cell_ids_json=excluded.paid_cell_ids_json,
       cell_fingerprints_json=excluded.cell_fingerprints_json,
       known_cost_usd=excluded.known_cost_usd,
       unknown_cost_count=excluded.unknown_cost_count,
       created_at=excluded.created_at,
       updated_at=excluded.updated_at,
       run_id=excluded.run_id,
       outputs_json=excluded.outputs_json,
       error=excluded.error`,
  );
  for (const plan of plans) {
    upsert.run(
      notebook.id,
      requiredText(plan.planId, "Notebook run plan ID"),
      requiredText(plan.status, "Notebook run plan status"),
      canonicalJson(plan.plan),
      canonicalJson(plan.paidCellIds),
      canonicalJson(plan.cellDefinitionFingerprints),
      nonNegativeFinite(plan.knownCostUsd, "Notebook run plan known cost"),
      nonNegativeInteger(
        plan.unknownCostCount,
        "Notebook run plan unknown cost count",
      ),
      requiredText(plan.createdAt, "Notebook run plan created time"),
      requiredText(plan.updatedAt, "Notebook run plan updated time"),
      plan.runId ?? null,
      plan.outputs === undefined ? null : canonicalJson(plan.outputs),
      plan.error ?? null,
    );
  }
}

function deleteMissingNotebookRows(
  context: EngineContext,
  table:
    | "notebook_fields"
    | "notebook_cell_executions"
    | "notebook_generation_plans"
    | "notebook_run_plans",
  idColumn: "field" | "cell_id" | "plan_id",
  notebookId: string,
  ids: string[],
): void {
  if (ids.length === 0) {
    context.store.db
      .prepare(`DELETE FROM ${table} WHERE notebook_id=?`)
      .run(notebookId);
    return;
  }
  const placeholders = ids.map(() => "?").join(", ");
  context.store.db
    .prepare(
      `DELETE FROM ${table}
       WHERE notebook_id=? AND ${idColumn} NOT IN (${placeholders})`,
    )
    .run(notebookId, ...ids);
}

function deleteMissing(
  context: EngineContext,
  table: "cells" | "edges",
  idColumn: "cell_id" | "edge_id",
  notebookId: string,
  ids: string[],
): void {
  if (ids.length === 0) {
    context.store.db
      .prepare(`DELETE FROM ${table} WHERE notebook_id=?`)
      .run(notebookId);
    return;
  }
  const placeholders = ids.map(() => "?").join(", ");
  context.store.db
    .prepare(
      `DELETE FROM ${table}
       WHERE notebook_id=? AND ${idColumn} NOT IN (${placeholders})`,
    )
    .run(notebookId, ...ids);
}

function validateCellReferences(
  context: EngineContext,
  notebook: NotebookDocument,
  cell: NotebookCell,
): void {
  const ids = new Set<string>();
  const ordinals = new Set<number>();
  for (const reference of cell.references ?? []) {
    assertUuidV7(reference.id, "Cell reference ID");
    if (ids.has(reference.id)) {
      throw new Error(`Duplicate cell reference ID: ${reference.id}`);
    }
    ids.add(reference.id);
    validateOrdinal(reference.ordinal, "Cell reference ordinal");
    if (ordinals.has(reference.ordinal)) {
      throw new Error(`Duplicate cell reference ordinal: ${reference.ordinal}`);
    }
    ordinals.add(reference.ordinal);
    requiredText(reference.targetId, "Cell reference target ID");
    assertReferenceTarget(context, notebook, reference);
  }
}

function assertReferenceTarget(
  context: EngineContext,
  notebook: NotebookDocument,
  reference: NotebookCellReference,
): void {
  if (reference.kind === "artifact") {
    context.artifactRowById(reference.targetId);
    return;
  }
  if (reference.kind === "cell-output") {
    if (!notebook.cells.some((cell) => cell.id === reference.targetId)) {
      throw new Error(`Cell output target not found: ${reference.targetId}`);
    }
    return;
  }
  const table =
    reference.kind === "transcript"
      ? "transcripts"
      : reference.kind === "sequence"
        ? "sequences"
        : "artifact_streams";
  const column =
    reference.kind === "transcript"
      ? "transcript_id"
      : reference.kind === "sequence"
        ? "sequence_id"
        : "stream_id";
  const found = context.store.db
    .prepare(`SELECT 1 AS present FROM ${table} WHERE ${column}=?`)
    .get(reference.targetId);
  if (!found) {
    throw new Error(
      `${reference.kind} target not found: ${reference.targetId}`,
    );
  }
}

function validatePinnedResults(
  context: EngineContext,
  cell: NotebookCell,
): void {
  const ids = new Set<string>();
  const ordinals = new Set<number>();
  for (const result of cell.pinnedResults ?? []) {
    assertUuidV7(result.id, "Pinned search result ID");
    if (ids.has(result.id)) {
      throw new Error(`Duplicate pinned search result ID: ${result.id}`);
    }
    ids.add(result.id);
    validateOrdinal(result.ordinal, "Pinned search result ordinal");
    if (ordinals.has(result.ordinal)) {
      throw new Error(
        `Duplicate pinned search result ordinal: ${result.ordinal}`,
      );
    }
    ordinals.add(result.ordinal);
    context.artifactRowById(result.artifactId);
    requiredText(result.objectHash, "Pinned search result object hash");
    normalizeSearchLocation(result.location);
    requiredText(result.selectedRevision, "Pinned search result revision");
    if (!Number.isSafeInteger(result.createdAt) || result.createdAt < 0) {
      throw new Error(
        "Pinned search result createdAt must be a positive integer",
      );
    }
    const object = context.store.db
      .prepare("SELECT 1 AS present FROM objects WHERE object_hash=?")
      .get(result.objectHash);
    if (!object) {
      throw new Error(
        `Pinned search result object not found: ${result.objectHash}`,
      );
    }
  }
}

function validateOrdinal(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${label} must be a non-negative safe integer`);
  }
}

function synchronizeCellReferences(
  context: EngineContext,
  notebookId: string,
  cell: NotebookCell,
): void {
  const references = cell.references ?? [];
  deleteMissingChildren(
    context,
    "cell_references",
    "reference_id",
    notebookId,
    cell.id,
    references.map((reference) => reference.id),
  );
  const upsert = context.store.db.prepare(
    `INSERT INTO cell_references(
      notebook_id, cell_id, reference_id, kind,
      target_id, snapshot_json, ordinal
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(notebook_id, cell_id, reference_id) DO UPDATE SET
      kind=excluded.kind,
      target_id=excluded.target_id,
      snapshot_json=excluded.snapshot_json,
      ordinal=excluded.ordinal`,
  );
  for (const reference of references) {
    upsert.run(
      notebookId,
      cell.id,
      reference.id,
      reference.kind,
      reference.targetId,
      canonicalJson(reference.snapshot),
      reference.ordinal,
    );
  }
}

function synchronizePinnedResults(
  context: EngineContext,
  notebookId: string,
  cell: NotebookCell,
): void {
  const pinnedResults = cell.pinnedResults ?? [];
  deleteMissingChildren(
    context,
    "pinned_search_results",
    "result_id",
    notebookId,
    cell.id,
    pinnedResults.map((result) => result.id),
  );
  const upsert = context.store.db.prepare(
    `INSERT INTO pinned_search_results(
      notebook_id, cell_id, result_id, artifact_id, object_hash,
      location_json, representative_json, query_json, signals_json,
      selected_revision, ordinal, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(notebook_id, cell_id, result_id) DO UPDATE SET
      artifact_id=excluded.artifact_id,
      object_hash=excluded.object_hash,
      location_json=excluded.location_json,
      representative_json=excluded.representative_json,
      query_json=excluded.query_json,
      signals_json=excluded.signals_json,
      selected_revision=excluded.selected_revision,
      ordinal=excluded.ordinal,
      created_at=excluded.created_at`,
  );
  for (const result of pinnedResults) {
    upsert.run(
      notebookId,
      cell.id,
      result.id,
      result.artifactId,
      result.objectHash,
      canonicalJson(normalizeSearchLocation(result.location)),
      result.representativeTick === undefined
        ? null
        : canonicalJson(result.representativeTick),
      canonicalJson(result.query),
      canonicalJson(result.signals),
      result.selectedRevision,
      result.ordinal,
      result.createdAt,
    );
  }
}

function deleteMissingChildren(
  context: EngineContext,
  table: "cell_references" | "pinned_search_results",
  idColumn: "reference_id" | "result_id",
  notebookId: string,
  cellId: string,
  ids: string[],
): void {
  if (ids.length === 0) {
    context.store.db
      .prepare(`DELETE FROM ${table} WHERE notebook_id=? AND cell_id=?`)
      .run(notebookId, cellId);
    return;
  }
  const placeholders = ids.map(() => "?").join(", ");
  context.store.db
    .prepare(
      `DELETE FROM ${table}
       WHERE notebook_id=? AND cell_id=? AND ${idColumn} NOT IN (${placeholders})`,
    )
    .run(notebookId, cellId, ...ids);
}

function rowToCellReference(row: NotebookReferenceRow): NotebookCellReference {
  return {
    id: row.reference_id,
    kind: row.kind,
    targetId: row.target_id,
    snapshot: parseJson<Record<string, unknown>>(row.snapshot_json, {}),
    ordinal: row.ordinal,
  };
}

function rowToPinnedSearchResult(
  row: PinnedSearchResultRow,
): PinnedSearchResult {
  const representativeTick =
    row.representative_json === null
      ? undefined
      : parseJson<number | undefined>(row.representative_json, undefined);
  return {
    id: row.result_id,
    artifactId: row.artifact_id,
    objectHash: row.object_hash,
    location: normalizeSearchLocation(
      parseJson<SearchLocation>(row.location_json, {
        kind: "still",
        artifactId: row.artifact_id,
        sourcePath: "unknown",
        objectHash: row.object_hash,
      }),
    ),
    ...(representativeTick === undefined ? {} : { representativeTick }),
    query: parseJson<SearchQuery>(row.query_json, {}),
    signals: parseJson<PinnedSearchSignal[]>(row.signals_json, []),
    selectedRevision: row.selected_revision,
    ordinal: row.ordinal,
    createdAt: row.created_at,
  };
}

function rowToCell(
  row: NotebookCellRow,
  references: NotebookReferenceRow[],
  pinnedResults: PinnedSearchResultRow[],
): NotebookCell {
  const inputs = parseJson<Record<string, unknown>>(row.inputs_json, {});
  const legacyProvider = optionalString(inputs.provider);
  const legacyOperation = optionalString(inputs.operation);
  const provider = optionalString(row.provider) ?? legacyProvider;
  const operation = optionalString(row.operation) ?? legacyOperation;
  const model = optionalString(row.model);
  const tool =
    optionalString(row.tool) ??
    (looksLikeGenerationTool(model) ? model : undefined);
  return {
    id: row.cell_id,
    type: notebookCellType(row.type),
    ...(row.label ? { label: row.label } : {}),
    slot: { row: row.grid_row, column: row.grid_column },
    ...(row.output_entity_id ? { outputEntityId: row.output_entity_id } : {}),
    ...(row.prompt ? { prompt: row.prompt } : {}),
    ...(provider ? { provider } : {}),
    ...(model ? { model } : {}),
    ...(operation ? { operation } : {}),
    ...(tool ? { tool } : {}),
    inputs,
    ...(row.output_artifact_id
      ? { outputArtifactId: row.output_artifact_id }
      : {}),
    references: references.map(rowToCellReference),
    pinnedResults: pinnedResults.map(rowToPinnedSearchResult),
  };
}

function notebookCellType(type: string): NotebookCell["type"] {
  const resolved = LEGACY_NOTEBOOK_CELL_TYPE_ALIASES[type] ?? type;
  if (!NOTEBOOK_CELL_TYPE_SET.has(resolved as NotebookCell["type"])) {
    throw new Error(`Invalid cell type: ${type}`);
  }
  return resolved as NotebookCell["type"];
}

function normalizeCellForWrite(cell: NotebookCell): NotebookCell {
  const inputs = { ...(cell.inputs ?? {}) };
  const provider =
    optionalString(cell.provider) ?? optionalString(inputs.provider);
  const operation =
    optionalString(cell.operation) ?? optionalString(inputs.operation);
  const model = optionalString(cell.model);
  const tool =
    optionalString(cell.tool) ??
    (looksLikeGenerationTool(model) ? model : undefined);
  return {
    ...cell,
    ...(provider ? { provider } : { provider: undefined }),
    ...(operation ? { operation } : { operation: undefined }),
    ...(tool ? { tool } : { tool: undefined }),
    inputs,
  };
}

function optionalString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function looksLikeGenerationTool(value: string | undefined): boolean {
  if (!value) return false;
  return value.startsWith("generate_") || value.includes("/");
}

function rowToEdge(row: NotebookEdgeRow): NotebookEdge {
  return {
    id: row.edge_id,
    source: row.source_cell_id,
    target: row.target_cell_id,
    targetInput: row.target_input,
  };
}

function revisionFor(context: EngineContext, hash: string): Revision {
  const commit = context.store.db
    .doltLog()
    .find((item) => item.commit_hash === hash);
  return {
    hash,
    message: commit?.message ?? "",
    date: commit?.date ?? new Date().toISOString(),
    author: commit?.committer ?? "videobook",
  };
}

function requiredText(value: string, label: string): string {
  const normalized = value.trim();
  if (!normalized) throw new Error(`${label} is required`);
  return normalized;
}

function requiredDate(value: string, label: string): number {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed))
    throw new Error(`${label} must be a valid date`);
  return parsed;
}

function validateEntityType(type: string): asserts type is EntityType {
  if (!["prompt", "character", "scene"].includes(type)) {
    throw new Error(`Invalid entity type: ${type}`);
  }
}

function validateRunStatus(
  status: string,
): asserts status is NotebookRun["status"] {
  if (!["completed", "failed", "aborted"].includes(status)) {
    throw new Error(`Invalid notebook run status: ${status}`);
  }
}

function executionFromRow(
  row: NotebookCellExecutionRow,
): NotebookCellExecution {
  return {
    ...(row.fingerprint ? { fingerprint: row.fingerprint } : {}),
    ...(row.status ? { status: row.status } : {}),
    ...(row.output_artifact_id
      ? { outputArtifactId: row.output_artifact_id }
      : {}),
    ...(row.provider_artifact_id
      ? { providerArtifactId: row.provider_artifact_id }
      : {}),
    ...(row.run_id ? { runId: row.run_id } : {}),
    ...(row.completed_at ? { completedAt: row.completed_at } : {}),
    ...(row.started_at ? { startedAt: row.started_at } : {}),
    ...(row.updated_at ? { updatedAt: row.updated_at } : {}),
    ...(row.tool ? { tool: row.tool } : {}),
    ...(row.error ? { error: row.error } : {}),
    ...(row.stale === 1 ? { stale: true } : {}),
    ...(row.fixture_baseline === 1 ? { fixtureBaseline: true } : {}),
  };
}

function generationPlanFromRow(
  row: NotebookGenerationPlanRow,
): NotebookGenerationPlan {
  return {
    planId: row.plan_id,
    cellId: row.cell_id,
    status: row.status,
    plan: parseJson<Record<string, unknown>>(row.plan_json, {}),
    ...(row.output_artifact_id
      ? { outputArtifactId: row.output_artifact_id }
      : {}),
    ...(row.error ? { error: row.error } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function runPlanFromRow(row: NotebookRunPlanRow): NotebookRunPlan {
  return {
    planId: row.plan_id,
    status: row.status,
    plan: parseJson<Record<string, unknown>>(row.plan_json, {}),
    paidCellIds: parseJson<string[]>(row.paid_cell_ids_json, []),
    cellDefinitionFingerprints: parseJson<Record<string, string>>(
      row.cell_fingerprints_json,
      {},
    ),
    knownCostUsd: row.known_cost_usd,
    unknownCostCount: row.unknown_cost_count,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.run_id ? { runId: row.run_id } : {}),
    ...(row.outputs_json
      ? {
          outputs: parseJson<Record<string, string>>(row.outputs_json, {}),
        }
      : {}),
    ...(row.error ? { error: row.error } : {}),
  };
}

function assertUnique(values: string[], label: string): void {
  const unique = new Set(values);
  if (unique.size !== values.length) {
    throw new Error(`Duplicate ${label}`);
  }
}

function nonNegativeFinite(value: number, label: string): number {
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`${label} must be a non-negative finite number`);
  }
  return value;
}

function nonNegativeInteger(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${label} must be a non-negative integer`);
  }
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function callerOrNewId(id: string | undefined, label: string): string {
  const resolved = id ?? newUuidV7();
  assertUuidV7(resolved, label);
  return resolved;
}

const ENTITY_SELECT = `
  SELECT entity_id, type, name, description, prompt, data_json, created_at
  FROM entities
`;

const NOTEBOOK_SELECT = `
  SELECT notebook_id, name, created_at
  FROM notebooks
`;
