import { mkdtemp, readFile, rm, writeFile, mkdir, symlink, access, readdir, readlink, realpath, copyFile } from "node:fs/promises";
import { createHash, randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { setImmediate as nextTurn, setTimeout as delay } from "node:timers/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { create as tarCreate } from "tar";
import { DatabaseSync } from "@dolthub/doltlite";
import { closeCatalogDatabase } from "../src/catalog-close.js";
import { afterEach, describe, expect, it } from "vitest";
import { createEngine, type Engine } from "../src/engine.js";
import { packBookArchive, inspectBookArchive, restoreBookArchive, releaseBookSnapshot, createBookImportWorkspace, releaseBookImportWorkspace } from "../src/book-archive.js";

const engines: Engine[] = [];
const roots: string[] = [];
const snapshots: string[] = [];
const value = <T>(result: { ok: true; value: T } | { ok: false; error: { message: string } }): T => {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
};

afterEach(async () => {
  for (const engine of engines.splice(0)) engine.close();
  const released = snapshots.splice(0);
  const held = (await Promise.all(released.map(async (rootDir) =>
    (await openFilesUnder(rootDir)).map((path) => join(rootDir, path))))).flat();
  await Promise.all(released.map(releaseBookSnapshot));
  const owner = process.env.VIDEOBOOK_ARCHIVE_TEST_ROOT;
  if (owner) {
    for (const root of roots.splice(0)) {
      const child = relative(owner, root);
      expect(child.startsWith("..")).toBe(false);
      expect(isAbsolute(child)).toBe(false);
    }
  } else {
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true, maxRetries: 3 })));
  }
  expect(held).toEqual([]);
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "archive-test-"));
  roots.push(root);
  const engine = createEngine({ rootDir: join(root, "source"), initialBookName: "portable" });
  engines.push(engine);
  await engine.ready;
  const artifact = value(await engine.artifacts.create("script", "Two versions"));
  value(await engine.files.write(artifact.artifactId, "original.txt", "first version"));
  const first = engine.head;
  value(await engine.files.write(artifact.artifactId, "original.txt", "second version"));
  value(await engine.notebooks.create("Main"));
  engine.settings.set("example", { preserved: true });
  return { root, engine, artifact, first };
}

