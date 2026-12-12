import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, describe, expect, it } from "vitest";
import type { StudioApiAdapter } from "../types.js";
import { registerSocialRoutes } from "./social.js";

describe("studio-server social routes", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function setup() {
    const dir = mkdtempSync(join(tmpdir(), "hf-studio-social-"));
    tempDirs.push(dir);
    const projectDir = join(dir, "project");
    const rendersDir = join(projectDir, "renders");
    mkdirSync(rendersDir, { recursive: true });
    const mp4Path = join(rendersDir, "clip-01.mp4");
    writeFileSync(mp4Path, Buffer.from("fake-mp4"));

    const adapter: StudioApiAdapter = {
      resolveProject: async (id) => (id === "demo" ? { id: "demo", dir: projectDir } : null),
      rendersDir: () => rendersDir,
    };

    const app = new Hono();
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.includes("/video_reels") && typeof init?.body === "string") {
        const body = JSON.parse(init.body) as { upload_phase?: string };
        if (body.upload_phase === "start") {
          return new Response(JSON.stringify({ video_id: "fb-reel-123" }), { status: 200 });
        }
      }
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    };

    registerSocialRoutes(app, adapter, {
      storeDir: join(dir, "social"),
      fetchFn: mockFetch,
    });

    return { app, mp4Path };
  }

  it("manages accounts, lists renders, uploads, and records history", async () => {
    const { app, mp4Path } = setup();

    const addRes = await app.request("/social/accounts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        platform: "facebook",
        name: "My Page",
        handle: "mypage",
        facebookPageId: "page-1",
        facebookPageAccessToken: "secret-tok",
        defaultHashtags: "#reels",
        isDefault: true,
      }),
    });
    expect(addRes.status).toBe(201);
    const added = (await addRes.json()) as { account: { id: string; hasToken: boolean } };
    expect(added.account.hasToken).toBe(true);
    expect(added.account).not.toHaveProperty("facebookPageAccessToken");

    const rendersRes = await app.request("/projects/demo/social/renders");
    expect(rendersRes.status).toBe(200);
    const renders = (await rendersRes.json()) as { files: Array<{ name: string; path: string }> };
    expect(renders.files).toHaveLength(1);
    expect(renders.files[0]?.name).toBe("clip-01.mp4");

    const uploadRes = await app.request("/projects/demo/social/upload", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        filePath: mp4Path,
        platform: "facebook",
        title: "Demo Clip",
        description: "Hello world",
        scheduledAt: "2026-12-20T10:00:00Z",
      }),
    });
    expect(uploadRes.status).toBe(200);
    const uploaded = (await uploadRes.json()) as {
      record: { status: string; remoteVideoId: string; description: string };
    };
    expect(uploaded.record.status).toBe("published");
    expect(uploaded.record.remoteVideoId).toBe("fb-reel-123");
    expect(uploaded.record.description).toContain("#reels");

    const historyRes = await app.request("/social/history");
    const history = (await historyRes.json()) as { history: unknown[] };
    expect(history.history).toHaveLength(1);
  });
});
