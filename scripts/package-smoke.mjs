import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { build } from "esbuild";

const run = promisify(execFile);
const repository = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(await readFile(join(repository, "package.json"), "utf8"));
const lock = JSON.parse(await readFile(join(repository, "package-lock.json"), "utf8"));
assert.equal(lock.version, manifest.version, "Lockfile and package versions must agree");
assert.equal(lock.packages[""].version, manifest.version, "Lockfile root version must agree");
const nativeDependency = manifest.dependencies["@dolthub/doltlite"];
const root = await mkdtemp(join(tmpdir(), "videobook-package-smoke-"));
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const installEnv = { ...process.env, npm_config_userconfig: join(root, "npmrc") };
delete installEnv.npm_config_allow_scripts;
delete installEnv.NPM_CONFIG_ALLOW_SCRIPTS;

try {
  let target = process.argv[2];
  if (!target) {
    const packed = await run(npm, ["pack", "--json", "--pack-destination", root], {
      cwd: repository, maxBuffer: 16 * 1024 * 1024,
    });
    // npm 10/11 return an array; npm 12 keys results by package name.
    const packResult = JSON.parse(packed.stdout);
    const [{ filename, size }] = Array.isArray(packResult) ? packResult : Object.values(packResult);
    process.stdout.write(`Engine archive: ${(size / 1024 / 1024).toFixed(1)} MiB\n`);
    target = join(root, filename);
  }
  await writeFile(join(root, "package.json"), JSON.stringify({
    name: "videobook-package-smoke", private: true, type: "module",
    allowScripts: {
      "@dolthub/doltlite": true,
      "sharp": true,
      "videobook-engine": false,
    },
  }));
  process.stdout.write(`Installing ${target} in a clean project\n`);
  await writeFile(installEnv.npm_config_userconfig, "");
  await run(npm, ["install", "--no-audit", "--no-fund", target], {
    cwd: root, env: installEnv, maxBuffer: 16 * 1024 * 1024,
  });
  // Resolve the public subpath from the clean installation with browser
  // rules. This fails if the export is absent or pulls in native/Node APIs.
  const browser = await build({
    stdin: {
      contents: 'export { normalizeTagLabel, tagCanonicalKey } from "videobook-engine/tag-values"; export { normalizeBookSlug } from "videobook-engine/book-slug";',
      resolveDir: root,
    },
    bundle: true, platform: "browser", format: "esm", write: false,
  });
  const values = await import(`data:text/javascript;base64,${Buffer.from(browser.outputFiles[0].contents).toString("base64")}`);
  assert.equal(values.normalizeTagLabel("  Ｂeach   Sunset  "), "Beach Sunset");
  assert.equal(values.tagCanonicalKey("CAFÉ"), "café");
  assert.equal(values.normalizeBookSlug(" My Café Project! "), "my-cafe-project");
  process.stdout.write("Packaged browser tag normalization export passed\n");
  const readme = await readFile(join(root, "node_modules/videobook-engine/README.md"), "utf8");
  const example = readme.match(/## Quick start\s+```ts\n([\s\S]*?)\n```/)?.[1];
  assert.ok(example, "Installed README must contain an executable quick start");
  await writeFile(join(root, "smoke.mjs"), `
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
${example}
assert.equal(book.name, "my-story");
assert.equal(script.value.label, "opening draft");
assert.ok(history.length >= 2, "Artifact creation and file write appear in history");
assert.ok(existsSync(".videobook/data/videobook.db"));
const reopened = createEngine({ rootDir: ".videobook" });
try {
  const { packBookArchive, inspectBookArchive, restoreBookArchive, releaseBookSnapshot } = await import("videobook-engine");
  await reopened.ready;
  const snapshot = await reopened.storage.snapshot();
  try {
    const archive = await packBookArchive(snapshot.rootDir, "portable.tar.gz");
    assert.equal((await inspectBookArchive(archive.path)).book.bookId, book.bookId);
    await restoreBookArchive(archive.path, ".portable-restored");
    const portable = createEngine({ rootDir: ".portable-restored" });
    try {
      await portable.ready;
      assert.equal(portable.book.get().bookId, book.bookId);
      assert.equal(portable.head, snapshot.manifest.head);
      assert.equal((await portable.files.read(script.value.artifactId, "original.md")).ok, true);
    } finally { portable.close(); }
  } finally { await releaseBookSnapshot(snapshot.rootDir); }
  assert.equal(reopened.book.get().bookId, book.bookId);
  assert.equal(reopened.artifacts.get(script.value.artifactId).value.label, "opening draft");
} finally { reopened.close(); }
const tagged = createEngine({ rootDir: ".asset-tags", initialBookName: "tags" });
try {
  await tagged.ready;
  const clip = await tagged.artifacts.create({ kind: "video", label: "clip" });
  assert.equal(clip.ok, true);
  assert.equal((await tagged.files.write(clip.value.artifactId, "original.mp4", "clip bytes")).ok, true);
  const clipManifest = await tagged.files.manifest(clip.value.artifactId);
  const sourceHash = clipManifest.value.files[0].objectHash;
  assert.equal((await tagged.tags.add(clip.value.artifactId, { facet: "editing", label: "Hero" })).ok, true);
  assert.equal((await tagged.tags.automatic.replace({
    artifactId: clip.value.artifactId, sourceHash,
    generator: "package-smoke", extractorVersion: "smoke/policy-1",
    tags: [{ facet: "places", label: "Beach" }, { facet: "people", label: "Ada" }],
  })).ok, true);
  assert.deepEqual(tagged.tags.read(clip.value.artifactId).value.effective.map((tag) => tag.key),
    ["hero", "ada", "beach"]);
  assert.equal((await tagged.tags.remove(clip.value.artifactId, { facet: "people", label: "Ada" })).ok, true);
  assert.deepEqual(tagged.tags.query({ all: [{ facet: "places", label: "beach" }] }).value.artifacts
    .map((entry) => entry.artifact.label), ["clip"]);
  assert.equal(tagged.tags.query({ all: [{ facet: "people", label: "ada" }] }).value.total, 0);
  assert.equal(tagged.tags.suggest({ prefix: "be" }).value[0].key, "beach");
  assert.equal(tagged.search.index({
    artifactId: clip.value.artifactId, objectHash: sourceHash,
    location: { kind: "still", artifactId: clip.value.artifactId, sourcePath: "original.mp4", objectHash: sourceHash },
    entries: [{ kind: "description", text: "A red kite over the beach" }],
  }).ok, true);
  assert.deepEqual(tagged.search.query({ text: "KITE beach" }).value.hits.map((hit) => hit.artifactId),
    [clip.value.artifactId]);
  assert.equal(tagged.search.query({ text: "kite mountain" }).value.hits.length, 0);
} finally { tagged.close(); }
const reopenedTags = createEngine({ rootDir: ".asset-tags" });
try {
  await reopenedTags.ready;
  const [clip] = reopenedTags.artifacts.list();
  const state = reopenedTags.tags.read(clip.artifactId).value;
  assert.deepEqual(state.effective.map((tag) => tag.label), ["Hero", "Beach"]);
  assert.equal(state.snapshot.generation, 1);
  assert.equal(state.snapshot.stale, false);
  assert.deepEqual(state.dismissed.map((tag) => tag.key), ["ada"]);
  assert.equal(reopenedTags.search.query({ text: "clip" }).value.hits[0].artifactId, clip.artifactId);
} finally { reopenedTags.close(); }
console.log("Packaged asset tag add, read, filter, suggest, text search, and reopen passed");
const { writeFile: writeRemoteFixture, unlink: unlinkRemoteFixture } = await import("node:fs/promises");
let remoteBytes = Buffer.from("corrupt");
let remoteDownloads = 0;
const remoteStore = {
  async head() { return { exists: true }; }, async uploadFile() {}, async delete() {},
  async downloadFile(_key, destination) { remoteDownloads += 1; await writeRemoteFixture(destination, remoteBytes); },
};
const remoteBook = createEngine({ rootDir: ".remote-integrity", initialBookName: "remote", remoteObjects: remoteStore });
try {
  await remoteBook.ready;
  const artifact = await remoteBook.artifacts.create("video", "remote fixture");
  assert.equal(artifact.ok, true);
  assert.equal((await remoteBook.files.write(artifact.value.artifactId, "original.mp4", "correct")).ok, true);
  const manifest = await remoteBook.files.manifest(artifact.value.artifactId);
  const objectHash = manifest.value.files[0].objectHash;
  await remoteBook.workspaces.evict(artifact.value.artifactId);
  await unlinkRemoteFixture(".remote-integrity/data/objects/sha256/" + objectHash.slice(0, 2) + "/" + objectHash);
  const localMissing = await remoteBook.withLocalMedia(async () => {
    await Promise.resolve();
    return remoteBook.files.read(artifact.value.artifactId, "original.mp4");
  });
  assert.equal(localMissing.ok, false);
  assert.equal(localMissing.error.code, "MEDIA_MISSING");
  assert.equal(remoteDownloads, 0);
  const rejected = await remoteBook.files.read(artifact.value.artifactId, "original.mp4");
  assert.equal(rejected.ok, false);
  assert.equal(rejected.error.code, "OBJECT_UNAVAILABLE");
  assert.equal(rejected.error.details.reason, "checksum_mismatch");
  remoteBytes = Buffer.from("correct");
  const retried = await remoteBook.files.read(artifact.value.artifactId, "original.mp4");
  assert.equal(retried.ok, true);
  assert.equal(retried.value.toString(), "correct");
} finally { remoteBook.close(); }
console.log("Packaged remote object checksum rejection and retry passed");
console.log("Packaged README quick start and catalog reopen passed");
`);
  const result = await run(process.execPath, [join(root, "smoke.mjs")], {
    cwd: root, maxBuffer: 16 * 1024 * 1024,
  });
  process.stdout.write(result.stdout);
  assert.doesNotMatch(result.stderr,
    /Class .+ is implemented in both|GNotificationCenterDelegate|duplicate.*libvips/i,
    "Media smoke must not load competing native image libraries");
  process.stderr.write(result.stderr);
  const nativeProbe = await run(process.execPath, [
    join(repository, "scripts/native-full-catalog-merge-probe.mjs"),
    join(root, "node_modules/@dolthub/doltlite"),
  ], {
    cwd: root,
    env: {
      ...process.env,
      VIDEOBOOK_NATIVE_PROBE_ENGINE: join(root, "node_modules/videobook-engine/dist/index.js"),
    },
    maxBuffer: 16 * 1024 * 1024,
  });
  const nativeReport = JSON.parse(nativeProbe.stdout);
  assert.equal(nativeReport.passed, true);
  const nativeManifest = JSON.parse(await readFile(
    join(root, "node_modules/@dolthub/doltlite/package.json"), "utf8",
  ));
  assert.equal(nativeManifest.version, nativeDependency,
    "Clean installation must use the pinned DoltLite package");
  process.stdout.write(`Installed DoltLite ${nativeManifest.version}: full catalog merges, runtime rows, indexes, and job IDs passed\n`);
  const resolutions = await run(npm, ["ls", "sharp", "--all", "--parseable"], {
    cwd: root, env: installEnv,
  });
  assert.equal(resolutions.stdout.trim().split(/\r?\n/).filter(Boolean).length, 1,
    "Clean installation must contain one Sharp resolution");
  process.stdout.write("Single Sharp resolution passed\n");
  const audit = await run(npm, ["audit", "--omit=dev", "--json"], {
    cwd: root, env: installEnv, maxBuffer: 16 * 1024 * 1024,
  });
  assert.equal(JSON.parse(audit.stdout).metadata.vulnerabilities.total, 0,
    "Installed runtime dependencies must pass npm audit");
  process.stdout.write("Installed runtime dependency audit: zero vulnerabilities\n");
} finally {
  await rm(root, { recursive: true, force: true, maxRetries: 3 });
}
