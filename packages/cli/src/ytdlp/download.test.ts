import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildYtdlpArgs,
  checkYtdlpAvailable,
  downloadVideo,
  isValidVideoUrl,
  parseProgressLine,
  type SpawnLike,
} from "./download.js";
import { parseCliArgs, runCli } from "./cli.js";

function createMockChild() {
  const child = new EventEmitter() as ChildProcess & EventEmitter;
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  Object.assign(child, {
    stdout,
    stderr,
    kill: vi.fn(() => true),
  });
  return { child, stdout, stderr };
}

describe("ytdlp/download", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function makeTempDir() {
    const dir = mkdtempSync(join(tmpdir(), "hf-ytdlp-test-"));
    tempDirs.push(dir);
    return dir;
  }

  describe("isValidVideoUrl", () => {
    it("accepts http and https URLs", () => {
      expect(isValidVideoUrl("https://www.youtube.com/watch?v=dQw4w9WgXcQ")).toBe(true);
      expect(isValidVideoUrl("https://youtu.be/dQw4w9WgXcQ")).toBe(true);
      expect(isValidVideoUrl("http://example.com/video.mp4")).toBe(true);
    });

    it("rejects empty, malformed, and non-http(s) URLs", () => {
      expect(isValidVideoUrl("")).toBe(false);
      expect(isValidVideoUrl("   ")).toBe(false);
      expect(isValidVideoUrl("not-a-url")).toBe(false);
      expect(isValidVideoUrl("file:///tmp/video.mp4")).toBe(false);
      expect(isValidVideoUrl("javascript:alert(1)")).toBe(false);
    });
  });

  describe("parseProgressLine", () => {
    it("extracts percentage from yt-dlp download progress lines", () => {
      expect(parseProgressLine("[download]  45.2% of 12.34MiB at 1.23MiB/s ETA 00:05")).toEqual({
        percent: 45.2,
        line: "[download]  45.2% of 12.34MiB at 1.23MiB/s ETA 00:05",
      });
      expect(parseProgressLine("[download] 100% of 10.00MiB in 00:02")).toEqual({
        percent: 100,
        line: "[download] 100% of 10.00MiB in 00:02",
      });
    });

    it("returns null for non-progress lines", () => {
      expect(parseProgressLine("[youtube] Extracting URL: ...")).toBeNull();
      expect(parseProgressLine("/tmp/video.mp4")).toBeNull();
    });
  });

  describe("buildYtdlpArgs", () => {
    it("builds default mp4 args with --no-playlist", () => {
      const args = buildYtdlpArgs({
        url: "https://youtu.be/dQw4w9WgXcQ",
        outputDir: "/tmp/out",
      });

      expect(args).toContain("--no-playlist");
      expect(args).toContain("--merge-output-format");
      expect(args).toContain("mp4");
      expect(args).toContain(join("/tmp/out", "%(title).120B-%(id)s.%(ext)s"));
      expect(args[args.length - 1]).toBe("https://youtu.be/dQw4w9WgXcQ");
    });

    it("supports custom filename, maxHeight, audioOnly, and allowPlaylist", () => {
      const videoArgs = buildYtdlpArgs({
        url: "https://youtu.be/abc",
        outputDir: "/tmp/out",
        filename: "clip",
        maxHeight: 720,
        allowPlaylist: true,
      });
      expect(videoArgs).not.toContain("--no-playlist");
      expect(videoArgs).toContain(join("/tmp/out", "clip.%(ext)s"));
      expect(videoArgs.some((a) => a.includes("[height<=720]"))).toBe(true);

      const audioArgs = buildYtdlpArgs({
        url: "https://youtu.be/abc",
        outputDir: "/tmp/out",
        audioOnly: true,
      });
      expect(audioArgs).toContain("-x");
      expect(audioArgs).toContain("--audio-format");
      expect(audioArgs).toContain("m4a");
      expect(audioArgs).not.toContain("--merge-output-format");
    });
  });

  describe("checkYtdlpAvailable", () => {
    it("returns version when yt-dlp exits with 0", async () => {
      const mockSpawn: SpawnLike = () => {
        const { child, stdout } = createMockChild();
        queueMicrotask(() => {
          stdout.end("2026.12.06\n");
          child.emit("close", 0);
        });
        return child;
      };

      await expect(checkYtdlpAvailable("yt-dlp", mockSpawn)).resolves.toBe("2026.12.06");
    });

    it("throws a helpful error when binary is missing", async () => {
      const mockSpawn: SpawnLike = () => {
        const { child } = createMockChild();
        queueMicrotask(() => {
          const err = Object.assign(new Error("spawn yt-dlp ENOENT"), { code: "ENOENT" });
          child.emit("error", err);
        });
        return child;
      };

      await expect(checkYtdlpAvailable("yt-dlp", mockSpawn)).rejects.toThrow(
        "yt-dlp binary not found",
      );
    });
  });

  describe("downloadVideo", () => {
    it("rejects invalid URLs without spawning", async () => {
      const mockSpawn = vi.fn() as unknown as SpawnLike;
      await expect(downloadVideo({ url: "not-a-url" }, mockSpawn)).rejects.toThrow(
        "Invalid video URL",
      );
      expect(mockSpawn).not.toHaveBeenCalled();
    });

    it("rejects immediately when AbortSignal is already aborted", async () => {
      const controller = new AbortController();
      controller.abort();
      const mockSpawn = vi.fn() as unknown as SpawnLike;

      await expect(
        downloadVideo(
          { url: "https://youtu.be/dQw4w9WgXcQ", signal: controller.signal },
          mockSpawn,
        ),
      ).rejects.toThrow("aborted");
      expect(mockSpawn).not.toHaveBeenCalled();
    });

    it("creates outputDir, reports progress, and returns downloaded filePath", async () => {
      const base = makeTempDir();
      const nestedOut = join(base, "nested");
      const expectedFile = join(nestedOut, "demo.mp4");
      const progressEvents: number[] = [];

      const mockSpawn: SpawnLike = () => {
        const { child, stdout } = createMockChild();
        queueMicrotask(() => {
          stdout.write("[youtube] Extracting URL\n");
          stdout.write("[download]  50.0% of 5.00MiB at 2.50MiB/s ETA 00:01\n");
          stdout.write("[download] 100.0% of 5.00MiB in 00:02\n");
          stdout.end(`${expectedFile}\n`);
          child.emit("close", 0);
        });
        return child;
      };

      const result = await downloadVideo(
        {
          url: "https://youtu.be/dQw4w9WgXcQ",
          outputDir: nestedOut,
          filename: "demo",
          onProgress: (p) => progressEvents.push(p.percent),
        },
        mockSpawn,
      );

      expect(existsSync(nestedOut)).toBe(true);
      expect(progressEvents).toEqual([50, 100]);
      expect(result).toEqual({ filePath: expectedFile, exitCode: 0 });
    });

    it("surfaces stderr when yt-dlp exits with non-zero code", async () => {
      const outDir = makeTempDir();
      const mockSpawn: SpawnLike = () => {
        const { child, stderr } = createMockChild();
        queueMicrotask(() => {
          stderr.end("ERROR: Video unavailable\n");
          child.emit("close", 1);
        });
        return child;
      };

      await expect(
        downloadVideo({ url: "https://youtu.be/invalid", outputDir: outDir }, mockSpawn),
      ).rejects.toThrow("ERROR: Video unavailable");
    });

    it("kills child process when aborted mid-download", async () => {
      const outDir = makeTempDir();
      const controller = new AbortController();
      const { child } = createMockChild();

      const mockSpawn: SpawnLike = () => child;

      const promise = downloadVideo(
        { url: "https://youtu.be/dQw4w9WgXcQ", outputDir: outDir, signal: controller.signal },
        mockSpawn,
      );

      controller.abort();
      await expect(promise).rejects.toThrow("aborted");
      expect(child.kill).toHaveBeenCalledWith("SIGTERM");
    });

    it.skipIf(!process.env.YTDLP_TEST_URL)(
      "downloads a real video when YTDLP_TEST_URL is provided",
      async () => {
        const outDir = makeTempDir();
        const result = await downloadVideo({
          url: process.env.YTDLP_TEST_URL!,
          outputDir: outDir,
          filename: "integration-sample",
          maxHeight: 360,
        });

        expect(result.exitCode).toBe(0);
        expect(existsSync(result.filePath)).toBe(true);
      },
      120_000,
    );
  });

  describe("parseCliArgs", () => {
    it("parses positional URL and flags", () => {
      const parsed = parseCliArgs([
        "https://youtu.be/dQw4w9WgXcQ",
        "-o",
        "/tmp/out",
        "-n",
        "demo",
        "--max-height",
        "720",
        "--audio-only",
      ]);

      expect(parsed).toEqual({
        help: false,
        url: "https://youtu.be/dQw4w9WgXcQ",
        outputDir: "/tmp/out",
        filename: "demo",
        maxHeight: 720,
        audioOnly: true,
        allowPlaylist: false,
      });
    });

    it("returns 0 for --help and 1 when url is missing", async () => {
      await expect(runCli(["--help"])).resolves.toBe(0);
      await expect(runCli([])).resolves.toBe(1);
    });
  });
});
