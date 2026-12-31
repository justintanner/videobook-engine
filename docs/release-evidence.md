# MVP release evidence

Audit date: September 6, 2026 (Asia/Bangkok). Functional baseline: engine
`c4f1d89` (5.3.2, DoltLite 0.50.6), consumer `92f1f2c6`.
Performance artifacts retain their original revision and hardware
qualifications.
This is an assessment of the requirements in
`docs/mvp-prd.md`, not a release approval. E4, E5 and the MVP remain incomplete.
Beads contains the work assignments and current status; this report records
the evidence and its limits at these revisions.

## December 31 tar 8.2.3 (6.0.1)

Engine 6.0.1 moves its exact `tar` pin from 8.0.5 to 8.2.3. No file under `src`
changed since 6.0.0. On December 31 a runtime audit of a clean install of the
published 6.0.0 package reports eight `tar` advisories: two high, two moderate and
four low. All are fixed in 8.2.1 or later. Consumers get `tar` only through this
pin.

One of the two high advisories, GHSA-qxp6-2fh7-hvwj, is real for a consumer of
portable book archives. `restoreBookArchive` reads the archive through an abortable
file stream. With `tar` 8.0.5, a cancel in the middle of a restore can make zlib
deliver one more block after the stream has closed, and the exception from that
event handler (`ERR_INVALID_STATE`) ends the process. A `try`/`catch` around the
restore does not see it. On December 31 the same script cancelled restores of one
archive in the middle, up to 20 times, with every call guarded:

- The published 6.0.0 package (with `tar` 8.0.5) ended the process with that
  exception on the fifth cancel.
- This build (with `tar` 8.2.3) rejected all 20 restores, removed every target
  directory and exited normally.

The other high advisory, GHSA-q6pp-gp3x-fc7h, has no effect here: inspection copies
only the manifest bytes and never reads the buffer behind them. The symlink
advisory, GHSA-4fq2-59rh-c7cw, cannot be reached, because inspect and restore refuse
every entry that is not a plain file.

Two tests are new in `tests/book-archive.test.ts`. One cancels a restore while the
archive is being read; it fails on `tar` 8.0.5 with the uncaught exception and passes
on 8.2.3. The other restores a gzip archive cut off in the middle; inspection
rejects it before a target directory exists, on both versions.

Archive format 1 is unchanged, and archives cross the upgrade in both directions:

- `tests/fixtures/book-6.0.0-tar-8.0.5.tar.gz` was written by engine 6.0.0 with `tar`
  8.0.5. A test restores it under the new code, reopens it and reads its file. The
  5.9.3 fixture, written with `tar` 7.5.22, still restores.
- On December 31, the published 6.0.0 package (with `tar` 8.0.5) and this build
  (with `tar` 8.2.3) each wrote a book whose file had two revisions, and each read
  the other's archive. Inspect and restore returned the same manifest, and the
  reopened book kept its ID, name and creation time, its head, its three revisions
  and the file's latest bytes.

`package-lock.json` also moves `semver` from 7.8.5 to 7.8.6. It comes in through
`sharp`, whose range already gives a new install 7.8.6, so this changes only the
engine's own checkout. No other version moved. A clean install has 11 packages, as
6.0.0 does, and its runtime audit goes from two vulnerable packages (`tar` and,
through it, `videobook-engine`) to none.

The public API, the stored format and schema 28 are unchanged, no migration runs,
and DoltLite stays at 0.51.1.

