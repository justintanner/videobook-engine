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
  type EditPreview,
  type Engine,
  type Rational,
  type Sequence,
  type SequenceClip,
  type TimedSequenceClip,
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
  root = await mkdtemp(path.join(tmpdir(), "videobook-reversed-slice-"));
  engine = createEngine({
    dataDir: path.join(root, "data"),
    workspaceDir: path.join(root, "workspace"),
    initialBookName: "reversed-clip-slicing",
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

interface EditContext {
  clipId: string;
  trackId: string;
  sequenceId: string;
}

async function runEdit(
  placed: Placed,
  buildOperations: (ctx: EditContext) => EditOperation[],
): Promise<
  | { ok: true; preview: EditPreview; sequence: Sequence; clips: TimedSequenceClip[] }
  | { ok: false; error: { code: string; message: string } }
> {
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
      ...buildOperations({
        clipId,
        trackId: track.trackId,
        sequenceId: sequence.sequenceId,
      }),
    ],
  };
  const preview = engine.edits.preview(intent);
  if (!preview.ok) return preview;
  const committed = value(
    await engine.edits.commit(intent, preview.value.previewHash),
  );
  const clips = [...committed.sequence.clips]
    .sort((left, right) => left.timelineStartFrame - right.timelineStartFrame)
    .map(asTimed);
  return {
    ok: true,
    preview: preview.value,
    sequence: committed.sequence,
    clips,
  };
}

function asTimed(clip: SequenceClip): TimedSequenceClip {
  if (clip.source.kind !== "timed") throw new Error("Clip is not timed");
  return clip as TimedSequenceClip;
}

function summary(clip: TimedSequenceClip) {
  return {
    timelineStartFrame: clip.timelineStartFrame,
    durationFrames: clip.durationFrames,
    startTick: clip.source.range.startTick,
    durationTicks: clip.source.range.durationTicks,
    reverse: clip.reverse,
  };
}

function expectExactSourceCoverage(
  pieces: TimedSequenceClip[],
  expectedStartTick: number,
  expectedDurationTicks: number,
): void {
  const bySource = [...pieces].sort(
    (left, right) => left.source.range.startTick - right.source.range.startTick,
  );
  let cursor = expectedStartTick;
  for (const piece of bySource) {
    expect(piece.source.range.startTick).toBe(cursor);
    cursor += piece.source.range.durationTicks;
  }
  expect(cursor).toBe(expectedStartTick + expectedDurationTicks);
}

const wholeReversed: Placed = {
  durationFrames: 120,
  startTick: 0,
  durationTicks: STREAM_TICKS,
  reverse: true,
};

const middleReversed: Placed = {
  startFrame: 30,
  durationFrames: 60,
  startTick: SECOND,
  durationTicks: 2 * SECOND,
  reverse: true,
};

