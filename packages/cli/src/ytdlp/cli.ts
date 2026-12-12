#!/usr/bin/env bun
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { checkYtdlpAvailable, downloadVideo } from "./download.js";

export interface ParsedYtdlpCliArgs {
  help: boolean;
  url: string;
  outputDir: string;
  filename?: string;
  maxHeight?: number;
  audioOnly: boolean;
  allowPlaylist: boolean;
}

export function parseCliArgs(argv: string[]): ParsedYtdlpCliArgs {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      out: { type: "string", short: "o" },
      filename: { type: "string", short: "n" },
      "max-height": { type: "string" },
      "audio-only": { type: "boolean", default: false },
      playlist: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });

  const rawHeight = values["max-height"];
  const maxHeight = rawHeight ? Number.parseInt(rawHeight, 10) : undefined;

  return {
    help: values.help,
    url: positionals[0] ?? "",
    outputDir: values.out ?? process.cwd(),
    filename: values.filename,
    maxHeight: Number.isFinite(maxHeight) ? maxHeight : undefined,
    audioOnly: values["audio-only"],
    allowPlaylist: values.playlist,
  };
}

function printUsage() {
  console.log(
    [
      "Usage: bun packages/cli/src/ytdlp/cli.ts <url> [options]",
      "",
      "Options:",
      "  -o, --out <dir>         Output directory (default: current directory)",
      "  -n, --filename <name>   Output filename without extension",
      "  --max-height <px>       Max video height (e.g. 1080, 720)",
      "  --audio-only            Download audio only (m4a)",
      "  --playlist              Allow playlist downloads",
    ].join("\n"),
  );
}

export async function runCli(argv: string[]): Promise<number> {
  const parsed = parseCliArgs(argv);
  if (parsed.help || !parsed.url) {
    printUsage();
    return parsed.help ? 0 : 1;
  }

  const version = await checkYtdlpAvailable();
  console.log(`Using yt-dlp ${version}`);
  console.log(`Downloading to ${resolve(parsed.outputDir)}...`);

  let lastPercent = -1;
  const result = await downloadVideo({
    url: parsed.url,
    outputDir: parsed.outputDir,
    filename: parsed.filename,
    maxHeight: parsed.maxHeight,
    audioOnly: parsed.audioOnly,
    allowPlaylist: parsed.allowPlaylist,
    onProgress: ({ percent }) => {
      const rounded = Math.floor(percent);
      if (rounded !== lastPercent && rounded % 10 === 0) {
        lastPercent = rounded;
        console.log(`Progress: ${percent.toFixed(1)}%`);
      }
    },
  });

  console.log(`Saved: ${result.filePath}`);
  return 0;
}

const isEntrypoint =
  typeof process.argv[1] === "string" && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isEntrypoint) {
  const code = await runCli(process.argv.slice(2));
  if (code !== 0) {
    throw new Error(`yt-dlp CLI exited with status ${code}`);
  }
}
