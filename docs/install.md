# Install notes

```bash
npm install videobook-engine
```

The engine is an ESM package for Node.js 22 or newer. Its native dependencies,
DoltLite and Sharp, ship prebuilt binaries for macOS arm64 and x64, Linux x64
and arm64, and Windows x64.

DoltLite runs an install script that keeps the packaged prebuild or, on any
other platform, builds the addon from source. A source build needs a C/C++
toolchain and runs the `node-gyp` it finds on the `PATH`; the engine does not
install one. npm and pnpm put their own bundled `node-gyp` there: a forced
source build on Linux x64 built and loaded under npm 12.2.2 (`node-gyp` 13.0.0)
and pnpm 10.34.9 (`node-gyp` 11.5.0). Other package managers were not tested;
with one of them, put a `node-gyp` on the `PATH` before a source build, for
example with `npm install -g node-gyp`. npm 12 skips dependency install scripts
unless they are allowed. The prebuilt platforms work without them; to allow
them, for example for a source build:

```bash
npm install videobook-engine --allow-scripts=@dolthub/doltlite
```

A consuming package can instead list the package under `allowScripts` in its
`package.json`.

## Package contents and checks

`npm run test:package` packs the engine, installs it in a clean temporary
project, executes this quick start from the installed README, and verifies
that reopening the catalog preserves the book and artifact. It also indexes
and searches text in the installed package, checks that `npm ls sharp` shows
one Sharp resolution, watches for duplicate native-library warnings, and runs
the runtime dependency audit.