describe("split-clip on reversed clips", () => {
  it("assigns the end of the source to the left piece and the start to the right piece", async () => {
    const leftClipId = uuidv7();
    const rightClipId = uuidv7();
    const result = await runEdit(wholeReversed, ({ clipId }) => [
      {
        kind: "split-clip",
        clipId,
        splitFrame: 30,
        leftClipId,
        rightClipId,
      },
    ]);
    if (!result.ok) throw new Error(result.error.message);

    expect(result.preview.warnings).toEqual([]);
    expect(result.clips.map((clip) => clip.clipId)).toEqual([
      leftClipId,
      rightClipId,
    ]);
    expect(result.clips.map(summary)).toEqual([
      {
        timelineStartFrame: 0,
        durationFrames: 30,
        startTick: 3 * SECOND,
        durationTicks: SECOND,
        reverse: true,
      },
      {
        timelineStartFrame: 30,
        durationFrames: 90,
        startTick: 0,
        durationTicks: 3 * SECOND,
        reverse: true,
      },
    ]);
    expectExactSourceCoverage(result.clips, 0, STREAM_TICKS);
  });

  it("preserves exact source coverage for a non-zero source offset and non-unit speed", async () => {
    const middleResult = await runEdit(middleReversed, ({ clipId }) => [
      { kind: "split-clip", clipId, splitFrame: 45 },
    ]);
    if (!middleResult.ok) throw new Error(middleResult.error.message);

    expect(middleResult.clips.map(summary)).toEqual([
      {
        timelineStartFrame: 30,
        durationFrames: 15,
        startTick: 30_720,
        durationTicks: 6_144,
        reverse: true,
      },
      {
        timelineStartFrame: 45,
        durationFrames: 45,
        startTick: SECOND,
        durationTicks: 18_432,
        reverse: true,
      },
    ]);
    expectExactSourceCoverage(middleResult.clips, SECOND, 2 * SECOND);

    const doubleSpeedResult = await runEdit(
      {
        ...wholeReversed,
        durationFrames: 60,
        speed: { numerator: 2, denominator: 1 },
      },
      ({ clipId }) => [{ kind: "split-clip", clipId, splitFrame: 15 }],
    );
    if (!doubleSpeedResult.ok) throw new Error(doubleSpeedResult.error.message);

    expect(doubleSpeedResult.clips.map(summary)).toEqual([
      {
        timelineStartFrame: 0,
        durationFrames: 15,
        startTick: 3 * SECOND,
        durationTicks: SECOND,
        reverse: true,
      },
      {
        timelineStartFrame: 15,
        durationFrames: 45,
        startTick: 0,
        durationTicks: 3 * SECOND,
        reverse: true,
      },
    ]);
    expectExactSourceCoverage(doubleSpeedResult.clips, 0, STREAM_TICKS);
  });

  it("rounds fractional ticks while still covering the original source exactly", async () => {
    // 1 frame at 30 fps on a 1/12288 stream is 409.6 ticks -> floors to 409.
    const result = await runEdit(wholeReversed, ({ clipId }) => [
      { kind: "split-clip", clipId, splitFrame: 1 },
    ]);
    if (!result.ok) throw new Error(result.error.message);

    expect(result.preview.warnings).toContainEqual(
      expect.objectContaining({ code: "ROUNDING_APPLIED" }),
    );
    expect(result.clips.map(summary)).toEqual([
      {
        timelineStartFrame: 0,
        durationFrames: 1,
        startTick: STREAM_TICKS - 409,
        durationTicks: 409,
        reverse: true,
      },
      {
        timelineStartFrame: 1,
        durationFrames: 119,
        startTick: 0,
        durationTicks: STREAM_TICKS - 409,
        reverse: true,
      },
    ]);
    expectExactSourceCoverage(result.clips, 0, STREAM_TICKS);
  });

  it("covers the original source across chained splits and same-batch reversal", async () => {
    const firstLeft = uuidv7();
    const firstRight = uuidv7();
    const secondLeft = uuidv7();
    const secondRight = uuidv7();
    const result = await runEdit(
      { ...wholeReversed, reverse: false },
      ({ clipId }) => [
        {
          kind: "set-clip-speed",
          clipId,
          speed: { numerator: 1, denominator: 1 },
          reverse: true,
          audioPolicy: "preserve-pitch",
        },
        {
          kind: "split-clip",
          clipId,
          splitFrame: 30,
          leftClipId: firstLeft,
          rightClipId: firstRight,
        },
        {
          kind: "split-clip",
          clipId: firstRight,
          splitFrame: 75,
          leftClipId: secondLeft,
          rightClipId: secondRight,
        },
      ],
    );
    if (!result.ok) throw new Error(result.error.message);

    expect(result.clips.map(summary)).toEqual([
      {
        timelineStartFrame: 0,
        durationFrames: 30,
        startTick: 3 * SECOND,
        durationTicks: SECOND,
        reverse: true,
      },
      {
        timelineStartFrame: 30,
        durationFrames: 45,
        startTick: 18_432,
        durationTicks: 18_432,
        reverse: true,
      },
      {
        timelineStartFrame: 75,
        durationFrames: 45,
        startTick: 0,
        durationTicks: 18_432,
        reverse: true,
      },
    ]);
    expectExactSourceCoverage(result.clips, 0, STREAM_TICKS);
  });

  it("still slices forward clips from the start of their source", async () => {
    const result = await runEdit(
      { ...wholeReversed, reverse: false },
      ({ clipId }) => [{ kind: "split-clip", clipId, splitFrame: 30 }],
    );
    if (!result.ok) throw new Error(result.error.message);

    expect(result.clips.map(summary)).toEqual([
      {
        timelineStartFrame: 0,
        durationFrames: 30,
        startTick: 0,
        durationTicks: SECOND,
        reverse: false,
      },
      {
        timelineStartFrame: 30,
        durationFrames: 90,
        startTick: SECOND,
        durationTicks: 3 * SECOND,
        reverse: false,
      },
    ]);
    expectExactSourceCoverage(result.clips, 0, STREAM_TICKS);
  });

  it("refuses a reversed split that floors to an empty source slice", async () => {
    const coarse = await registerStream({ numerator: 1, denominator: 25 }, 25);
    const result = await runEdit(
      {
        source: coarse,
        durationFrames: 30,
        startTick: 0,
        durationTicks: 25,
        reverse: true,
      },
      ({ clipId }) => [{ kind: "split-clip", clipId, splitFrame: 1 }],
    );
    expect(result).toMatchObject({
      ok: false,
      error: { code: "INVALID_RANGE" },
    });
  });
});

