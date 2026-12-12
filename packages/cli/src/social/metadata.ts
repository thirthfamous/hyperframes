import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";
import type { FetchLike } from "./types.js";

export interface GeneratedMetadata {
  title: string;
  description: string;
  tags: string[];
}

function readJsonSafe(filePath: string): Record<string, unknown> | null {
  if (!existsSync(filePath)) return null;
  try {
    return JSON.parse(readFileSync(filePath, "utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function humanizeFilename(videoPath: string): string {
  const raw = basename(videoPath, extname(videoPath));
  return raw.replace(/[-_]+/g, " ").replace(/\s+/g, " ").trim();
}

function extractTranscriptExcerpt(dir: string): string {
  for (const candidate of [join(dir, "transcript.json"), join(dir, "..", "transcript.json")]) {
    const data = readJsonSafe(candidate);
    if (!data) continue;
    if (typeof data.text === "string" && data.text.trim()) {
      return data.text.trim().slice(0, 1500);
    }
    if (Array.isArray(data.words)) {
      const joined = data.words
        .map((w) => (typeof w === "object" && w && "text" in w ? String(w.text) : ""))
        .join(" ")
        .trim();
      if (joined) return joined.slice(0, 1500);
    }
  }
  return "";
}

function extractProjectName(dir: string): string {
  for (const candidate of [join(dir, "meta.json"), join(dir, "..", "meta.json")]) {
    const data = readJsonSafe(candidate);
    if (data && typeof data.title === "string" && data.title.trim()) {
      return data.title.trim();
    }
    if (data && typeof data.name === "string" && data.name.trim()) {
      return data.name.trim();
    }
  }
  return "";
}

function fallbackMetadata(
  videoPath: string,
  transcript: string,
  projectName: string,
): GeneratedMetadata {
  const baseTitle = projectName || humanizeFilename(videoPath) || "Video Clip";
  const title = baseTitle.slice(0, 90);
  const snippet = transcript ? transcript.slice(0, 220) : `Watch ${baseTitle}`;
  return {
    title,
    description: snippet,
    tags: ["shorts", "video", "clips"],
  };
}

/**
 * Generates catchy title, description, and tags using Gemini if configured,
 * or falls back to local project metadata / transcript / filename.
 */
export async function generateTitleAndDescription(params: {
  videoPath: string;
  geminiApiKey?: string;
  fetchFn?: FetchLike;
}): Promise<GeneratedMetadata> {
  const absVideo = resolve(params.videoPath);
  const dir = dirname(absVideo);
  const transcript = extractTranscriptExcerpt(dir);
  const projectName = extractProjectName(dir);
  const fallback = fallbackMetadata(absVideo, transcript, projectName);

  const apiKey = params.geminiApiKey?.trim() || process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return fallback;

  const fetchFn = params.fetchFn ?? fetch;
  const prompt = [
    "Generate a short, engaging social video title (max 85 chars), description (2-3 sentences), and 3-5 lowercase tags as JSON.",
    'Return ONLY valid JSON: {"title":"...","description":"...","tags":["..."]}',
    `Filename: ${basename(absVideo)}`,
    projectName ? `Project: ${projectName}` : "",
    transcript ? `Transcript excerpt: ${transcript}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  try {
    const res = await fetchFn(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { responseMimeType: "application/json" },
        }),
      },
    );
    if (!res.ok) return fallback;
    const json = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const rawText = json.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!rawText) return fallback;
    const parsed = JSON.parse(rawText) as Partial<GeneratedMetadata>;
    if (!parsed.title?.trim()) return fallback;
    return {
      title: parsed.title.trim().slice(0, 95),
      description: parsed.description?.trim() || fallback.description,
      tags: Array.isArray(parsed.tags) ? parsed.tags.map(String).slice(0, 8) : fallback.tags,
    };
  } catch {
    return fallback;
  }
}
