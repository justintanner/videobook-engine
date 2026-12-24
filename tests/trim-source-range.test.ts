import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";

import { v7 as uuidv7 } from "uuid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  createEngine,
  MVP_CONTRACT_VERSION,
  type ArtifactStream,
  type EditIntent,
  type EditOperation,
  type Engine,
  type Rational,
  type SequenceClip,
} from "../src/index.js";

// 4 s of 24 fps video at 1/12288 on a 30 fps sequence: 512 ticks a source
// frame and 409.6 ticks a timeline frame, so ticks and frames never coincide.
const TIME_BASE = { numerator: 1, denominator: 12_288 };
const STREAM_TICKS = 49_152;
const SECOND = 12_288;

let root: string;
let engine: Engine;
let stream: ArtifactStream;

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "videobook-trim-"));
  engine = createEngine({
    dataDir: path.join(root, "data"),
    workspaceDir: path.join(root, "workspace"),
    initialBookName: "trim-source-range",
  });
  stream = await registerStream(TIME_BASE, STREAM_TICKS);
});

afterAll(async () => {
  engine?.close();
  await rm(root, { recursive: true, force: true, maxRetries: 10 });
});

function value<T>(
  result: { ok: true; value: T } | { ok: false; error: { message: string } },
): T {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

async function registerStream(
  timeBase: Rational,
  durationTicks: number,
): Promise<ArtifactStream> {
  const { artifactId } = value(
    await engine.artifacts.create({
      kind: "video",
      label: `source ${durationTicks}`,
    }),
  );
  value(
    await engine.files.write(artifactId, "original.mp4", `${durationTicks}`),
  );
  const objectHash = value(await engine.files.manifest(artifactId)).files[0]
    ?.objectHash;
  if (!objectHash) throw new Error("Source object hash is missing");
  return value(
    await engine.streams.register({
      artifactId,
      sourcePath: "original.mp4",
      objectHash,
      streamIndex: 0,
      kind: "video",
      timeBase,
      durationTicks,
      codec: "h264",
      video: {
        width: 1920,
        height: 1080,
        rotationDegrees: 0,
        pixelAspect: { numerator: 1, denominator: 1 },
        nominalFrameRate: { numerator: 24, denominator: 1 },
      },
    }),
  );
}

interface Placed {
  source?: ArtifactStream;
  startFrame?: number;
  durationFrames: number;
  startTick: number;
  durationTicks: number;
  speed?: Rational;
  reverse?: boolean;
}

/** Inserts one clip on a new 30 fps sequence, then applies the operations. */
async function edit(
  placed: Placed,
  operations: (clipId: string) => EditOperation[],
) {
  const sequence = value(
    await engine.sequences.create({
      name: uuidv7(),
      width: 1920,
      height: 1080,
      frameRate: { numerator: 30, denominator: 1 },
    }),
  );
  const track = sequence.tracks.find((item) => item.kind === "video");
  if (!track) throw new Error("Video track is missing");
  const source = placed.source ?? stream;
  const clipId = uuidv7();
  const intent: EditIntent = {
    intentVersion: MVP_CONTRACT_VERSION,
    commandId: uuidv7(),
    sequenceId: sequence.sequenceId,
    baseRevision: sequence.revision,
    actor: "test",
    sourceSurface: "ui",
    confirmationPolicy: "risk-based",
    operations: [
      {
        kind: "insert-clip",
        clipId,
        mode: "overwrite",
        placement: {
          trackId: track.trackId,
          timelineStartFrame: placed.startFrame ?? 0,
          durationFrames: placed.durationFrames,
          source: {
            kind: "timed",
            artifactId: source.artifactId,
            range: {
              streamId: source.streamId,
              objectHash: source.objectHash,
              startTick: placed.startTick,
              durationTicks: placed.durationTicks,
              timeBase: source.timeBase,
            },
          },
          speed: placed.speed ?? { numerator: 1, denominator: 1 },
          reverse: placed.reverse ?? false,
          audioPolicy: "preserve-pitch",
        },
      },
      ...operations(clipId),
    ],
  };
  const preview = engine.edits.preview(intent);
  if (!preview.ok) return preview;
  const committed = value(
    await engine.edits.commit(intent, preview.value.previewHash),
  );
  const clip = committed.sequence.clips.find((item) => item.clipId === clipId);
  if (!clip) throw new Error("Trimmed clip is missing");
  return { ok: true as const, value: clip };
}

function trim(
  timelineStartFrame: number,
  durationFrames: number,
): (clipId: string) => EditOperation[] {
  return (clipId) => [
    { kind: "trim-clip", clipId, timelineStartFrame, durationFrames },
  ];
}

function kept(clip: SequenceClip): [startTick: number, durationTicks: number] {
  if (clip.source.kind !== "timed") throw new Error("Clip is not timed");
  return [clip.source.range.startTick, clip.source.range.durationTicks];
}

const whole: Placed = {
  durationFrames: 120,
  startTick: 0,
  durationTicks: STREAM_TICKS,
};
/** The middle two seconds, one second into the timeline. */
const middle: Placed = {
  startFrame: 30,
  durationFrames: 60,
  startTick: SECOND,
  durationTicks: 2 * SECOND,
};

describe("trim-clip without a source range", () => {
  it.each<[string, Placed, [number, number], [number, number]]>([
    ["an end trim keeps the in-point", whole, [0, 60], [0, 2 * SECOND]],
    [
      "a start trim keeps the out-point",
      whole,
      [60, 60],
      [2 * SECOND, 2 * SECOND],
    ],
    ["both edges move together", whole, [30, 60], [SECOND, 2 * SECOND]],
    ["an unchanged trim keeps the source", middle, [30, 60], [SECOND, 2 * SECOND]],
    ["a later end takes more source", middle, [30, 90], [SECOND, 3 * SECOND]],
    ["an earlier start takes more source", middle, [0, 90], [0, 3 * SECOND]],
    ["both edges grow to the whole stream", middle, [0, 120], [0, STREAM_TICKS]],
    ["a single frame rounds to the nearest tick", whole, [0, 1], [0, 410]],
    [
      "a 2x end trim spends source twice as fast",
      { ...whole, durationFrames: 60, speed: { numerator: 2, denominator: 1 } },
      [0, 30],
      [0, 2 * SECOND],
    ],
    [
      "a 2x start trim moves the in-point twice as far",
      { ...whole, durationFrames: 60, speed: { numerator: 2, denominator: 1 } },
      [15, 45],
      [SECOND, 3 * SECOND],
    ],
    [
      "a half-speed clip lengthens by half as much source",
      { ...middle, durationFrames: 120, speed: { numerator: 1, denominator: 2 } },
      [30, 180],
      [SECOND, 3 * SECOND],
    ],
    [
      "a reversed end trim keeps the end of the source",
      { ...whole, reverse: true },
      [0, 30],
      [3 * SECOND, SECOND],
    ],
    [
      "a reversed start trim keeps the start of the source",
      { ...whole, reverse: true },
      [90, 30],
      [0, SECOND],
    ],
    [
      "a reversed later end takes earlier source",
      { ...middle, reverse: true },
      [30, 90],
      [0, 3 * SECOND],
    ],
    [
      "a reversed earlier start takes later source",
      { ...middle, reverse: true },
      [0, 90],
      [SECOND, 3 * SECOND],
    ],
    [
      "a reversed 2x end trim combines both",
      {
        ...whole,
        durationFrames: 60,
        speed: { numerator: 2, denominator: 1 },
        reverse: true,
      },
      [0, 15],
      [3 * SECOND, SECOND],
    ],
  ])("%s", async (_name, placed, [startFrame, durationFrames], expected) => {
    const clip = value(await edit(placed, trim(startFrame, durationFrames)));
    expect(clip).toMatchObject({
      timelineStartFrame: startFrame,
      durationFrames,
    });
    expect(kept(clip)).toEqual(expected);
  });

  it.each<[string, Placed, [number, number]]>([
    ["past the end of the stream", whole, [0, 121]],
    ["before the start of the stream", { ...whole, startFrame: 30 }, [29, 121]],
    ["when the whole clip slides off its source", whole, [120, 120]],
    ["past the end of a reversed source", { ...whole, reverse: true }, [0, 121]],
    [
      "past the end at double speed",
      { ...middle, durationFrames: 30, speed: { numerator: 2, denominator: 1 } },
      [30, 46],
    ],
  ])("is refused %s", async (_name, placed, [startFrame, durationFrames]) => {
    expect(await edit(placed, trim(startFrame, durationFrames))).toMatchObject({
      ok: false,
      error: { code: "INVALID_RANGE" },
    });
  });

  it("uses the speed and position earlier operations in the batch set", async () => {
    const clip = value(
      await edit(whole, (clipId) => [
        {
          kind: "set-clip-speed",
          clipId,
          speed: { numerator: 2, denominator: 1 },
          reverse: false,
          audioPolicy: "preserve-pitch",
        },
        ...trim(0, 60)(clipId),
        ...trim(30, 30)(clipId),
      ]),
    );
    expect(kept(clip)).toEqual([2 * SECOND, 2 * SECOND]);
  });

  it("does not drift the out-point over repeated one-frame start trims", async () => {
    const source = await registerStream({ numerator: 1, denominator: 1_000 }, 60_000);
    const clip = value(
      await edit(
        { source, durationFrames: 100, startTick: 0, durationTicks: 3_333 },
        (clipId) =>
          Array.from({ length: 50 }, (_, index) =>
            trim(index + 1, 99 - index)(clipId),
          ).flat(),
      ),
    );
    // 50 frames are 1,666.67 ticks; the out-point is still exactly 3,333.
    expect(kept(clip)).toEqual([1_666, 1_667]);
  });

  it("still takes an explicit source range as given", async () => {
    const clip = value(
      await edit(whole, (clipId) => [
        {
          kind: "trim-clip",
          clipId,
          timelineStartFrame: 0,
          durationFrames: 60,
          sourceRange: {
            streamId: stream.streamId,
            objectHash: stream.objectHash,
            startTick: SECOND,
            durationTicks: SECOND,
            timeBase: TIME_BASE,
          },
        },
      ]),
    );
    expect(kept(clip)).toEqual([SECOND, SECOND]);
  });
});