describe("remove-range on reversed clips", () => {
  it("keeps the earlier source ticks when removing from the left of a reversed clip", async () => {
    const result = await runEdit(wholeReversed, ({ trackId, sequenceId }) => [
      {
        kind: "remove-range",
        trackIds: [trackId],
        range: { sequenceId, startFrame: 0, durationFrames: 30 },
        ripple: false,
      },
    ]);
    if (!result.ok) throw new Error(result.error.message);

    expect(result.clips.map(summary)).toEqual([
      {
        timelineStartFrame: 30,
        durationFrames: 90,
        startTick: 0,
        durationTicks: 3 * SECOND,
        reverse: true,
      },
    ]);

    const rippled = await runEdit(wholeReversed, ({ trackId, sequenceId }) => [
      {
        kind: "remove-range",
        trackIds: [trackId],
        range: { sequenceId, startFrame: 0, durationFrames: 30 },
        ripple: true,
      },
    ]);
    if (!rippled.ok) throw new Error(rippled.error.message);

    expect(rippled.clips.map(summary)).toEqual([
      {
        timelineStartFrame: 0,
        durationFrames: 90,
        startTick: 0,
        durationTicks: 3 * SECOND,
        reverse: true,
      },
    ]);
  });

  it("keeps the later source ticks when removing from the right of a reversed clip", async () => {
    const result = await runEdit(wholeReversed, ({ trackId, sequenceId }) => [
      {
        kind: "remove-range",
        trackIds: [trackId],
        range: { sequenceId, startFrame: 90, durationFrames: 30 },
        ripple: false,
      },
    ]);
    if (!result.ok) throw new Error(result.error.message);

    expect(result.clips.map(summary)).toEqual([
      {
        timelineStartFrame: 0,
        durationFrames: 90,
        startTick: SECOND,
        durationTicks: 3 * SECOND,
        reverse: true,
      },
    ]);
  });

  it("slices both sides from the end of the source when removing from the middle", async () => {
    const result = await runEdit(wholeReversed, ({ trackId, sequenceId }) => [
      {
        kind: "remove-range",
        trackIds: [trackId],
        range: { sequenceId, startFrame: 30, durationFrames: 30 },
        ripple: false,
      },
    ]);
    if (!result.ok) throw new Error(result.error.message);

    expect(result.clips.map(summary)).toEqual([
      {
        timelineStartFrame: 0,
        durationFrames: 30,
        startTick: 3 * SECOND,
        durationTicks: SECOND,
        reverse: true,
      },
      {
        timelineStartFrame: 60,
        durationFrames: 60,
        startTick: 0,
        durationTicks: 2 * SECOND,
        reverse: true,
      },
    ]);

    const rippled = await runEdit(middleReversed, ({ trackId, sequenceId }) => [
      {
        kind: "remove-range",
        trackIds: [trackId],
        range: { sequenceId, startFrame: 45, durationFrames: 30 },
        ripple: true,
      },
    ]);
    if (!rippled.ok) throw new Error(rippled.error.message);

    expect(rippled.clips.map(summary)).toEqual([
      {
        timelineStartFrame: 30,
        durationFrames: 15,
        startTick: 30_720,
        durationTicks: 6_144,
        reverse: true,
      },
      {
        timelineStartFrame: 45,
        durationFrames: 15,
        startTick: SECOND,
        durationTicks: 6_144,
        reverse: true,
      },
    ]);
  });

  it("matches trim-clip and split-clip at non-zero offsets and fractional tick boundaries", async () => {
    const leftRemoved = await runEdit(
      middleReversed,
      ({ trackId, sequenceId }) => [
        {
          kind: "remove-range",
          trackIds: [trackId],
          range: { sequenceId, startFrame: 20, durationFrames: 25 },
          ripple: false,
        },
      ],
    );
    if (!leftRemoved.ok) throw new Error(leftRemoved.error.message);
    expect(leftRemoved.clips.map(summary)).toEqual([
      {
        timelineStartFrame: 45,
        durationFrames: 45,
        startTick: SECOND,
        durationTicks: 18_432,
        reverse: true,
      },
    ]);

    const rightRemoved = await runEdit(
      middleReversed,
      ({ trackId, sequenceId }) => [
        {
          kind: "remove-range",
          trackIds: [trackId],
          range: { sequenceId, startFrame: 75, durationFrames: 25 },
          ripple: false,
        },
      ],
    );
    if (!rightRemoved.ok) throw new Error(rightRemoved.error.message);
    expect(rightRemoved.clips.map(summary)).toEqual([
      {
        timelineStartFrame: 30,
        durationFrames: 45,
        startTick: 18_432,
        durationTicks: 18_432,
        reverse: true,
      },
    ]);

    const oneFrameLeftRemoved = await runEdit(
      wholeReversed,
      ({ trackId, sequenceId }) => [
        {
          kind: "remove-range",
          trackIds: [trackId],
          range: { sequenceId, startFrame: 0, durationFrames: 1 },
          ripple: false,
        },
      ],
    );
    const tailRemoved = await runEdit(
      wholeReversed,
      ({ trackId, sequenceId }) => [
        {
          kind: "remove-range",
          trackIds: [trackId],
          range: { sequenceId, startFrame: 1, durationFrames: 119 },
          ripple: false,
        },
      ],
    );
    if (!oneFrameLeftRemoved.ok) throw new Error(oneFrameLeftRemoved.error.message);
    if (!tailRemoved.ok) throw new Error(tailRemoved.error.message);

    // Removing [1, 120) leaves the same left slice and removing [0, 1) leaves
    // the same right slice as splitting at frame 1, covering [0, STREAM_TICKS).
    expectExactSourceCoverage(
      [tailRemoved.clips[0]!, oneFrameLeftRemoved.clips[0]!],
      0,
      STREAM_TICKS,
    );
    expect(summary(tailRemoved.clips[0]!)).toEqual({
      timelineStartFrame: 0,
      durationFrames: 1,
      startTick: STREAM_TICKS - 409,
      durationTicks: 409,
      reverse: true,
    });
    expect(summary(oneFrameLeftRemoved.clips[0]!)).toEqual({
      timelineStartFrame: 1,
      durationFrames: 119,
      startTick: 0,
      durationTicks: STREAM_TICKS - 409,
      reverse: true,
    });
  });

  it("still slices forward clips from the start of their source", async () => {
    const leftRemoved = await runEdit(
      { ...wholeReversed, reverse: false },
      ({ trackId, sequenceId }) => [
        {
          kind: "remove-range",
          trackIds: [trackId],
          range: { sequenceId, startFrame: 0, durationFrames: 30 },
          ripple: false,
        },
      ],
    );
    const rightRemoved = await runEdit(
      { ...wholeReversed, reverse: false },
      ({ trackId, sequenceId }) => [
        {
          kind: "remove-range",
          trackIds: [trackId],
          range: { sequenceId, startFrame: 90, durationFrames: 30 },
          ripple: false,
        },
      ],
    );
    if (!leftRemoved.ok) throw new Error(leftRemoved.error.message);
    if (!rightRemoved.ok) throw new Error(rightRemoved.error.message);

    expect(leftRemoved.clips.map(summary)).toEqual([
      {
        timelineStartFrame: 30,
        durationFrames: 90,
        startTick: SECOND,
        durationTicks: 3 * SECOND,
        reverse: false,
      },
    ]);
    expect(rightRemoved.clips.map(summary)).toEqual([
      {
        timelineStartFrame: 0,
        durationFrames: 90,
        startTick: 0,
        durationTicks: 3 * SECOND,
        reverse: false,
      },
    ]);
  });
});

