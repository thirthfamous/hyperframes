import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runSocialCli } from "./cli.js";
import { uploadToFacebookReels } from "./facebook.js";
import { generateTitleAndDescription } from "./metadata.js";
import { publishVideo, retryPublish } from "./publish.js";
import { SocialStore } from "./store.js";
import { extractFrameThumbnail, type FfmpegSpawn } from "./thumbnail.js";
import type { FetchLike } from "./types.js";
import { formatYouTubeTitle, uploadToYouTube } from "./youtube.js";

describe("social publishing", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function makeTempStore() {
    const dir = mkdtempSync(join(tmpdir(), "hf-social-test-"));
    tempDirs.push(dir);
    const videoPath = join(dir, "clip.mp4");
    writeFileSync(videoPath, Buffer.from("fake-mp4-bytes"));
    return { dir, videoPath, store: new SocialStore(dir) };
  }

  describe("SocialStore", () => {
    it("manages accounts and resolves default per platform", () => {
      const { store } = makeTempStore();
      const acc1 = store.upsertAccount({
        platform: "youtube",
        name: "Channel A",
        handle: "@channelA",
        youtubeRefreshToken: "rt-1",
        isDefault: true,
      });
      const acc2 = store.upsertAccount({
        platform: "youtube",
        name: "Channel B",
        handle: "@channelB",
        youtubeRefreshToken: "rt-2",
        isDefault: true,
      });

      expect(store.resolveAccount("youtube").id).toBe(acc2.id);
      expect(store.listAccounts("youtube").find((a) => a.id === acc1.id)?.isDefault).toBe(false);
      expect(store.removeAccount(acc1.id)).toBe(true);
      expect(store.listAccounts("youtube")).toHaveLength(1);
    });
  });

  describe("YouTube uploader", () => {
    it("appends #Shorts when missing", () => {
      expect(formatYouTubeTitle("My Clip")).toBe("My Clip #Shorts");
      expect(formatYouTubeTitle("My Clip #Shorts")).toBe("My Clip #Shorts");
      expect(formatYouTubeTitle("Long Video", false)).toBe("Long Video");
    });

    it("performs OAuth refresh and resumable upload with scheduling", async () => {
      const { store, videoPath } = makeTempStore();
      const account = store.upsertAccount({
        platform: "youtube",
        name: "YT Main",
        handle: "@ytmain",
        youtubeRefreshToken: "refresh-xyz",
      });

      const calls: Array<{ url: string; method?: string; body?: unknown }> = [];
      const mockFetch: FetchLike = async (input, init) => {
        const url = String(input);
        calls.push({ url, method: init?.method, body: init?.body });

        if (url.includes("oauth2.googleapis.com/token")) {
          return new Response(JSON.stringify({ access_token: "access-123" }), { status: 200 });
        }
        if (url.includes("uploadType=resumable")) {
          return new Response(null, {
            status: 200,
            headers: { location: "https://upload.example.com/session-1" },
          });
        }
        return new Response(JSON.stringify({ id: "yt-video-999" }), { status: 200 });
      };

      const res = await uploadToYouTube({
        filePath: videoPath,
        account,
        title: "Podcast Highlight",
        description: "Great moment",
        tags: ["podcast"],
        privacyStatus: "public",
        scheduledAt: "2026-12-20T10:00:00Z",
        clientId: "cid",
        clientSecret: "csec",
        fetchFn: mockFetch,
      });

      expect(res.remoteVideoId).toBe("yt-video-999");
      const initBody = JSON.parse(String(calls[1]?.body));
      expect(initBody.snippet.title).toBe("Podcast Highlight #Shorts");
      expect(initBody.status.privacyStatus).toBe("private");
      expect(initBody.status.publishAt).toBe("2026-12-20T10:00:00.000Z");
    });
  });

  describe("Facebook Reels uploader", () => {
    it("executes 3-step Reels upload with scheduled_publish_time", async () => {
      const { store, videoPath } = makeTempStore();
      const account = store.upsertAccount({
        platform: "facebook",
        name: "FB Page",
        handle: "fbpage",
        facebookPageId: "page-123",
        facebookPageAccessToken: "fb-token",
      });

      const bodies: Array<Record<string, unknown>> = [];
      const mockFetch: FetchLike = async (input, init) => {
        const url = String(input);
        if (url.includes("/video_reels") && typeof init?.body === "string") {
          const parsed = JSON.parse(init.body) as Record<string, unknown>;
          bodies.push(parsed);
          if (parsed.upload_phase === "start") {
            return new Response(JSON.stringify({ video_id: "fb-vid-77" }), { status: 200 });
          }
          return new Response(JSON.stringify({ success: true }), { status: 200 });
        }
        return new Response(JSON.stringify({ success: true }), { status: 200 });
      };

      const res = await uploadToFacebookReels({
        filePath: videoPath,
        account,
        description: "Reel clip",
        scheduledAt: "2026-12-20T10:00:00Z",
        fetchFn: mockFetch,
      });

      expect(res.remoteVideoId).toBe("fb-vid-77");
      expect(bodies[1]?.upload_phase).toBe("finish");
      expect(bodies[1]?.video_state).toBe("SCHEDULED");
      expect(bodies[1]?.scheduled_publish_time).toBe(
        String(Math.floor(Date.parse("2026-12-20T10:00:00Z") / 1000)),
      );
    });
  });

  describe("publishVideo and retryPublish", () => {
    it("records failed upload and succeeds on retry", async () => {
      const { store, videoPath } = makeTempStore();
      store.upsertAccount({
        platform: "facebook",
        name: "FB",
        handle: "fb",
        facebookPageId: "p1",
        facebookPageAccessToken: "tok",
        defaultHashtags: "#podcast #clips",
      });

      const failingFetch: FetchLike = async () => new Response("rate limited", { status: 429 });

      await expect(
        publishVideo(
          {
            filePath: videoPath,
            platform: "facebook",
            title: "Clip 1",
            description: "Clip desc",
          },
          { store, fetchFn: failingFetch },
        ),
      ).rejects.toThrow("429");

      const history = store.listHistory();
      expect(history).toHaveLength(1);
      expect(history[0]?.status).toBe("failed");
      expect(history[0]?.description).toContain("#podcast #clips");

      const okFetch: FetchLike = async (input, init) => {
        if (String(input).includes("/video_reels") && typeof init?.body === "string") {
          const parsed = JSON.parse(init.body) as { upload_phase?: string };
          if (parsed.upload_phase === "start") {
            return new Response(JSON.stringify({ video_id: "fb-ok-1" }), { status: 200 });
          }
        }
        return new Response(JSON.stringify({ success: true }), { status: 200 });
      };

      const retried = await retryPublish(history[0]!.id, { store, fetchFn: okFetch });
      expect(retried.status).toBe("published");
      expect(retried.remoteVideoId).toBe("fb-ok-1");
    });
  });

  describe("runSocialCli", () => {
    it("supports help, accounts add/list/remove, and history", async () => {
      const { store } = makeTempStore();
      const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

      expect(await runSocialCli(["--help"], store)).toBe(0);
      expect(
        await runSocialCli(
          [
            "accounts",
            "add",
            "--platform",
            "youtube",
            "--name",
            "Main",
            "--handle",
            "@main",
            "--refresh-token",
            "rt",
          ],
          store,
        ),
      ).toBe(0);

      const added = store.listAccounts("youtube");
      expect(added).toHaveLength(1);
      expect(await runSocialCli(["accounts", "list"], store)).toBe(0);
      expect(await runSocialCli(["history"], store)).toBe(0);
      expect(
        await runSocialCli(
          ["config", "set", "--google-client-id", "cid-1", "--google-client-secret", "sec-1"],
          store,
        ),
      ).toBe(0);
      expect(store.getConfig()).toEqual({
        googleClientId: "cid-1",
        googleClientSecret: "sec-1",
      });
      expect(await runSocialCli(["config", "show"], store)).toBe(0);
      expect(await runSocialCli(["accounts", "remove", added[0]!.id], store)).toBe(0);
      expect(store.listAccounts()).toHaveLength(0);

      logSpy.mockRestore();
    });
  });

  describe("auto-thumbnail (10th frame) and auto-meta", () => {
    it("extracts 10th frame via ffmpeg and falls back to frame 0 if missing", async () => {
      const { dir, videoPath } = makeTempStore();
      const recordedArgs: string[][] = [];

      const mockFfmpeg: FfmpegSpawn = (_cmd, args) => {
        recordedArgs.push([...args]);
        const child = new EventEmitter() as ChildProcess & EventEmitter;
        Object.assign(child, { stdout: new PassThrough(), stderr: new PassThrough() });
        queueMicrotask(() => {
          if (recordedArgs.length === 2) {
            writeFileSync(join(dir, "clip.thumb.jpg"), Buffer.from("fake-jpg"));
          }
          child.emit("close", 0);
        });
        return child;
      };

      const thumb = await extractFrameThumbnail(videoPath, { spawnFn: mockFfmpeg });
      expect(thumb).toBe(join(dir, "clip.thumb.jpg"));
      expect(recordedArgs[0]).toContain("select=eq(n\\,9)");
      expect(recordedArgs).toHaveLength(2);
    });

    it("generates title and description from transcript fallback or Gemini", async () => {
      const { dir, videoPath } = makeTempStore();
      writeFileSync(
        join(dir, "transcript.json"),
        JSON.stringify({ text: "Welcome to our podcast episode about AI video workflows." }),
      );

      const fallback = await generateTitleAndDescription({ videoPath });
      expect(fallback.title).toBe("clip");
      expect(fallback.description).toContain("Welcome to our podcast");

      const geminiFetch: FetchLike = async () =>
        new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        title: "AI Video Workflows Explained",
                        description: "Learn how AI speeds up video editing.",
                        tags: ["ai", "video"],
                      }),
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200 },
        );

      const aiMeta = await generateTitleAndDescription({
        videoPath,
        geminiApiKey: "gem-key",
        fetchFn: geminiFetch,
      });
      expect(aiMeta.title).toBe("AI Video Workflows Explained");
      expect(aiMeta.tags).toEqual(["ai", "video"]);
    });

    it("auto-generates metadata and uploads 10th-frame thumbnail to YouTube", async () => {
      const { dir, videoPath, store } = makeTempStore();
      store.saveConfig({ googleClientId: "cid", googleClientSecret: "csec" });
      store.upsertAccount({
        platform: "youtube",
        name: "YT",
        handle: "@yt",
        youtubeRefreshToken: "rt",
        isDefault: true,
      });

      const thumbFile = join(dir, "clip.thumb.jpg");
      const mockFfmpeg: FfmpegSpawn = () => {
        const child = new EventEmitter() as ChildProcess & EventEmitter;
        Object.assign(child, { stdout: new PassThrough(), stderr: new PassThrough() });
        queueMicrotask(() => {
          writeFileSync(thumbFile, Buffer.from("fake-jpg"));
          child.emit("close", 0);
        });
        return child;
      };

      const calledUrls: string[] = [];
      const mockFetch: FetchLike = async (input) => {
        const url = String(input);
        calledUrls.push(url);
        if (url.includes("oauth2.googleapis.com/token")) {
          return new Response(JSON.stringify({ access_token: "acc" }), { status: 200 });
        }
        if (url.includes("uploadType=resumable")) {
          return new Response(null, { status: 200, headers: { location: "https://up.test/1" } });
        }
        if (url === "https://up.test/1") {
          return new Response(JSON.stringify({ id: "yt-123" }), { status: 200 });
        }
        return new Response(JSON.stringify({ items: [] }), { status: 200 });
      };

      const record = await publishVideo(
        {
          filePath: videoPath,
          platform: "youtube",
          autoMeta: true,
          autoThumbnail: true,
          scheduledAt: "2026-12-20T10:00:00Z",
        },
        { store, fetchFn: mockFetch, spawnFn: mockFfmpeg },
      );

      expect(record.status).toBe("published");
      expect(record.thumbnailPath).toBe(thumbFile);
      expect(calledUrls.some((u) => u.includes("thumbnails/set?videoId=yt-123"))).toBe(true);
    });
  });
});