Implementation commit `5180362` passes
[Node 22/24 CI](https://github.com/justintanner/videobook-engine/actions/runs/52705736364),
including the Windows archive job. Locally on Node 24, typecheck, lint and build
pass. The functional suite without the migration file passes 459 tests in 51 files,
which include all 15 archive tests, and the edit transaction file passes all 10 of
its tests. The migration file passes 18 of its 19 tests.

The remaining one, the large v4 catalog migration, did not finish within its
60-second limit on the shared worker, at a load of 7 to 12 on 10 cores: it took 69
seconds beside one other test process and passed the limit by 0.1 seconds when run
alone. It passes in that CI run with its limit unchanged. In a paired run with the
limit raised to 240 seconds in a temporary copy, it passed in 91 seconds on this
build and in 91 seconds on unchanged 6.0.0.

### Publication

[`videobook-engine@6.0.1`](https://www.npmjs.com/package/videobook-engine/v/6.0.1)
is published as npm `latest` from source
`d2446c1673164e58da34c3d2c049561aab8af9d5`, tagged `v6.0.1`.
[Node 22/24 CI](https://github.com/justintanner/videobook-engine/actions/runs/52892308613)
passes for that exact source on its first attempt, including the large v4 catalog
migration and the Windows archive job. While it ran, that migration test also passed
on the shared worker, alone and within its 60-second limit, in 52 seconds.

The registry archive is byte-identical to the tested package: 1,862,347 bytes,
SHA256 `af226627435fb7ad9a63fffdf95eaa953aabc0639b75bb9f2d09e0938a120f9e`, npm
integrity
`sha512-5/N3/Oj+ygeJOdwJPj8Pgg4rPNL5/j3za5E1EXnb32CJwEe6EYLrRlwL025XxMrfxoY/PjdZf0WKLrHy64aKQg==`.
Against the registry 6.0.0 archive it differs only in this document and in
`package.json`, which changes the version and the `tar` pin.

A clean public registry install with no token in the environment and an empty npm
cache passes the browser exports, tags, text search and reopen, remote checksums,
README usage, the full-catalog, runtime, index and job-ID probes, a single Sharp
resolution and a zero-vulnerability runtime audit. A separate install of
`videobook-engine@6.0.1` from the registry, also with an empty cache, has 11
packages, resolves `tar` 8.2.3 and has a runtime audit with zero findings. With that
install, the archive exchange with 6.0.0 passes again in both directions, and 20
restores cancelled in the middle are all rejected without ending the process.

The dist-tag `release-check`, described under 5.9.4, still points at 5.9.3.

## December 25 plain text search (6.0.0)

Engine 6.0.0 replaces model search with plain text search. `engine.similarity`
and `engine.temporalSearch` are removed, with the CLIP, CLAP and text models,
the model workers, provider download consent and the USearch vector index. The
new `engine.search` indexes text the application supplies (transcripts,
on-screen text, descriptions and metadata) and matches a query against that
text and the artifact labels, newest artifact first. [Search](search.md)
describes it. This is a major version because exports were removed; the rest of
the public API is unchanged.

The runtime dependencies `usearch` 2.26.0 and `onnxruntime-node` 1.29.0 are
gone, and the build no longer bundles `@huggingface/transformers` 4.2.0.
`package-lock.json` goes from 240 packages to 201, and from 56 to 36 outside
development. Search downloads nothing, reads no model files and makes no
network request.

Schema 28, the archive format and DoltLite 0.51.1 are unchanged, and no
versioned data migrates. `src/book-archive.ts` is the same file as in 5.9.4.
Search state is local-only:

- Opening a catalog drops the eleven runtime tables of the old vector and
  temporal indexes and deletes the saved graphs under `data/runtime-search/`.
  They were never versioned, so no revision is created.
- The text index lives in `runtime_search_artifacts` and `runtime_search_text`.
  A book from an earlier release has no text index until the application indexes
  its artifacts again; `engine.search.coverage()` reports `not-indexed` until
  then.

On December 25 the release source passes typecheck, lint and build on macOS, and
on both Node 22.17.1 and Node 24.22.3 the functional suite passes 475 tests in
52 files and the edit transaction file passes all 10 of its tests, run the way
CI runs them. The archive file passes all 12 of its tests. Eleven of the
functional tests are the new `tests/search.test.ts`. The suite no longer has
optional model cases, so nothing is skipped.

The packed archive installs in a clean project and passes the browser exports,
packaged text search, the full-catalog, runtime, index and job-ID probes, a
single Sharp resolution and a runtime audit with zero findings.

### Publication

[`videobook-engine@6.0.0`](https://www.npmjs.com/package/videobook-engine/v/6.0.0)
is published as npm `latest` from source
`8a4cd843dcd7cea549f191cba3819bc3dbda8b73`, tagged `v6.0.0`.

The registry archive is byte-identical to the tested package: 1,860,945 bytes,
SHA256 `3d59a79182898152aa1ba7e5f372210f3980f611a7e2e81195a5d8ffc32b95d5`, npm
integrity
`sha512-LETnxUucvsGJgI8hAB8CN89sRznO370U8l4dkzfrSGOUCybDYF7znRD+9Bpmf2m0zsivmJ6bMbGP5IcggyKHhw==`.

A clean public registry install with no token in the environment and an empty
npm cache passes the browser exports, tags, text search and reopen, remote
checksums, README usage, the full-catalog, runtime, index and job-ID probes, a
single Sharp resolution and a zero-vulnerability runtime audit.

Videobook pinned to this release passes its suite the way its CI runs it, 8,889
tests in 688 files, with lint, test types, the dead-code check and both builds,
on macOS.

The release was published from a local checkout before its source was pushed,
so no CI run preceded publication, and the checks above ran locally on macOS.
After the push,
[Node 22/24 CI](https://github.com/justintanner/videobook-engine/actions/runs/51705321889)
passes for `d1bf586`, which adds only this record to the release source,
including the Windows archive job.

## December 2 tar 8 upgrade (5.9.4)

Engine 5.9.4 moves its exact `tar` pin from 7.5.22 to 8.0.5. On December 2 a
runtime audit of a clean install of the published 5.9.3 package reports 18 `tar`
advisories, 17 high and one moderate. All are fixed in 8.0.2 or later, and one of
them, GHSA-25mm-r35j-6hgm, affects exactly 7.5.22 and later 7.x. Consumers get
`tar` only through this pin.

`tar` is used only by portable book archives in `src/book-archive.ts`, which
creates, lists and extracts asynchronously. No engine source or script uses
`UnpackSync` or any synchronous extraction. The archive code changed only as far
as tar 8 needed, and pack, inspect and restore behave as before:

- Packing uses strict mode, so a source file that disappears still fails the
  export.
- Inspection awaits each entry and reads only the bounded manifest bytes; `tar`
  skips the bodies it does not read.
- Restore awaits `extract({ input })` on an abortable file stream, keeps owner and
  mode preservation disabled, checks the same inventory and still removes a partial
  restore.

Archive format 1 is unchanged. It is a single tar archive, so tar 8's rule that
reading stops at the first null header does not affect it.

Archives cross the upgrade in both directions:

- `tests/fixtures/book-5.9.3-tar-7.5.22.tar.gz` was written by the published 5.9.3
  package with `tar` 7.5.22. A test restores it under the new code, reopens it and
  reads its file.
- On December 2, the published 5.9.3 package (with `tar` 7.5.22) and this build
  (with `tar` 8.0.5) each wrote a book whose file had two revisions, and each read
  the other's archive. Inspect and restore returned the same manifest, and the
  reopened book kept its ID, name and creation time, its head, its three revisions
  and the file's latest bytes.

`package-lock.json` loses the five packages only `tar` 7 needed: @isaacs/fs-minipass,
chownr, minipass, minizlib and yallist. No other version moved. A clean install
has 31 packages instead of 36, and its runtime audit goes from two vulnerable
packages (`tar` and, through it, `videobook-engine`) to none.

The release also carries the README rewritten as a pre-alpha front page, whose
details moved into eight new docs, and the archive test change that keeps the
suite from holding snapshot files open, written for the Windows `EBUSY` described
under 5.9.3. The public API, the stored format and schema 28 are unchanged, no
migration runs, and DoltLite stays at 0.51.1.

Implementation commit `31c02d4` passes
[Node 22/24 CI](https://github.com/justintanner/videobook-engine/actions/runs/46816831111),
including the Windows archive job. Locally on Node 24, typecheck, lint and build
pass, the functional suite passes 544 tests with 12 optional skips, and the archive
file passes all 12 of its tests.

Two local checks did not pass on the shared worker, at a load of 9 to 15 on 12
cores. Both pass in that CI run with their limits unchanged, and unchanged 5.9.3
behaves the same on this worker:

- The large v4 catalog migration test hit its 60-second limit in the full parallel
  run. Its file, run alone, passed 19 of 19.
- The 1,000-clip edit budget failed, with a commit taking 1,229 ms against its limit
  of 1,000 ms. The edit code and its test are the same in both builds. In five
  paired rounds minutes apart, 5.9.3 failed it with commits of 1,012, 1,092 and
  1,015 ms and passed twice; this build failed it with commits of 1,284, 1,210,
  1,246 and 1,335 ms and passed once, in the round with the lowest load.

### Publication

[`videobook-engine@5.9.4`](https://www.npmjs.com/package/videobook-engine/v/5.9.4)
is published as npm `latest` from source
`7739432a4f968934bf39d281561b9fb2d9060d3b`, tagged `v5.9.4`.
[Node 22/24 CI](https://github.com/justintanner/videobook-engine/actions/runs/46876660502)
passes for that exact source on its first attempt, including the two checks above
and the Windows archive job.

The registry archive is byte-identical to the tested package: 2,606,791 bytes,
SHA256 `223d0749f2ae053a6b98990eb27feda56953ac24966ab91a46d7c6c83be17773`, npm
integrity
`sha512-bTK9frorY9pBk+PEPK0sIq5gH42MgH7K4d4+6SN6E4hJUUwmjzurxCmvbegIhDU0AZA0tbph1R7FZfhyCnI1WQ==`.
Against the registry 5.9.3 archive it differs only in `dist/book-archive.js`, the
source maps for that file and for `dist/book-archive.d.ts`, `README.md`, two
existing docs, the eight new docs and `package.json`, which changes the version
and the `tar` pin.

A clean public registry install with no token in the environment and an empty npm
cache passes ZIP security, browser exports, tags and reopen, remote checksums,
README usage, the full-catalog, runtime, index and job-ID probes, media decode and
a zero-vulnerability runtime audit. This check does not run the optional cached
CLIP/CLAP inference tests. A separate install of `videobook-engine@5.9.4` from
the registry, also with an empty cache, has 31 packages, resolves `tar` 8.0.5 and
has a runtime audit with zero findings.

Before publishing, a write check with the publishing credential added the dist-tag
`release-check` to 5.9.3; the registry refused its removal with `E403`. That tag
still points at 5.9.3 and is left for the package owner to remove.

## November 19 artifact-work leases and node-gyp removal (5.9.3)

Engine 5.9.3 keeps an artifact-work lease through media file writes. Before,
writing, copying or ingesting a file marked the artifact view `ready` and cleared
its work owner, deadline and pid, even while a job held an artifact-work lease.
The owner's renew and complete then returned false, and a competing begin could
succeed between a job's variant writes. A file write now leaves a live lease
(status `working`, owner set, deadline not passed) and its fence untouched. The
owner releases it through `artifactWork.complete` or `fail`, and the reaper
collects an expired lease. A write to an artifact without a live lease still makes
it ready. Tests cover `write`, `writeFromPath`, `copy` and `ingestWorkspace` under
one lease, the failure path, unleased writes and an expired lease that has not been
reaped. Implementation commit `e4c999e` passes
[Node 22/24 CI](https://github.com/justintanner/videobook-engine/actions/runs/44297524243),
including the Windows archive job, on its third attempt. The first attempt failed
the runtime audit on the November 17 advisory described below, before GitHub
withdrew it, and the Windows archive job with the known `EBUSY` on an open
catalog file; that job passed when rerun alone.

It also removes `node-gyp` from the runtime dependencies, described below. The
public API, the stored format and schema 28 are unchanged, no migration runs, and
DoltLite stays at 0.51.1.

The `node-gyp` removal is a packaging change: a source build on a platform
without a prebuilt binary can now fail under a package manager that supplies no
`node-gyp` of its own.

`node-gyp` 12.4.0 is no longer an engine dependency. No engine source or script
calls it. It was listed only so that a `node-gyp` binary would be in a consumer's
tree for the source-build fallback of `@dolthub/doltlite` 0.51.1 (its install
script runs `node-gyp rebuild`) and `usearch` 2.26.0 (`node-gyp-build`). Both
ship prebuilt addons for macOS arm64 and x64, Linux x64 and arm64 and Windows
x64, where no source build runs.

The removal is hardening, by operator decision `ve-9w7` of November 19. It does
not fix a live advisory: a clean install audited with zero findings both before
and after. `node-gyp`'s own dependency tree had twice brought advisories into the
package gate with no engine code change: on October 30 through make-fetch-happen,
cacache, glob and minimatch (see 5.8.0 below), and on November 17 through
tinyglobby and picomatch, an advisory GitHub withdrew a day later. `node-gyp`
13.1.0, the newest, still depends on tinyglobby.

`package-lock.json` loses 10 entries: `node-gyp`, abbrev, env-paths,
exponential-backoff, graceful-fs, isexe, nopt, proc-log, undici and which. fdir,
picomatch and tinyglobby stay at the same versions as development dependencies.
No other version moved.

A clean install of the packed tarball, set up as `scripts/package-smoke.mjs` does
(Linux x64, Node 24.22.3, npm 12.2.2):

| | Before | After |
| --- | --- | --- |
| Packages installed | 49 | 36 |
| `npm ls node-gyp` | `node-gyp@12.4.0` | empty |
| `npm audit --omit=dev` | 0 | 0 |

The 13 packages that are no longer installed are `node-gyp` and the 12 that only
it needed: the 9 above plus fdir, picomatch and tinyglobby.

Source builds were forced on Linux x64 (Node 24.22.3, gcc 15.2.0, Python 3.13)
by removing the `linux-x64` prebuild of each addon from a scratch install of the
tarball without the dependency, then rebuilding it with install scripts allowed:

- npm 12.2.2, November 18: npm put its bundled `node-gyp` 13.0.0 on the `PATH`.
  DoltLite built in 3 min 47 s and USearch in 6 min 45 s.
- pnpm 10.34.9, November 19: pnpm put its bundled `node-gyp` 11.5.0 on the
  `PATH`, ahead of the system's `node-gyp` 12.1.0. DoltLite built in 2 min 31 s
  and USearch in 3 min 48 s.

In both cases each addon loaded from its `build/Release` directory, the README
quick start ran on the source-built DoltLite, and a USearch add and search
returned the stored key. The `node-gyp` version used by a source build now
follows the consumer's package manager instead of the engine's pin. Other package
managers and other platforms were not tested.

Implementation commit `4631ba0` passes
[Node 22/24 CI](https://github.com/justintanner/videobook-engine/actions/runs/44480289642),
including the Windows archive job. Locally on Node 24, typecheck, lint and build
pass, and the functional suite passes 543 tests with 12 optional skips.

Two local checks did not pass on the shared worker, at a load of 11 to 20 on 12
cores. Both pass in that CI run with their limits unchanged, and unchanged 5.9.2
behaves the same on this worker:

- The large v4 catalog migration test hit its 60-second limit in the full parallel
  run. Its file, run alone, passed 19 of 19, that test taking 49 seconds.
- The 1,000-clip edit budget failed, with a commit taking 1,208 ms against its limit
  of 1,000 ms. In paired runs minutes apart, 5.9.2 failed it with commits of 1,517
  and 1,223 ms, and this build with commits of 1,507 and 1,161 ms.

### Publication

[`videobook-engine@5.9.3`](https://www.npmjs.com/package/videobook-engine/v/5.9.3)
is published as npm `latest` from source
`499b34f67cc992b72f35a1d6e8110cc4bf0c7a9b`, tagged `v5.9.3`.
[Node 22/24 CI](https://github.com/justintanner/videobook-engine/actions/runs/44515910882)
passes for that exact source, including the two checks above and the Windows
archive job.

The registry archive is byte-identical to the tested package: 2,602,056 bytes,
SHA256 `1e88de26b6510efd94d1a48746d4908549b68e1c89f7efd556808f0a21a1214b`, npm
integrity
`sha512-JUvLNYbkAV06jJYS7BJ0xO4O54OtJ4Bg5QfLsFjlS8cecwoUY2CsID2oU/NIXY1SjZ/GbnPpUYyxRQ668gRrHA==`.
Against the registry 5.9.2 archive it differs only in `dist/files.js`, the source
maps for that file and for `dist/files.d.ts`, `README.md`, three docs and
`package.json`, which changes the version and drops `node-gyp`.

A clean public registry install with no token in the environment and an empty npm
cache passes ZIP security, browser exports, tags and reopen, remote checksums,
README usage, the full-catalog, runtime, index and job-ID probes, media decode and
a zero-vulnerability runtime audit. This check does not run the optional cached
CLIP/CLAP inference tests. A separate install of `videobook-engine@5.9.3` from
the registry, also with an empty cache, has 36 packages, an empty
`npm ls node-gyp` and a runtime audit with zero findings.

## November 14 idle queue polls (5.9.2)

Engine 5.9.2 makes polling an empty job queue cheap. Before, `JobQueue.dequeue`
entered a runtime transaction, which starts with a Dolt status scan, even when no
job was queued, and `JobQueue.reap` did the same when no lease had expired. A queue
runner polls every 250 ms by default, so an idle book kept using CPU and disk reads.
Both now return after a plain read when there is nothing to do. When there is work,
the claim and the lease recheck still happen inside the runtime transaction, so two
runners never receive the same job, and a heartbeat that renews a lease after the
read still keeps it.

Measured offline with 31 engines, each with two idle runners at 250 ms, over 30
seconds: 77.8 percent of one core and 870 read calls a second before, 1.21 percent
and 3 read calls a second after.

The public API, the queue, retry, lease and fence behaviour and schema 28 are
unchanged, and DoltLite stays at 0.51.1. The release also carries the November 9
documentation of [catalog files that stay open](doltlite-staging.md) after
`Engine.close()`.

Implementation commit `1d620c7` passes
[Node 22/24 CI](https://github.com/justintanner/videobook-engine/actions/runs/43589020790),
including the Windows archive job. Locally on Node 24, typecheck, lint and build
pass, and the functional suite passes 535 tests with 12 optional skips.

Two local checks did not pass on the shared worker, at a load of 13 to 19 on 12
cores. Both pass in that CI run with their limits unchanged, and unchanged 5.9.1
behaves the same on this worker:

- The large v4 catalog migration test hit its 60-second limit in the full parallel
  run. By itself it took 50 to 58 seconds, and 5.9.1 took 58. Its file, run alone,
  failed in that test once and then passed 19 of 19.
- The 1,000-clip edit budget failed, with a commit taking 1,352 ms against its limit
  of 1,000 ms. In paired runs minutes apart, 5.9.1 failed it with commits of 1,429
  and 1,360 ms, and this build with a commit of 1,569 ms and a preview of 558 ms
  against its limit of 500 ms.

### Publication

[`videobook-engine@5.9.2`](https://www.npmjs.com/package/videobook-engine/v/5.9.2)
is published as npm `latest` from source
`818a26fb39e5b144fab74fb82920c332bb41b833`, tagged `v5.9.2`.
[Node 22/24 CI](https://github.com/justintanner/videobook-engine/actions/runs/43611969573)
passes for that exact source, including the two checks above and the Windows
archive job.

The registry archive is byte-identical to the tested package: 2,599,770 bytes,
SHA256 `176af71cd37f4ce846d14a7d20dc89b028801823d4476bb3bf49554f839a82b2`, npm
integrity
`sha512-JluE+z2WxC5vgVWZsL1kVqfeUGqnjqBpMV/j7ieHAkra2l39WhkuoHEt6JrpPl5l1mcyNflj3ui6YXrYjRe/KQ==`.
Against the registry 5.9.1 archive it differs only in `dist/job-queue.js`, the
source maps for that file and for `dist/job-queue.d.ts`, four docs and the
`package.json` version.

A clean public registry install with no token in the environment and an empty npm
cache passes ZIP security, browser exports, tags and reopen, remote checksums,
README usage, the full-catalog, runtime, index and job-ID probes, media decode and
a zero-vulnerability runtime audit. This check does not run the optional cached
CLIP/CLAP inference tests. With the idle shape above, the package installed from
the registry used 1.18 percent of one core and 1.2 read calls a second. The
registry 5.9.1 package, run on the same worker just before, used 90.8 percent and
1,334 read calls a second.

## November 4 usage row fix (5.8.1)

Engine 5.8.1 fixes a usage bug that left one provider task with two rows. A pending
write whose external ID already belonged to a settled row returned early, so its own
row stayed, and rollups showed an extra count and an unsettled row. It only happens
if a resubmit returns an existing task ID. The settled row now absorbs that row. See
the [usage ledger](engine-layout.md#usage-ledger).

The fix stops new stray rows but does not remove existing ones. In a run where the
registry 5.8.0 package wrote the stray row and this build opened that catalog, the
row turned `uncertain` at open and stayed through a reopen, so the rollup kept count
2, `unsettled` 1 and `unpriced` 1. It went away only when the same resubmit arrived
again. The same sequence on a catalog this build wrote from the start leaves one row.

The release also documents that a catalog needs
[one owning process](semantic-durability.md#one-owning-process) while it writes. That
change is documentation only. The public API and schema 28 are unchanged.

Base commit `1344761` passes
[Node 22/24 CI](https://github.com/justintanner/videobook-engine/actions/runs/41794838246).
Locally on Node 24, typecheck, lint and build pass, and the functional suite passes
501 tests with 12 optional skips.

Three local checks did not pass in the full run on the shared worker, at a load of
18 to 30 on 12 cores, and all three pass in that CI run with their limits unchanged:

- The large v4 catalog migration test hit its 60-second limit, and the tagged
  temporal search cutoff test hit its 30-second limit. Run alone, their files pass:
  19 of 19 and 16 of 16.
- The 1,000-clip edit budget failed, with a commit taking 1,667 ms against its limit
  of 1,000 ms, as it did on the shared worker for 5.8.0. This run did not repeat that
  baseline comparison.

### Publication

[`videobook-engine@5.8.1`](https://www.npmjs.com/package/videobook-engine/v/5.8.1)
is published as npm `latest` from source
`a7a1fad809b8dc859733962e939e04e2a6f2f453`, tagged `v5.8.1`.
[Node 22/24 CI](https://github.com/justintanner/videobook-engine/actions/runs/41819713120)
passes for that exact source, including the three checks above.

The registry archive is byte-identical to the tested package: 2,583,147 bytes,
SHA256 `88632cee60a1b9b3ed648d58d4e69d40ead64f61a8e8874c2aa279181d652992`, npm
integrity
`sha512-v+dfQ9meZiwY4avVYTHv8To2+laY6H/kA0dez2VvagxOUayOZj7JptaufZE2QM/FVxGhbC+4KvirbNYSTNEPNA==`.
Against the registry 5.8.0 archive it differs only in `dist/usage.js`, the source
maps for that file and for `dist/usage.d.ts`, three docs and the `package.json`
version.

A clean public registry install with no token in the environment passes ZIP
security, browser exports, tags and reopen, remote checksums, README usage, the
full-catalog, runtime, index and job-ID probes, media decode and a
zero-vulnerability runtime audit. On that install, the stray-row sequence above
leaves one row. This check does not run the optional cached CLIP/CLAP inference
tests.

## November 4 usage estimates and rollups (5.8.0)

Engine 5.8.0 adds the quote, actual-basis and attribution fields to `UsageEntry`
and the `engine.usage.rollup` summary, for the cost work in apicity epic
`ac-0lt830`. See the [usage ledger](engine-layout.md#usage-ledger). The public API
change is additive. Schema 28 is unchanged: `runtime_usage` gains its columns and
indexes at open, with no Dolt commit. The engine holds no price tables.

It also moves `node-gyp` from 12.1.0 to 12.4.0. Advisories published October 30
([GHSA-3g3m-2fjr-6pw4](https://github.com/advisories/GHSA-3g3m-2fjr-6pw4) and
[GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249)) reach
12.1.0 through make-fetch-happen, cacache, glob and minimatch, so a clean install
of the published 5.7.1 audits with six moderate findings and the package gate
fails. 12.4.0 removes that path and keeps the same Node range. DoltLite's
source-build fallback builds and loads with 12.4.0 on Linux x64.

Implementation commit `7019ac0` passes
[Node 22/24 CI](https://github.com/justintanner/videobook-engine/actions/runs/41785543323),
including the clean-package install and its zero-vulnerability runtime audit.
Locally on Node 24, typecheck, lint and build pass, and the functional suite passes
499 tests with 12 optional skips.

Three further checks go beyond the suite:

- The registry 5.7.1 package and this build took turns on one catalog. Rows written
  by 5.7.1 read back with null new fields and keep their stored bytes, the upgrade
  adds no commit, and 5.7.1 reopens the upgraded catalog and keeps writing to it.
- Consumer `c9983c05` passes its 36 usage tests and three TypeScript projects
  against this build. Its Playwright end-to-end usage test was not run.
- 48 deliberate faults in the new code each fail at least one usage test.

One local check did not pass. The 1,000-clip edit budget fails on the shared worker,
at a load near 30 on 12 cores, on the unchanged `a65bc6b` as well as on this build:
six of six runs each. It passes in CI with its limits unchanged.

### Publication

[`videobook-engine@5.8.0`](https://www.npmjs.com/package/videobook-engine/v/5.8.0)
is published as npm `latest` from source
`c8b7e7dd75c99809648e612d5550a5abb1e49941`, tagged `v5.8.0`.
[Node 22/24 CI](https://github.com/justintanner/videobook-engine/actions/runs/41786460479)
passes for that exact source, including the edit budget above.

The registry archive is byte-identical to the tested package: 2,581,348 bytes,
SHA256 `f02cd9a582adf31f17a1466927cefbf431fad55a4fa3bd66636f9ddc6cb5bc79`, npm
integrity
`sha512-T95c4LdWdgwaqv1jrDnh/qn63jJ3dx0G2aTjA9/pEdzuRa84VwsQ16xBYIxMXgFQhhSV/V6p9mmHNTPUizf3+A==`.
A clean public registry install with no token in the environment passes ZIP
security, browser exports, tags and reopen, remote checksums, README usage, the
full-catalog, runtime, index and job-ID probes, media decode and a
zero-vulnerability runtime audit. This check does not run the optional cached
CLIP/CLAP inference tests.

npm 12 accepts a publish and processes it afterwards: this version took about
three minutes to appear. Fetching the archive URL before then caches a 404 on the
registry's CDN for five minutes, which also failed `npm pack` from an empty cache
until it expired. Wait for `npm view` to show the version before fetching it.

## October 20 DoltLite 0.51.1 upgrade

Engine 5.7.1 upgrades the exact official DoltLite dependency and install policy
from 0.50.9 to 0.51.1. Schema 28 and the public engine API are unchanged.
The candidate passes 480 tests with 12 optional skips, typecheck, build, and
native staging/catalog/runtime/reopen probes on macOS arm64. Native probes
also pass on Ubuntu 26.04 with Node 24.21.0 on x64 and arm64, including old
0.50.9 binding reopen after new writes. No user library was used for testing.

The upstream hard-reset fix preserves the ignored sequence high-water mark
and next job ID. The advisory fast-forward wrapper limitation remains;
actual ancestry and stored rows pass. See [dependency provenance and
compatibility limits](doltlite-staging.md#current-dependency-0511-october-20-2026).
This dependency update does not supply the missing judged corpus or change
the MVP acceptance status above.

## October 18 acceptance recheck and ZIP packaging cleanup

The current registry package is `videobook-engine@5.7.0`; `npm whoami`
succeeds as `justintanner`. A fresh Node 24 clean-registry smoke passes ZIP
security, browser exports, tags/reopen, checksum rejection/retry, README usage,
DoltLite full-catalog/runtime/index/job-ID probes, single Sharp/media decode,
and a zero-vulnerability runtime audit. This check does not run the optional
cached CLIP/CLAP inference tests or supply the missing judged corpus.

Upstream DoltLite PR 2664 is merged as
`9a3725f2758b7a66daa79e9ebaf18e6bd389e78c`. Upstream run
[34043486050](https://github.com/dolthub/doltlite/actions/runs/34043486050)
and fork run
[34043532585](https://github.com/justintanner/doltlite/actions/runs/34043532585)
both report success for `b3981dc9ed6b2e39c247b4d598b2691e19dd0b25`.
These are resolved historical blockers. The M2-specific requirement remains
withdrawn; the frozen rights-cleared corpus and judged ranges remain required.

Official `adm-zip@0.6.1` now supplies the upstream symlink protection through
ONNX Runtime's existing dependency range. The lockfile pins the official
registry archive and integrity. The temporary ZIP vendor, development override,
ONNX bundle declaration, preparation helper and bundle-only fixture are removed.
The installed-ONNX ZIP probe remains and also checks legitimate ancestor symlinks
(such as macOS `/var`); sync, async and single-entry extraction must reject links
inside the target while allowing normal extraction. The engine archive is now
2.5 MiB. ONNX continues to use its official runtime package and installer.
No version bump, tag or publication is part of this source change.

Validation: typecheck and build pass; the full suite passes 480 tests with
12 optional skips using `TMPDIR=/dev/shm/ve-3e4.1-tests npm test -- --maxWorkers=2`.
The shared worker disk caused the unchanged large-migration fixture to exceed
its 60-second timeout; memory-backed fixture data passes all 19 migration tests
in 31 seconds without changing assertions or time limits. FFmpeg was installed
as a test prerequisite. The 37 focused model resolver/revision/download-policy
tests pass on Node 22.23.3 and 24.21.0. Clean-package checks use disk storage.
The package harness accepts both npm 10/11 array and npm 12 object pack results.

## Published 5.4.5 patch, September 13

[`videobook-engine@5.4.5`](https://www.npmjs.com/package/videobook-engine/v/5.4.5)
is published as npm `latest` from source
`4489fe354c72f1a29a267b3f1c56be1ab21e8ff7`, tagged `v5.4.5`.
[Node 22/24 CI](https://github.com/justintanner/videobook-engine/actions/runs/34746404387)
passes for that source, including 451 tests with 12 optional skips, typecheck,
build and clean-package checks. Lint also passes locally. A bounded retry fixes
an intermittent temporary catalog cleanup failure in the test fixtures.

The registry archive is byte-identical to the tested package: 101,704,674 bytes
(97.0 MiB), SHA256
`319708168dda2ffabb155ba9b5b45b24d1ddc61640e863c4672aa5df2b7212ac`.
A clean public registry install with npm 11.16.0 passes the ONNX installer's
normal ZIP extraction and six symlink regressions, browser tag and book-slug
exports, tag operations and reopen, remote checksums, cached CLIP/CLAP
image/audio/text inference with model downloads disabled, full native
catalog/runtime/index/job-ID probes, media decoding, one Sharp resolution and
zero runtime audit findings.

This release preserves immutable media stream and transcript references during
artifact history restore, exposes the read-only artifact deletion preflight,
and normalizes project book names to lowercase slugs through the browser-safe
`videobook-engine/book-slug` export. The consumer already vendors these exact
archive bytes from source `038749d`; the released source differs only in the
test cleanup retry, so no consumer dependency change is needed.

The existing native hard-reset and wrapper reporting limitations, upstream ZIP
vendor removal, and frozen-corpus MVP acceptance remain separate follow-ups.

## Published 5.4.2 patch, September 10

[`videobook-engine@5.4.2`](https://www.npmjs.com/package/videobook-engine/v/5.4.2)
was published as npm `latest` from source
`5c8ca51bd456d0b8bf93b892cf6339c5460b42f1`, tagged `v5.4.2`.
[Node 22/24 CI](https://github.com/justintanner/videobook-engine/actions/runs/34441752761)
passes for that source, including 442 tests with 12 optional skips, typecheck,
build and clean-package checks. Lint also passes locally.

The registry archive is byte-identical to the tested package: 101,703,089 bytes
(97.0 MiB), SHA256
`598eebb483f1d209a38170972934b47bf00e936c1eed938368ea9c6bbe47c76b`.
Clean registry installs pass with npm 10.9.8 and npm 11.16.0, including the actual
ONNX installer's ZIP extraction and symlink regressions, browser tag exports,
tag operations and reopen, remote checksums, full native catalog/runtime/index/
sequence probes, media decoding, one Sharp resolution and zero audit findings.
The npm 11 install also passes cached CLIP/CLAP image/audio/text inference with
model downloads disabled.

This patch replaces the custom DoltLite dependency with official `0.50.9`,
bundles official ONNX Runtime with the patched ZIP installer dependency so the
security fix reaches consumers, and restores forgotten objects when their bytes
are written again. Packaging excludes optional CUDA downloads and an unused
duplicate macOS library while preserving required native bytes. The prepack
helper invalidates npm's hidden dependency snapshot so these exclusions also
work immediately after an install. See [dependency verification](doltlite-staging.md).

The existing hard-reset sequence and wrapper fast-forward reporting limitations
remain recorded source patches. Consumer adoption is separate from publication;
upstream ZIP vendor/bundle removal is tracked in `ve-a54`. This release does not
change the outstanding frozen-corpus requirement for MVP acceptance.

## Published 5.4.0 minor, September 7

[`videobook-engine@5.4.0`](https://www.npmjs.com/package/videobook-engine/v/5.4.0)
was published as npm `latest` from reviewed source
`855f694b7c8b9a4acadfda2cf3b7be838806ef42`, tagged `v5.4.0`.
[Node 22/24 CI](https://github.com/justintanner/videobook-engine/actions/runs/34120942719)
passes for that exact source. The registry archive is byte-identical to the
reviewed package, SHA256
`038182cf9ba7b421461eb17a3b3f4721c8ad293a28e1eee95cbbdeecd0f0a50c`.
The engine suite passes 438 tests with 12 optional skips, alongside typecheck,
lint, build, examples and the exact clean-package checks.

A clean install of the published version passes tag operations and reopen,
the browser export, remote checksum enforcement, cached CLIP/CLAP inference,
the full native catalog/sequence probe, media decode and one Sharp resolution.
After transient GitHub/npm network failures, retrying the exact clean-install
audit request checks all 108 packages and returns no advisories.

This release adds durable manual tags, automatic tag snapshots, dismissals,
queries and history, with schema 25 upgrades and the browser-safe
`videobook-engine/tag-values` export. Review corrections cover serialized
mutation validation, crash recovery during migrations, notebook-edge
preservation, consistent read projections, validated imports, and atomic
automatic snapshots and tag limits across branch merges.

The installed native dependency remains the verified
`0.50.6-videobook.1` fork. The hard-reset sequence and wrapper merge-result
corrections are recorded source patches for a later native package build.
Consumer adoption is tracked separately in `vb-3m2n.1`; the frozen judged
quality corpus remains a separate requirement for MVP acceptance.

## Published 5.3.3 patch, September 7

[`videobook-engine@5.3.3`](https://www.npmjs.com/package/videobook-engine/v/5.3.3)
was published as npm `latest` from `039a4c21be706e4f12140a6b14b32e21eb573cdc`,
tagged `v5.3.3`. [Node 22/24 CI](https://github.com/justintanner/videobook-engine/actions/runs/34050088772)
passes. The downloaded registry archive is byte-identical to the tested build,
SHA256 `92a19b1ef6d5860b82774bd2175f6113569f66a49cc5d30e96e7710ec851f441`.
Its clean registry install passes the complete native catalog/sequence probe,
README/reopen, cached CLIP/CLAP inference, media decode, one Sharp resolution,
and zero production audit findings. The default engine suite passes 352 tests
with 12 optional skips, alongside typecheck, lint and build.

Consumer `91232cb9` vendors that exact published archive and remains version
0.1.0. It passes 3,218 tests with six optional skips, lint, four test typechecks,
and dead-code checks. Its isolated install passes one native fork/Sharp
resolution, client/server builds, MCP create/list, client delivery, and graceful
shutdown. The full-catalog native regression fails on unpatched 0.50.6 and
passes on the fork, checking actual fast-forward and three-way HEAD changes.

Engine 5.3.3 pins the tested native fork `b3981dc9ed6b2e39c247b4d598b2691e19dd0b25`
with the published 0.50.6 Node wrapper. The fork package is
`0.50.6-videobook.1`, installed from a versioned GitHub release asset with
lockfile integrity. The complete native-source CI passed 69 jobs; package CI
builds and installs all five existing addon targets and tests the bundled
source fallback. The engine package smoke checks the exact installed fork
against the full catalog, including ignored runtime tables and job ID state.
See [dependency provenance and verification](doltlite-staging.md).

The older 5.3.2 results below describe that release's unpatched dependency.
Temporary fork adoption supersedes its native-merge blocker. The frozen judged
quality corpus remains a separate missing input; prior performance evidence
keeps its original source and hardware qualifications.

## Published 5.3.2 patch

[`videobook-engine@5.3.2`](https://www.npmjs.com/package/videobook-engine/v/5.3.2)
was published as npm `latest` on September 6, 2026 from
`7c97fdd62bba7753378b830308ec788ef86fce9e`, tagged `v5.3.2`.
[Node 22/24 CI](https://github.com/justintanner/videobook-engine/actions/runs/34040099977)
passed for that exact source. The downloaded registry archive matches the
published build, and a clean registry install passes the README, reopen,
media, cached CLIP/CLAP inference, single-Sharp and production audit checks.

Engine `c4f1d89` adopts DoltLite 0.50.6. Both default and all-table staging
probes now pass on the real 12-table fixture, and URL bootstrap preserves the
complete catalog. Catalogs seeded with the previous engine's 0.11.37 and the
consumer's 0.11.51 reopen with identical committed head, history, table counts,
semantic projections, contents, and runtime settings; restore and new writes
remain durable after another reopen.

In that 5.3.2 build, native merge rejects clean catalogs containing ignored runtime tables.
`scripts/dolt-ignored-merge-probe.cjs` reproduces this even without secondary
indexes; its semantic-only control succeeds. Production retains the projection
merge and its existing policies. The staging and URL-bootstrap fixes alone
did not resolve the native-merge limitation; the 5.3.3 fork adoption addresses it.

The engine passes 352 default tests, typecheck, dead-code checks, build, and
clean packed README/reopen/media checks, including cached CLIP/CLAP image,
audio, and text inference. The package has one Sharp resolution and no
production audit findings. Consumer `92f1f2c6` passes 3,218 tests across 375
files, lint, all four test typechecks, dead-code checks, and client/server builds.
Its explicit cached-model, readiness, bounded-batch/resume, and reference-range
run passes all 24 cases on `92f1f2c6`. Its isolated exact committed-source
clean install passes native Sharp,
MCP create/list, client delivery, and graceful shutdown without a sibling engine
checkout. The consumer corpus validator now rejects unverified rights metadata,
non-finite durations/counts, and fractional counts; its runner is typechecked
against the current book identity API. These synthetic manifest checks do not
supply a quality corpus.

The application CI run exposed three additional issues, corrected in
`92f1f2c6`. Watermark text is now centered by its rendered glyph bounds rather
than platform-specific SVG baseline metrics; changed badge variants use new
cache layout identifiers. Queued watermark burns declare processing work, and
upload discovery respects active queued jobs even before they claim a lock.
This prevents a second processing job from racing the watermark operation and
removing its frame directory during ingestion. The GC fixture stops its
background worker before creating 2,000 leased churn rows, avoiding a large
expired-job abort sweep during teardown. Its size assertions are unchanged.
The original rendering and queued-job failures reproduce on Linux; all 41
focused cases pass after the fixes on both macOS and Debian 13/x64. The full
application CI command passes locally in both stages (3,214 plus four tests),
with all typechecks, lint, dead-code checks and both builds passing.

The catalog-GC churn case allows 180 seconds for its 2,000 synchronous job
write/dequeue/heartbeat iterations on shared CI runners. Its 200 ms reopen and
16 MiB catalog-size assertions are unchanged. The focused seven-case suite
passes locally; the timeout change addresses the 84-second fixture that
exceeded the previous 60-second watchdog on Node 22.

The release is a patch within the existing 5.x series. No 2.0.0 release or
major bump is planned. Frozen-corpus quality remains outstanding.

## Performance and quality

The available machine reports Apple M1 Pro, 10 logical CPUs and 16 GiB RAM.
Performance requirements are evaluated on the documented test machine.
Existing measurements retain their actual hardware qualification. The passing
M1 Pro results below provide the available benchmark evidence.

| Requirement | Evidence inspected | Assessment and follow-up |
| --- | --- | --- |
| VE-NFR-001: 1,000-artifact open and semantic summary <2 s | Clean engine `c4f1d89`: 171 ms same-process after a fresh 1,000-artifact/100,000-moment build and 1,714 ms in a fresh process reopening the retained fixture. Raw reports: `temporal-100k-doltlite-0506.json` and `temporal-100k-doltlite-0506-reopen.json`, both on M1 Pro. | Passes on measured hardware for the current source. |
| VE-NFR-002: metadata and imported normalized transcript searchable <5 s after semantic commit | Consumer `tests/v2/text-readiness.test.ts` times the real job queue on a real probed video: analysis metadata write to first lexical hit 688 ms (OCR text 689 ms), transcript import to first quoted speech hit 314 ms, both under the 5 s gate with model downloads disabled and no cached model. | Passes end to end through the application's actual enqueue, poll, index and lexical query path on M1 Pro. |
| VE-NFR-003: searchable coverage at least every 60 source seconds, resume last committed batch | Synthetic benchmark: 4,000 batches of at most 30 source seconds, every cursor checked, first coverage 45 ms. The consumer's fixed four-unit deep batches could exceed 60 s on videos longer than about seven minutes because frame sampling caps at 30 frames; `commitDeepBatches` now bounds each CLIP/CLAP batch by covered source seconds. Consumer `tests/v2/semantic-index-cadence.test.ts` verifies the bound and durable-cursor resume through the engine, and the explicit real-model case runs the actual CLIP pipeline on a real ten-minute video: 15 two-frame batches of at most 41.4 s, interruption after two batches, resume from cursor 4 without re-embedding committed frames, and retrieval of the source. | Passes for the actual model pipeline. A single sampled frame whose own span exceeds 60 s (videos over about 29 minutes) is committed alone; frame density itself is a quality question for the frozen corpus, not a cadence failure. |
| VE-NFR-004: 100k moments, warm p50 <500 ms, p95 <1.5 s including hybrid | Clean `c4f1d89` fresh build: 50 warm reads per mode, p50/p95 image 59/66 ms, video 113/165 ms, hybrid 332/411 ms; fresh-process reopen: image 60/73 ms, video 117/179 ms, hybrid 310/388 ms. | Passes the full synthetic workload on the current source, M1 Pro. |
| VE-NFR-005: 100-operation preview on 1,000 clips, p95 <250 ms, no mutation | Clean `c4f1d89`, `npm run benchmark:edits` (`docs/edit-performance.md`): 50 independent previews of fresh 100-operation batches against 1,000 clips, p50 105 ms, p95 114 ms, max 118 ms; head revision, every table row count and the canonical sequence projection unchanged after each preview. Recorded in `benchmarks/results/edit-100x1000-doltlite-0506.json`. | Passes with strict gates on M1 Pro. `tests/edit-transactions.test.ts` keeps its single-sample 500 ms tripwire for shared CI runners. |
| VE-NFR-006: same commit batch, p95 <1 s | Same run: 50 independent commits, p50 299 ms, p95 331 ms, max 348 ms; every commit advanced the head and applied all 100 transforms; reopened catalog exposes the last revision. | Passes on M1 Pro; no derived jobs run inside `edits.commit`. |
| VE-NFR-007: 100k query/index structures <4 GB RSS beyond loaded model | Clean `c4f1d89` fresh build and query process peak 3.03 GiB including fixture construction; fresh-process reopen and 150 queries 2.08 GiB; no model loaded. | Passes on the current source, M1 Pro. |
| VE-NFR-008: forced termination at every SQL/outbox/Dolt boundary | Baseline edit tests only threw exceptions and closed normally. Subsequent `tests/semantic-crash.test.ts` covers real SIGKILL at each semantic/outbox/table-staging/Dolt boundary for a multi-table edit and provenance operation, including interrupted recovery and an intervening write. | Kill matrix exposed and corrected duplicate provenance replay. See `docs/semantic-durability.md` for scope and invariants; tracked in `ve-ovz.10`. |
| VE-NFR-009: stable search ordering, identical canonical previews/hashes | Current-source temporal runs repeat every first query per mode against the unchanged generation and require identical hits; the edit distribution run previews each of 50 large batches twice and requires identical canonical operations, ranges, write sets, diffs and all hashes. | Passes for the exact 100-operation/1,000-clip workload and the 100k search workload. |
| VE-NFR-010: every application frozen-corpus quality threshold | E4 evaluator and small real-model fixtures exist | Full rights-cleared frozen corpus and judged ranges absent. `ve-s84` remains incomplete; synthetic scale data cannot replace it. |
| VE-NFR-011: with required models cached, search/index/edit/history initiates no network | Per-Engine local-media scopes; nine engine regressions and ten installed-app workflow cases. A real cached CLIP queue index/reference/library/temporal-search/edit/history workflow makes zero model or B2 HTTP requests. Missing-media cases also stay offline, including migration frame preparation. | Media hydration policy and these complete built-in workflows are verified in `ve-ovz.19`. Arbitrary callback networking and explicitly consented remote providers are separate boundaries; input scoping and the remaining owned-service privacy checks are complete in `ve-ovz.14`. |
| VE-NFR-012: bounded scale degradation, no corruption/unbounded React payloads/full-vector scan each query | Native ANN candidate retrieval, bounded video starts/windows, stable pagination, cache deletion/replacement regressions; clean `c4f1d89` indexes 100k moments in 4,000 bounded batches (320 s including preparation) and pages at most 100 hits per query; consumer deep batches are bounded by source seconds. | Search architecture and the measured 100k workload pass on the current source. Larger-than-100k books degrade through longer indexing only by design; no measurement beyond 100k moments exists. |

Detailed benchmark provenance and raw samples are linked from
`docs/temporal-search-performance.md`. Reused fixtures inherit original
indexing metrics; they do not measure a fresh index build. First-query times
include snapshot loading and are not warm-query latency or cold OS-cache tests.

## Security and privacy

| Section 13 requirement | Evidence inspected | Assessment and follow-up |
| --- | --- | --- |
| Opt-in/configurable, pinned, checksum-verified and disableable model downloads | Engine defaults local-only; built-in pinned model inventories carry upstream Git/LFS digests. The verified file resolver checks downloads and cached files before returning bytes or ONNX paths, including external weights. Real transfers, corrupt caches and installed-package rejection are tested. | Checksum hardening and custom commit pinning are integrated in consumer `80ce4f58`. Remote file requests must match the worker repository/revision, and embedding identities isolate revisions. See `docs/model-integrity.md` and `docs/model-revisions.md`. |
| Scoped provider inputs, local built-in provider, injected network declaration and application consent | Explicit download/inference declarations and separate application grants guard temporal and compatibility dispatch. Actual HTTP tests cover rejected and authorized providers, revocation, changed declarations, and per-Engine scope. CLIP/CLAP declare local inference. | Engine and consumer consent integration are verified. Identical registrations preserve overlapping searches; replacement/removal revokes later calls. Consumer `tests/v2/search-reference-range-scope.test.ts` proves the application's `search_moments` forwards only the prepared reference and the requested `reference_range` window: each window retrieves only its own moment, negative, zero-length and frame-less windows and image references with ranges fail before any search, and unknown reference ids are rejected. |
| Argument arrays, bounded outputs, timeouts, cancellation and scoped workspaces; no untrusted shell | Shared media-process limits and isolated model pool provide deadlines, process-group cancellation and owned scratch cleanup. Consumer actual queue tests cancel stalled model requests and preserve source bytes/status. | Engine isolation and consumer signal forwarding are implemented and tested. See `docs/media-limits.md` and `docs/model-isolation.md`. |
| Malformed codec, oversized image, decompression bomb and model OOM fail job without book corruption | Tests reject malformed/oversized/high-expansion inputs; an actual heap-exhausted worker leaves a live engine writable and reopenable and permits fresh-worker retry. Consumer cached-model queue tests verify malformed-image failure and corrected retry. | Process isolation, typed job failures and consumer integration are verified. The worker heap cap is not an OS-wide memory limit. |
| Excerpts/explanations treated as user content | Consumer `tests/v2/search-hostile-content.e2e.test.ts` seeds a real book whose name, artifact label and indexed description carry script, event-handler and javascript: payloads, serves it through the actual MCP server and Vite app in Chromium, and verifies the library search card header, excerpt, thumbnail alt text, signal chip title, notice text and media library dialog render the literal strings; injected hostile explanation and error responses render literally too. No window marker is set, no active element exists, and no page error occurs. | Complete for every owned search result surface (`vb-3esp`). Media response sandboxing remains separately verified. |
| Logs contain IDs/hashes/sizes/phases/codes rather than secrets/full content | Consumer `7cd32e85` routes owned runtime console and persistent diagnostics through fixed events and validated UUIDs, queue IDs, counts, enums and error codes. Tool/job names require trusted registration. Tests cover private returned/thrown errors, real queue/provider failures, book reopening, explicit chat history and a real subprocess with multi-megabyte private output. | `vb-wtu9` is complete: 3,160 default tests, 19 model/queue tests including all 3 real cached-model cases, media rollback E2E, lint/types/knip/builds and isolated clean install pass. Full caller/job error details and explicit chat content remain available; old diagnostic files are not rewritten. The remaining owned-service offline/privacy invariants are verified in `ve-ovz.14`. |
| Content hashes are identity, not authorization | Engine provider tests reject foreign artifact UUIDs and raw hash/path references. Actual HTTP file, manifest, and range tests reject mismatched owning books and raw hashes. All HTTP routes reject foreign Origin/Host before parsing or accessing content. | Consumer `9d0179ad` (`vb-0ujh`) enforces loopback Host/Origin policy and binds to `127.0.0.1`. It remains a local single-user service: native clients and accepted local origins can access all books. Hashes and UUIDs are not credentials; this is not a remote or multi-user authentication design. |
| Remote publication/backup explicit, never triggered by local search | Actual application B2 HTTP counters stay empty through cached indexing, reference preparation, search, edits and history. Explicit backup then performs HEAD/PUT/verification. A configured local catalog backup target stays absent through indexing/search/history and is written only by explicit backup. | The tested object-store and catalog publication boundaries are verified. This is not an authorization audit of every transport or remote service. Owning-book/API access and the remaining owned-service privacy checks are verified in `ve-ovz.14`. |

Remote hydration integrity is verified in engine `07f0515` and consumer
`20db91d1` (`ve-ovz.18` / `vb-fuib`). Eight engine HTTP/public-API cases cover
same-size wrong content, partial failures, concurrent valid/corrupt transfers,
state preservation, retry, cached reuse, and a forget during download. SHA-256
verification precedes local publication; a final synchronous tombstone check
and rename prevent an in-flight download from republishing forgotten bytes.
The actual application B2 adapter rejects a corrupt HTTP response and supports
valid retry and cached reads after the fixture server shuts down. Existing local
objects are not rehashed on every read. This evidence does not establish
cross-book authorization or the complete offline workflow.

Engine `bf952c5` adds `withLocalMedia`: asynchronous per-book scopes block implicit
CAS downloads with typed `MEDIA_MISSING`, while concurrent explicit reads and
other books remain independent. Compatibility and temporal search/indexing,
edits and history use the policy automatically. Restores succeed for committed
metadata when unavailable bytes prevent workspace hydration. Consumer `96892e26`
applies the scope to direct and queued semantic indexing (including migration
frames), temporary references, library asset projection, and ingest status/retry.
Auxiliary failures preserve source-media readiness. Nine missing-media app cases
exercise the actual B2 adapter and explicit retrieval retry; the additional
cached-model case covers search, edits, restoration and explicit backup.

This completes `ve-ovz.19` / `vb-ld4o`, not the complete security/privacy audit.
Cold-index preparation in the media picker was fixed separately in consumer
`185ec77c` (`vb-ackl`), with a real 1,200-vector queue/poll/retry and
persisted-index regression.

Consumer `64da847a` completes `vb-j3qy`: completed image-subject edits, Library
copies and Duplicate Asset schedule detached indexing jobs deduplicated by
artifact and source hash. Semantic indexing and frame preparation select stream
records matching the current file mapping, rather than an older stream for the
same path. The Library reports missing current-source CLIP coverage and offers
an explicit repair action; its MCP endpoint returns queued per-book jobs and the
client polls their status. Repair skips covered media, prepares missing video
frames, continues past per-asset failures and preserves source readiness.

Validation includes 3,176 default tests across 371 files, explicit cached-model
repair of zero-vector and stale-stream cases, corrupt-media continuation and
idempotence, and a real Chromium Library repair/poll/Similar-search flow. Lint,
test types, client/server builds, dead-code checks, generated command references
and isolated clean installation pass. The original failing edited image now
ranks itself first with no book errors. A saved-library repair resolved all 74
current-source coverage gaps; the final scan reports zero missing visual
indexes. One empty copied video was recovered from its exact preceding
nonempty artifact revision after SHA-256, dimensions and duration verification
(`vb-v9nq`), then indexed and retrieved successfully. These fixture and local
library results do not replace the frozen-corpus gate.

Provider dispatch scoping is hardened in Engine `dffaf21` (`ve-ovz.20`).
Compatibility preparation and embedding receive a fresh options object containing
only the supplied cancellation signal and timeout. Actual HTTP fixtures showed
that the previous implementation transmitted extra application context and let
providers mutate query controls. Six regressions now verify all four modalities,
selected file/text transmission, caller-option isolation, rejected foreign-book
UUIDs and raw hash/path references, and temporal reference/query separation.
The engine's 347 default tests, types, dead-code checks, build and installed
package smoke test pass, as does Node 22/24 CI. See
`docs/search-provider-consent.md` for the trusted in-process provider boundary.
Consumer `0661c994` vendors the exact verified package (SHA-256
`cb71bf39f3a088058b44273e402569c0a7c90bbb8abb8866f4118979d5ddfbb8`).
Its 3,176 default tests, 35 explicit model/offline/repair cases, lint, test
types, client/server builds, dead-code checks and isolated clean install pass.
`vb-g3ai` is complete; its application commit was local at that validation point.

The HTTP audit reproduced private fixture disclosure through modern MCP with
an untrusted Origin and Host. Consumer `9d0179ad` fixes this at both the direct
MCP handler and Express entry, before CORS, body parsing, static files, or API
routes. The server binds to `127.0.0.1`, accepts loopback browser origins and
native clients, and permits the bundled extension's exact stable origin.
Twenty-three direct-handler cases and actual HTTP/Chromium tests cover foreign,
opaque and malformed origins; rebinding hosts; all routes including uploads and
archives; permitted preflight; extension-worker MCP discovery/tool calls; and
owning-book/hash/range denials. The public extension key pins a development ID,
not a credential. Consumer README documents the trusted local-client boundary.

A subsequent real browser fixture exposed another path: uploaded SVG scripts
ran in the media server's origin and read private book names through MCP.
Consumer `43d31b32` applies CSP sandbox and `nosniff` to media and archive
responses. The identical private-query fixture no longer executes. Browser
regressions verify blocked SVG/HTML scripts, forms, and external resource
requests, preserved inline SVG styling and image rendering, and actual H.264
playback. The final combined run also verifies the Library's real cached-model
repair and Similar search flow. All 3,199 default tests across 372 files,
seven explicit HTTP/Chromium/model E2E cases, lint, test types, dead-code checks,
client/server builds, and isolated clean installation pass.

`vb-0ujh`, `vb-sby1`, `vb-3esp`, and `vb-bkgq` are complete. Consumer
`fc751e79` adds the hostile search text browser checks and application provider
range/input evidence that close `ve-ovz.14`. Its full default suite passed
3,202 tests across 374 files, with lint, test types, dead-code checks, and both
builds passing. These local service checks do not establish authentication
for remote or multi-user deployments.

## Migration, consumer and packaging

Section 15.4 migration is covered by `tests/migration.test.ts`, the pinned v4
schema fixture and consumer migration tests. Evidence includes valid notebook
graphs/generation choices, properties/prompts/messages, real timed media,
empty and large catalogs, content-hash validation, unchanged source bytes,
identical reruns, cancellation/process interruption and source edits before
publication. Consumer queue tests cover durable status/cancel, archive/switch
recovery and idempotent reindex scheduling. `ve-ovz.5`, `ve-ovz.6` and `vb-6eu9`
are complete. This migration evidence does not prove general edit durability.

Engine `e328f5e` passed 341 default tests (12 opt-in cases skipped), typecheck
and knip. Runtime `bf952c5` also passed build and standalone installed-package
checks for local-media denial, explicit retry, checksum rejection, README usage,
and native image decoding. [Node 22/24 runtime CI](https://github.com/justintanner/videobook-engine/actions/runs/34007728660)
passed. `e328f5e` adds only the configured-catalog publication regression.
Consumer `96892e26` passed 3,171 default tests across 370 files (4 opt-in cases
skipped), 38 final explicit workflow/migration/indexing checks including the real
cached-model workflow, and the separate 19 model/queue cases with all three
cached-model cases enabled. Lint, test types, dead-code checks, client/server
builds and the final isolated worktree clean install passed. The initial full run
caught the migration-frame hydration bypass while it was being fixed; the final
full-source run is green.

The earlier model-revision baseline `3f9b37d` passed 324 tests (12 opt-in tests skipped), typecheck, knip,
build and the 22-group API benchmark smoke. Node 22/24 CI passed tests,
builds and clean-package verification at `5db34ef`, which differs only by a
bounded cleanup retry in a merge test. The first Node 24 run failed removing
that temporary database directory after its assertions passed; no runtime
source or semantic assertion changed in the cleanup correction. The consent package was also installed
locally with explicit cached CLIP/CLAP inference enabled. Eleven provider-access
tests exercise actual HTTP dispatch, denied/changed/revoked consent, identical
registration during an overlapping query, and compatibility modalities.

Earlier consumer `80ce4f58` passed 3,151 tests across 366 files, lint, test types,
dead-code checks and both builds. Its three real-model queue cases, skipped by
default, passed in the explicit 37-test focused run. Those cases include an
existing-image Similar reference and indexed source retrieval with downloads
disabled. Corrupt pinned caches fail both actual indexing and reference jobs
with `MODEL_UNAVAILABLE` while source bytes/status remain unchanged. This
integration exposed a preparation race: missing tokenizer failure could precede
a corrupt config check in the other branch. Engine `162bdcd` awaits both
branches and prioritizes integrity failure; repeated public-provider and
consumer queue tests verify the correction.

Both worktree and exact committed-source (`80ce4f58`) clean installs passed
native Sharp, MCP create/list, client delivery and graceful shutdown without a
sibling engine checkout.

Consumer `b4e369b5` vendors `videobook-engine-5.3.2-c4f1d89.tgz`, SHA-256
`79f42f492fa569d13993f433da44a3b1ee11a4536fb54246d825d61978284c54`.
Its provenance file records the exact engine revision; application and engine
resolve one DoltLite 0.50.6 and one Sharp 0.35.4. The application remains 0.1.0.
The subsequent registry release is built from `7c97fdd`, which retains the
same functional baseline and includes updated evidence. The published archive
has 290 files and is 2,522,956 bytes. Its SHA-1 is
`711e5dc6d92fb247d8dd6425f1de04b18415c70b` and npm integrity is
`sha512-iJ1dtXWL3+u6iru5rpcVEQpeFRBiROCW1JH8tZj/Qrwt0VDMlAqe6i+WCBxyPKExsu/VJus5rY7IOuSJ/Pwvtg==`.
Both registry metadata and the downloaded tarball match these digests.

`VIDEOBOOK_RUN_MODEL_E2E=1 node scripts/package-smoke.mjs videobook-engine@5.3.2`
passes in a clean macOS project with publishing credentials excluded. It runs
the installed README quick start, catalog reopen, provider consent and input
scoping, remote checksum rejection/retry, offline model policy, native media
decoding, and cached CLIP/CLAP image/audio/text inference with downloads
disabled. The installation contains one Sharp resolution, emits no competing
native image-library warnings, and has zero production audit findings.
This closes the published-package gates in `ve-yc7` and `ve-orp`. The obsolete
0.1.0 and 2.0.0 publication tickets are superseded by `ve-yc7`; they are not
additional release targets.

Subsequent checksum hardening adds verified file resolution for all built-in
model paths, complete upstream digest inventories for three pinned snapshots,
cache-staging cleanup and public-provider corruption regressions. Nine explicit
real-model tests pass, including MiniLM external ONNX weights and offline reopen.
The installed package rejects corrupt pinned configuration and runs cached
CLIP/CLAP inference. The consumer now includes this verified resolver and
explicit application-owned provider download consent.

All 12 explicit real-model checks passed at model-revision baseline `3f9b37d`. The custom-revision
suite serves actual cached CLIP/CLAP/MiniLM files under custom repository IDs,
verifies fixed revision URLs and integrity receipts, indexes and queries real
media, reopens offline, rejects reuse under a different revision, and loads
explicit local model directories. Sixteen default contract tests cover missing
or moving revisions, configuration snapshots, repository-name collisions,
worker file scope, separate modality defaults and legacy visual cache safety.

Legacy compatibility custom image models previously shared the built-in CLIP
vector identity without recording their provenance. The compatibility visual
space now uses `compat-visual-v2`, requiring a one-time reindex instead of
reusing ambiguous old vectors. Temporal index identities, including those used
by the media library, are unchanged. Source files remain intact. This migration
and the commit requirement for custom remote models are documented in
`docs/model-revisions.md`; `ve-ovz.15` and consumer `vb-3f45` are complete.

The NFR measurement pass (`ve-ovz.9`) records current-source distributions
for VE-NFR-001/002/004/005/006/007/009/012 and the actual model-pipeline
cadence for VE-NFR-003 in this document, `docs/edit-performance.md` and
`docs/temporal-search-performance.md`. Every measured gate passes on the
available M1 Pro, with its hardware recorded in the reports. The full quality
corpus (`ve-s84`) remains outstanding. Published-package verification
(`ve-yc7`, `ve-orp`) passes for 5.3.2; full E4/E5/MVP acceptance is not claimed.