describe("batch-replace-range on reversed clips", () => {
  it("slices reversed neighbors from the end of their source when replacing the middle", async () => {
    const result = await runEdit(wholeReversed, ({ trackId, sequenceId }) => [
      {
        kind: "batch-replace-range",
        trackIds: [trackId],
        range: { sequenceId, startFrame: 30, durationFrames: 30 },
        ripple: false,
        placements: [
          {
            trackId,
            timelineStartFrame: 30,
            durationFrames: 30,
            source: {
              kind: "timed",
              artifactId: stream.artifactId,
              range: {
                streamId: stream.streamId,
                objectHash: stream.objectHash,
                startTick: SECOND,
                durationTicks: SECOND,
                timeBase: TIME_BASE,
              },
            },
            speed: { numerator: 1, denominator: 1 },
            reverse: false,
            audioPolicy: "preserve-pitch",
          },
        ],
      },
    ]);
    if (!result.ok) throw new Error(result.error.message);

    expect(result.clips.map(summary)).toEqual([
      {
        timelineStartFrame: 0,
        durationFrames: 30,
        startTick: 3 * SECOND,
        durationTicks: SECOND,
        reverse: true,
      },
      {
        timelineStartFrame: 30,
        durationFrames: 30,
        startTick: SECOND,
        durationTicks: SECOND,
        reverse: false,
      },
      {
        timelineStartFrame: 60,
        durationFrames: 60,
        startTick: 0,
        durationTicks: 2 * SECOND,
        reverse: true,
      },
    ]);
  });

  it("slices the surviving piece on left-edge and right-edge replacements", async () => {
    const replaceLeft = await runEdit(
      wholeReversed,
      ({ trackId, sequenceId }) => [
        {
          kind: "batch-replace-range",
          trackIds: [trackId],
          range: { sequenceId, startFrame: 0, durationFrames: 30 },
          ripple: false,
          placements: [
            {
              trackId,
              timelineStartFrame: 0,
              durationFrames: 30,
              source: {
                kind: "timed",
                artifactId: stream.artifactId,
                range: {
                  streamId: stream.streamId,
                  objectHash: stream.objectHash,
                  startTick: 0,
                  durationTicks: SECOND,
                  timeBase: TIME_BASE,
                },
              },
              speed: { numerator: 1, denominator: 1 },
              reverse: false,
              audioPolicy: "preserve-pitch",
            },
          ],
        },
      ],
    );
    const replaceRight = await runEdit(
      wholeReversed,
      ({ trackId, sequenceId }) => [
        {
          kind: "batch-replace-range",
          trackIds: [trackId],
          range: { sequenceId, startFrame: 90, durationFrames: 30 },
          ripple: false,
          placements: [
            {
              trackId,
              timelineStartFrame: 90,
              durationFrames: 30,
              source: {
                kind: "timed",
                artifactId: stream.artifactId,
                range: {
                  streamId: stream.streamId,
                  objectHash: stream.objectHash,
                  startTick: 0,
                  durationTicks: SECOND,
                  timeBase: TIME_BASE,
                },
              },
              speed: { numerator: 1, denominator: 1 },
              reverse: false,
              audioPolicy: "preserve-pitch",
            },
          ],
        },
      ],
    );
    if (!replaceLeft.ok) throw new Error(replaceLeft.error.message);
    if (!replaceRight.ok) throw new Error(replaceRight.error.message);

    expect(replaceLeft.clips.map(summary)).toEqual([
      {
        timelineStartFrame: 0,
        durationFrames: 30,
        startTick: 0,
        durationTicks: SECOND,
        reverse: false,
      },
      {
        timelineStartFrame: 30,
        durationFrames: 90,
        startTick: 0,
        durationTicks: 3 * SECOND,
        reverse: true,
      },
    ]);
    expect(replaceRight.clips.map(summary)).toEqual([
      {
        timelineStartFrame: 0,
        durationFrames: 90,
        startTick: SECOND,
        durationTicks: 3 * SECOND,
        reverse: true,
      },
      {
        timelineStartFrame: 90,
        durationFrames: 30,
        startTick: 0,
        durationTicks: SECOND,
        reverse: false,
      },
    ]);
  });
});
