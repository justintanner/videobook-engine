# Install notes

```bash
npm install videobook-engine
```

The engine is an ESM package for Node.js 22 or newer. Its native dependencies
ship prebuilt binaries. DoltLite and USearch cover macOS arm64 and x64, Linux
x64 and arm64, and Windows x64. ONNX Runtime covers the same platforms except
macOS x64, so the local similarity models need Apple Silicon on a Mac.

DoltLite and USearch run an install script that keeps the packaged prebuild
or, on any other platform, builds the addon from source. A source build needs a
C/C++ toolchain and runs the `node-gyp` it finds on the `PATH`; the engine does
not install one. npm and pnpm put their own bundled `node-gyp` there: forced
source builds of both addons on Linux x64 built and loaded under npm 12.2.2
(`node-gyp` 13.0.0) and pnpm 10.34.9 (`node-gyp` 11.5.0). Other package managers
were not tested; with one of them, put a `node-gyp` on the `PATH` before a
source build, for example with `npm install -g node-gyp`. ONNX Runtime's install
script only downloads optional CUDA libraries on Linux. npm 12 skips dependency
install scripts unless they are allowed. The prebuilt platforms work without
them; to allow them, for example for a source build:

```bash
npm install videobook-engine --allow-scripts=@dolthub/doltlite,usearch,onnxruntime-node
```

A consuming package can instead list the three packages under
`allowScripts` in its `package.json`.

## Package contents and checks

`npm run test:package` packs the engine, installs it in a clean temporary
project, executes this quick start from the installed README, and verifies
that reopening the catalog preserves the book and artifact.

The package bundles its pinned Transformers.js runtime and uses one external
Sharp 0.35.5 image decoder with native ONNX dependencies. This avoids shipping
Transformers' older Sharp dependency or requiring consumer overrides. Build
provenance and third-party licenses are included under `dist/third-party/`.
The package smoke checks both resolution paths, `npm ls sharp`, image
decoding, duplicate native-library warnings, and the runtime dependency audit.
Run `VIDEOBOOK_RUN_MODEL_E2E=1 npm run test:package` with the pinned models
cached locally to verify packaged CLIP and CLAP inference with downloads
disabled. ONNX dependencies are external imports in the generated runtime,
so the source-only dependency lint excludes them from unused-dependency checks.
