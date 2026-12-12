import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";

export interface DownloadVideoOptions {
  /** Video URL (e.g. YouTube, Vimeo, etc.) */
  url: string;
  /** Output directory. Defaults to current working directory. */
  outputDir?: string;
  /** Output filename without extension (or with %(ext)s). Defaults to "%(title).120B-%(id)s.%(ext)s". */
  filename?: string;
  /** Download audio only (m4a/mp3 via yt-dlp -x). */
  audioOnly?: boolean;
  /** Maximum video height (e.g. 1080, 720). */
  maxHeight?: number;
  /** Allow downloading playlists when URL points to one. Defaults to false. */
  allowPlaylist?: boolean;
  /** Custom yt-dlp binary path. Defaults to "yt-dlp". */
  binary?: string;
  /** AbortSignal to cancel the download. */
  signal?: AbortSignal;
  /** Progress callback receiving percentage (0-100) and raw line. */
  onProgress?: (progress: DownloadProgress) => void;
}

export interface DownloadProgress {
  percent: number;
  line: string;
}

export interface DownloadVideoResult {
  filePath: string;
  exitCode: number;
}

export type SpawnLike = (
  command: string,
  args: readonly string[],
  options: { stdio: ["ignore", "pipe", "pipe"] },
) => ChildProcess;

/**
 * Validates that the input is a well-formed HTTP or HTTPS URL.
 */
export function isValidVideoUrl(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Parses a yt-dlp progress line (e.g. "[download]  45.2% of 12.34MiB at ...").
 */
export function parseProgressLine(line: string): DownloadProgress | null {
  const match = /\[download\]\s+(\d+(?:\.\d+)?)%/.exec(line);
  if (!match?.[1]) return null;
  const percent = Number.parseFloat(match[1]);
  if (!Number.isFinite(percent)) return null;
  return { percent, line: line.trim() };
}

/**
 * Builds deterministic yt-dlp CLI arguments without shell interpolation.
 */
export function buildYtdlpArgs(options: DownloadVideoOptions): string[] {
  const outputDir = resolve(options.outputDir ?? process.cwd());
  const templateName = options.filename?.trim()
    ? options.filename.includes("%(")
      ? options.filename.trim()
      : `${options.filename.trim()}.%(ext)s`
    : "%(title).120B-%(id)s.%(ext)s";

  const outputTemplate = join(outputDir, templateName);
  const args: string[] = [
    "--newline",
    "--no-warnings",
    "--print",
    "after_move:filepath",
    "-o",
    outputTemplate,
  ];

  if (!options.allowPlaylist) {
    args.push("--no-playlist");
  }

  if (options.audioOnly) {
    args.push("-x", "--audio-format", "m4a");
  } else {
    const heightFilter = options.maxHeight ? `[height<=${options.maxHeight}]` : "";
    args.push(
      "-f",
      `bestvideo${heightFilter}[ext=mp4]+bestaudio[ext=m4a]/best${heightFilter}[ext=mp4]/best${heightFilter}`,
      "--merge-output-format",
      "mp4",
    );
  }

  args.push(options.url.trim());
  return args;
}

/**
 * Checks whether yt-dlp is installed and returns its version string.
 */
export async function checkYtdlpAvailable(
  binary = "yt-dlp",
  spawnFn: SpawnLike = spawn,
): Promise<string> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawnFn(binary, ["--version"], { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";

    child.stdout?.on("data", (chunk: Buffer | string) => {
      stdout += chunk.toString();
    });
    child.stderr?.on("data", (chunk: Buffer | string) => {
      stderr += chunk.toString();
    });

    child.on("error", (err: NodeJS.ErrnoException) => {
      if (err.code === "ENOENT") {
        rejectPromise(new Error(`yt-dlp binary not found (${binary}). Install yt-dlp first.`));
      } else {
        rejectPromise(err);
      }
    });

    child.on("close", (code) => {
      if (code === 0) {
        resolvePromise(stdout.trim());
      } else {
        rejectPromise(new Error(`yt-dlp --version failed (code ${code}): ${stderr.trim()}`));
      }
    });
  });
}

/**
 * Downloads a video using yt-dlp and returns the final file path.
 */
export async function downloadVideo(
  options: DownloadVideoOptions,
  spawnFn: SpawnLike = spawn,
): Promise<DownloadVideoResult> {
  if (!isValidVideoUrl(options.url)) {
    throw new Error(`Invalid video URL: "${options.url}". Expected http:// or https:// URL.`);
  }

  if (options.signal?.aborted) {
    throw new Error("Download aborted before starting.");
  }

  const outputDir = resolve(options.outputDir ?? process.cwd());
  if (!existsSync(outputDir)) {
    mkdirSync(outputDir, { recursive: true });
  }

  const binary = options.binary ?? "yt-dlp";
  const args = buildYtdlpArgs({ ...options, outputDir });

  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawnFn(binary, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdoutBuffer = "";
    let stderrBuffer = "";
    let settled = false;
    const printedPaths: string[] = [];

    const finishError = (err: Error) => {
      if (settled) return;
      settled = true;
      options.signal?.removeEventListener("abort", onAbort);
      rejectPromise(err);
    };

    const onAbort = () => {
      child.kill("SIGTERM");
      finishError(new Error("Video download aborted."));
    };

    options.signal?.addEventListener("abort", onAbort, { once: true });

    const handleLine = (line: string) => {
      const progress = parseProgressLine(line);
      if (progress) {
        options.onProgress?.(progress);
        return;
      }
      const trimmed = line.trim();
      if (trimmed && !trimmed.startsWith("[")) {
        printedPaths.push(trimmed);
      }
    };

    child.stdout?.on("data", (chunk: Buffer | string) => {
      stdoutBuffer += chunk.toString();
      const lines = stdoutBuffer.split(/\r?\n/);
      stdoutBuffer = lines.pop() ?? "";
      for (const line of lines) {
        handleLine(line);
      }
    });

    child.stderr?.on("data", (chunk: Buffer | string) => {
      stderrBuffer += chunk.toString();
    });

    child.on("error", (err: NodeJS.ErrnoException) => {
      if (err.code === "ENOENT") {
        finishError(new Error(`yt-dlp binary not found (${binary}). Install yt-dlp first.`));
      } else {
        finishError(err);
      }
    });

    child.on("close", (code) => {
      if (settled) return;
      if (stdoutBuffer.trim()) {
        handleLine(stdoutBuffer);
      }
      options.signal?.removeEventListener("abort", onAbort);

      if (code !== 0) {
        const detail = stderrBuffer.trim() || `exit code ${code ?? "unknown"}`;
        finishError(new Error(`yt-dlp failed: ${detail}`));
        return;
      }

      const filePath = printedPaths[printedPaths.length - 1];
      if (!filePath) {
        finishError(new Error("yt-dlp finished without reporting an output file path."));
        return;
      }

      settled = true;
      resolvePromise({ filePath, exitCode: 0 });
    });
  });
}