// Paths under `directory` that this process holds open. Only Linux lists them
// cheaply; a handle left in a snapshot is what makes releaseBookSnapshot fail
// with EBUSY on Windows, because a DoltLite connection closes only after GC
// (ve-nt8).
async function openFilesUnder(directory: string): Promise<string[]> {
  if (process.platform !== "linux") return [];
  let real: string;
  try { real = await realpath(directory); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const paths: string[] = [];
  for (const fd of await readdir("/proc/self/fd")) {
    try { paths.push(await readlink(join("/proc/self/fd", fd))); }
    catch { /* The descriptor closed while listing. */ }
  }
  return paths.filter((path) => path.startsWith(real + sep)).map((path) => relative(real, path)).sort();
}

async function snapshot(engine: Engine) {
  const result = await engine.storage.snapshot();
  snapshots.push(result.rootDir);
  return result;
}

describe("portable book archives", () => {
  it("restores a book packed by videobook-engine 5.9.3 with tar 7.5.22", async () => {
    const archive = fileURLToPath(new URL("./fixtures/book-5.9.3-tar-7.5.22.tar.gz", import.meta.url));
    const root = await mkdtemp(join(tmpdir(), "archive-compat-"));
    roots.push(root);
    const target = join(root, "restored");
    const manifest = await restoreBookArchive(archive, target);
    expect(manifest.engineVersion).toBe("5.9.3");
    const restored = createEngine({ rootDir: target });
    engines.push(restored);
    await restored.ready;
    expect(restored.book.get().name).toBe("archive-compatibility");
    expect(restored.head).toBe(manifest.head);
    const [artifact] = restored.artifacts.list();
    expect(value(await restored.files.read(artifact!.artifactId, "note.txt")).toString()).toBe("Written with videobook-engine 5.9.3\n");
  });

  it("restores a book packed by videobook-engine 6.0.0 with tar 8.0.5", async () => {
    const archive = fileURLToPath(new URL("./fixtures/book-6.0.0-tar-8.0.5.tar.gz", import.meta.url));
    const root = await mkdtemp(join(tmpdir(), "archive-compat-"));
    roots.push(root);
    const target = join(root, "restored");
    const manifest = await restoreBookArchive(archive, target);
    expect(manifest.engineVersion).toBe("6.0.0");
    const restored = createEngine({ rootDir: target });
    engines.push(restored);
    await restored.ready;
    expect(restored.book.get().name).toBe("archive-compatibility");
    expect(restored.head).toBe(manifest.head);
    const [artifact] = restored.artifacts.list();
    expect(value(await restored.files.read(artifact!.artifactId, "note.txt")).toString()).toBe("Written with videobook-engine 6.0.0\n");
  });

  it("keeps reads available and serializes edits behind a live snapshot", async () => {
    const { engine } = await fixture();
    const original = engine.book.get();
    let done = false;
    const saving = snapshot(engine).finally(() => { done = true; });
    const renamed = engine.book.rename("after-snapshot");
    const readErrors: unknown[] = [];
    while (!done) {
      try { engine.book.get(); engine.artifacts.list(); }
      catch (error) { readErrors.push(error); }
      await nextTurn();
    }
    const saved = await saving;
    expect(readErrors).toEqual([]);
    expect(saved.manifest.book).toEqual(original);
    expect(value(await renamed).name).toBe("after-snapshot");
  });
  it("round trips an empty book without requiring a media directory", async () => {
    const root = await mkdtemp(join(tmpdir(), "archive-empty-"));
    roots.push(root);
    const source = createEngine({ rootDir: join(root, "source"), initialBookName: "empty" });
    engines.push(source);
    await source.ready;
    value(await source.notebooks.create("Main"));
    const saved = await snapshot(source);
    expect(saved.manifest.objects).toEqual([]);
    const archive = await packBookArchive(saved.rootDir, join(root, "empty.tar.gz"));
    await restoreBookArchive(archive.path, join(root, "restored"));
    const restored = createEngine({ rootDir: join(root, "restored") });
    engines.push(restored);
    await restored.ready;
    expect(restored.book.get()).toEqual(source.book.get());
    expect(restored.notebooks.list()).toEqual(source.notebooks.list());
  });
  it("preserves identity, complete history, old media and settings while the source remains open", async () => {
    const { root, engine, artifact, first } = await fixture();
    const head = engine.head;
    const history = engine.history.revisions(100);
    const saved = await snapshot(engine);
    expect(engine.head).toBe(head);
    value(await engine.files.write(artifact.artifactId, "original.txt", "after snapshot"));
    const archive = await packBookArchive(saved.rootDir, join(root, "portable.tar.gz"));
    expect(archive.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(await inspectBookArchive(archive.path)).toEqual(saved.manifest);
    const target = join(root, "target");
    await restoreBookArchive(archive.path, target);
    const restored = createEngine({ rootDir: target });
    engines.push(restored);
    await restored.ready;
    expect(restored.book.get()).toEqual(engine.book.get());
    expect(restored.head).toBe(head);
    expect(restored.history.revisions(100)).toEqual(history);
    expect(restored.notebooks.list()).toEqual(engine.notebooks.list());
    expect(value(await restored.files.read(artifact.artifactId, "original.txt")).toString()).toBe("second version");
    expect(value(await restored.files.readAtRevision(artifact.artifactId, "original.txt", first)).toString()).toBe("first version");
    expect(restored.settings.get("example")).toEqual({ preserved: true });
    expect(value(await engine.files.read(artifact.artifactId, "original.txt")).toString()).toBe("after snapshot");
  });

  it("refuses busy books and releases the snapshot fence after failure", async () => {
    const { engine } = await fixture();
    const job = engine.jobs.queue.enqueue({ type: "unfinished", payload: {} }).job;
    await expect(engine.storage.snapshot()).rejects.toThrow("active jobs");
    await engine.jobs.queue.abort(job.id, "fixture finished");
    expect((await snapshot(engine)).manifest.book).toEqual(engine.book.get());
  });

  it("removes source catalog remotes without changing the source or history", async () => {
    const { root, engine } = await fixture();
    engine.close();
    const db = new DatabaseSync(join(root, "source", "data", "videobook.db"));
    db.prepare("SELECT dolt_remote('add', 'source', ?)").get(join(root, "private-backup"));
    closeCatalogDatabase(db, { wrote: true });
    const reopened = createEngine({ rootDir: join(root, "source") });
    engines.push(reopened);
    await reopened.ready;
    const saved = await snapshot(reopened);
    // Read a copy so no connection stays open in the snapshot when it is released.
    const probe = join(root, "snapshot-catalog.db");
    await copyFile(join(saved.rootDir, "catalog.db"), probe);
    expect(createHash("sha256").update(await readFile(probe)).digest("hex")).toBe(saved.manifest.catalog.sha256);
    const catalog = new DatabaseSync(probe, { readOnly: true });
    try {
      expect(catalog.prepare("SELECT * FROM dolt_remotes()").all()).toEqual([]);
      expect(catalog.doltLog({ limit: 1 })[0]?.commit_hash).toBe(reopened.head);
    } finally { closeCatalogDatabase(catalog); }
  });

  it("does not overwrite an existing archive or import root", async () => {
    const { root, engine } = await fixture();
    const saved = await snapshot(engine);
    const path = join(root, "archive.tar.gz");
    await packBookArchive(saved.rootDir, path);
    const original = await readFile(path);
    await expect(packBookArchive(saved.rootDir, path)).rejects.toThrow();
    expect(await readFile(path)).toEqual(original);
    const target = join(root, "existing");
    await mkdir(target);
    await writeFile(join(target, "keep"), "keep");
    await expect(restoreBookArchive(path, target)).rejects.toThrow();
    expect(await readFile(join(target, "keep"), "utf8")).toBe("keep");
  });

  it("rejects corrupted media and removes incomplete restoration", async () => {
    const { root, engine } = await fixture();
    const saved = await snapshot(engine);
    const object = saved.manifest.objects[0]!;
    await writeFile(join(saved.rootDir, "objects", object.sha256), "broken");
    await expect(packBookArchive(saved.rootDir, join(root, "checked.tar.gz"))).rejects.toThrow("checksum");
    const path = join(root, "unchecked.tar.gz");
    await tarCreate({ cwd: saved.rootDir, file: path, gzip: true }, ["manifest.json", "catalog.db", ...saved.manifest.objects.map((item) => `objects/${item.sha256}`)]);
    const target = join(root, "restored");
    await expect(restoreBookArchive(path, target)).rejects.toThrow();
    await expect(access(target)).rejects.toThrow();
  });

  it("rejects links, unexpected entries, duplicate entries and missing objects", async () => {
    const { root, engine } = await fixture();
    const saved = await snapshot(engine);
    await symlink("/etc/passwd", join(saved.rootDir, "outside"));
    for (const files of [["manifest.json", "outside"], ["manifest.json", "manifest.json"], ["manifest.json", "catalog.db"]]) {
      const path = join(root, `bad-${randomName()}.tar.gz`);
      await tarCreate({ cwd: saved.rootDir, file: path, gzip: true }, files);
      await expect(inspectBookArchive(path)).rejects.toThrow();
    }
  });

  it("rejects unsupported format versions", async () => {
    const { root, engine } = await fixture();
    const saved = await snapshot(engine);
    await writeFile(join(saved.rootDir, "manifest.json"), JSON.stringify({ ...saved.manifest, version: 2 }));
    const path = join(root, "future.tar.gz");
    await tarCreate({ cwd: saved.rootDir, file: path, gzip: true }, ["manifest.json"]);
    await expect(inspectBookArchive(path)).rejects.toThrow("Unsupported");
  });

  it("owns import staging cleanup without permitting arbitrary removal", async () => {
    const { root } = await fixture();
    const staging = await createBookImportWorkspace(join(root, "library"));
    await releaseBookImportWorkspace(staging, join(root, "library"));
    await expect(releaseBookImportWorkspace(root, root)).rejects.toThrow();
    await expect(releaseBookSnapshot(root)).rejects.toThrow();
  });

  it("cleans cancelled packing and restoration without publishing partial outputs", async () => {
    const { root, engine } = await fixture();
    const saved = await snapshot(engine);
    const archive = join(root, "portable.tar.gz");
    await packBookArchive(saved.rootDir, archive);
    const controller = new AbortController();
    controller.abort();
    await expect(packBookArchive(saved.rootDir, join(root, "cancelled.tar.gz"), { signal: controller.signal })).rejects.toThrow();
    await expect(restoreBookArchive(archive, join(root, "cancelled"), { signal: controller.signal })).rejects.toThrow();
    await expect(access(join(root, "cancelled.tar.gz"))).rejects.toThrow();
    await expect(access(join(root, "cancelled"))).rejects.toThrow();
  });

  it("cancels mid-restore cleanly without leaving the target directory", async () => {
    const { root, engine, artifact } = await fixture();
    // Write 4 x 4 MiB moderately compressible objects (~512 KiB gzipped) so both
    // the compressed stream and decompressed output span many blocks.
    for (let i = 0; i < 4; i++) {
      const chunks = Array.from({ length: 64 }, (_, j) =>
        Buffer.concat([randomBytes(2048), Buffer.alloc(62 * 1024, (i * 64 + j) & 0xff)]));
      value(await engine.files.write(artifact.artifactId, `chunk-${i}.bin`, Buffer.concat(chunks)));
    }
    const saved = await snapshot(engine);
    const archive = join(root, "large.tar.gz");
    const packed = await packBookArchive(saved.rootDir, archive);
    expect(packed.size).toBeGreaterThan(256 * 1024);

    for (let attempt = 0; attempt < 5; attempt++) {
      const controller = new AbortController();
      const target = join(root, `aborted-${attempt}`);
      let settled = false;
      let abortedWhileReading = false;
      const restoring = restoreBookArchive(archive, target, { signal: controller.signal }).finally(() => { settled = true; });
      const watcher = (async () => {
        while (!settled) {
          try {
            await access(join(target, "manifest.json"));
            abortedWhileReading = true;
            controller.abort(new Error("cancelled mid-restore"));
            return;
          } catch {
            await nextTurn();
          }
        }
      })();
      await expect(restoring).rejects.toThrow();
      await watcher;
      expect(abortedWhileReading).toBe(true);
      await expect(access(target)).rejects.toThrow();
    }
    // Allow any late asynchronous zlib callbacks to settle before finishing.
    await delay(25);
  });

  it("rejects a gzip archive truncated in the middle without leaving the target directory", async () => {
    const { root, engine, artifact } = await fixture();
    for (let i = 0; i < 2; i++) {
      const chunks = Array.from({ length: 32 }, (_, j) =>
        Buffer.concat([randomBytes(2048), Buffer.alloc(62 * 1024, (i * 32 + j) & 0xff)]));
      value(await engine.files.write(artifact.artifactId, `part-${i}.bin`, Buffer.concat(chunks)));
    }
    const saved = await snapshot(engine);
    const archive = join(root, "full.tar.gz");
    const packed = await packBookArchive(saved.rootDir, archive);
    expect(packed.size).toBeGreaterThan(128 * 1024);

    const bytes = await readFile(archive);
    const truncated = join(root, "truncated.tar.gz");
    await writeFile(truncated, bytes.subarray(0, Math.floor(bytes.length / 2)));
    const target = join(root, "truncated-target");
    await expect(restoreBookArchive(truncated, target)).rejects.toThrow();
    await expect(access(target)).rejects.toThrow();
    await delay(25);
  });
});

function randomName() { return String(Math.random()).slice(2); }
