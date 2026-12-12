import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";

export type FfmpegSpawn = (
  command: string,
  args: readonly string[],
  options: { stdio: ["ignore", "pipe", "pipe"] },
) => ChildProcess;

function defaultThumbnailPath(videoPath: string): string {
  const abs = resolve(videoPath);
  const base = basename(abs, extname(abs));
  return join(dirname(abs), `${base}.thumb.jpg`);
}

function runFfmpeg(args: readonly string[], spawnFn: FfmpegSpawn): Promise<void> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawnFn("ffmpeg", args, { stdio: ["ignore", "pipe", "pipe"] });
    let stderr = "";
    child.stderr?.on("data", (chunk: Buffer | string) => {
      stderr += chunk.toString();
    });
    child.on("error", (err: NodeJS.ErrnoException) => {
      if (err.code === "ENOENT") {
        rejectPromise(new Error("ffmpeg binary not found. Install ffmpeg first."));
      } else {
        rejectPromise(err);
      }
    });
    child.on("close", (code) => {
      if (code === 0) resolvePromise();
      else rejectPromise(new Error(`ffmpeg failed (code ${code}): ${stderr.trim()}`));
    });
  });
}

/**
 * Extracts a single video frame as JPEG (defaults to 10th frame, 0-indexed frame 9).
 * Falls back to the first frame if the video has fewer than 10 frames.
 */
export async function extractFrameThumbnail(
  videoPath: string,
  options: {
    outputPath?: string;
    frameIndex?: number;
    spawnFn?: FfmpegSpawn;
  } = {},
): Promise<string> {
  const absVideo = resolve(videoPath);
  if (!existsSync(absVideo)) {
    throw new Error(`Video file not found: ${absVideo}`);
  }

  const outPath = resolve(options.outputPath ?? defaultThumbnailPath(absVideo));
  const frameIndex = options.frameIndex ?? 9;
  const spawnFn = options.spawnFn ?? spawn;

  await runFfmpeg(
    [
      "-y",
      "-i",
      absVideo,
      "-vf",
      `select=eq(n\\,${frameIndex})`,
      "-vframes",
      "1",
      "-q:v",
      "2",
      outPath,
    ],
    spawnFn,
  );

  if (!existsSync(outPath) && frameIndex > 0) {
    await runFfmpeg(["-y", "-i", absVideo, "-vframes", "1", "-q:v", "2", outPath], spawnFn);
  }

  return outPath;
}
