import { randomUUID } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import type { Hono } from "hono";
import type { StudioApiAdapter } from "../types.js";

type SocialPlatform = "youtube" | "facebook";
type PublishStatus = "pending" | "uploading" | "published" | "failed";
type PrivacyStatus = "public" | "private" | "unlisted";

interface SocialAccountRecord {
  id: string;
  name: string;
  handle: string;
  platform: SocialPlatform;
  isDefault?: boolean;
  youtubeChannelId?: string;
  youtubeRefreshToken?: string;
  facebookPageId?: string;
  facebookPageAccessToken?: string;
  defaultHashtags?: string;
  createdAt: string;
}

interface SocialConfigRecord {
  googleClientId?: string;
  googleClientSecret?: string;
}

interface SocialPublishRecord {
  id: string;
  platform: SocialPlatform;
  accountId: string;
  filePath: string;
  title: string;
  description: string;
  tags: string[];
  privacyStatus: PrivacyStatus;
  scheduledAt?: string;
  status: PublishStatus;
  remoteVideoId?: string;
  errorMessage?: string;
  createdAt: string;
  updatedAt: string;
  publishedAt?: string;
}

interface SocialRouteDeps {
  storeDir?: string;
  fetchFn?: typeof fetch;
}

const DEFAULT_WORKSPACE_SOCIAL = "/mnt/hdd2/hyperframes-workspace/.social";

function resolveStoreDir(customDir?: string): string {
  if (customDir) return resolve(customDir);
  if (process.env.HYPERFRAMES_SOCIAL_DIR) return resolve(process.env.HYPERFRAMES_SOCIAL_DIR);
  if (existsSync("/mnt/hdd2/hyperframes-workspace")) return DEFAULT_WORKSPACE_SOCIAL;
  return join(homedir(), ".hyperframes", "social");
}

function readJson<T>(filePath: string, fallback: T): T {
  if (!existsSync(filePath)) return fallback;
  const raw = readFileSync(filePath, "utf8").trim();
  return raw ? (JSON.parse(raw) as T) : fallback;
}

function writeJson(filePath: string, data: unknown, restricted = false): void {
  writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
  if (restricted) {
    try {
      chmodSync(filePath, 0o600);
    } catch {
      // Ignore chmod errors on filesystems without POSIX permissions.
    }
  }
}

function maskAccount(acc: SocialAccountRecord) {
  return {
    id: acc.id,
    name: acc.name,
    handle: acc.handle,
    platform: acc.platform,
    isDefault: Boolean(acc.isDefault),
    youtubeChannelId: acc.youtubeChannelId,
    facebookPageId: acc.facebookPageId,
    defaultHashtags: acc.defaultHashtags,
    hasToken: Boolean(acc.youtubeRefreshToken || acc.facebookPageAccessToken),
    createdAt: acc.createdAt,
  };
}

async function fetchYouTubeAccessToken(
  refreshToken: string,
  config: SocialConfigRecord,
  fetchFn: typeof fetch,
): Promise<string> {
  const clientId = process.env.GOOGLE_CLIENT_ID ?? config.googleClientId ?? "";
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET ?? config.googleClientSecret ?? "";
  if (!clientId || !clientSecret) {
    throw new Error(
      "Google OAuth Client ID and Secret are required (configure in Social settings).",
    );
  }

  const tokenRes = await fetchFn("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: "refresh_token",
    }).toString(),
  });
  if (!tokenRes.ok) {
    throw new Error(`YouTube OAuth failed (${tokenRes.status}): ${await tokenRes.text()}`);
  }
  const { access_token: accessToken } = (await tokenRes.json()) as { access_token?: string };
  if (!accessToken) throw new Error("YouTube OAuth did not return access_token.");
  return accessToken;
}

async function uploadYouTube(params: {
  filePath: string;
  account: SocialAccountRecord;
  config: SocialConfigRecord;
  title: string;
  description: string;
  tags: string[];
  privacyStatus: PrivacyStatus;
  scheduledAt?: string;
  fetchFn: typeof fetch;
}): Promise<string> {
  const refreshToken = params.account.youtubeRefreshToken;
  if (!refreshToken) throw new Error("YouTube refresh token missing for this account.");

  const accessToken = await fetchYouTubeAccessToken(refreshToken, params.config, params.fetchFn);
  const fileSize = statSync(params.filePath).size;
  const title = params.title.includes("#Shorts") ? params.title : `${params.title} #Shorts`;
  const statusPayload: Record<string, unknown> = {
    privacyStatus: params.scheduledAt ? "private" : params.privacyStatus,
    selfDeclaredMadeForKids: false,
    ...(params.scheduledAt ? { publishAt: new Date(params.scheduledAt).toISOString() } : {}),
  };

  const initRes = await params.fetchFn(
    "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json; charset=UTF-8",
        "X-Upload-Content-Length": String(fileSize),
        "X-Upload-Content-Type": "video/mp4",
      },
      body: JSON.stringify({
        snippet: {
          title,
          description: params.description,
          tags: params.tags,
          categoryId: "22",
        },
        status: statusPayload,
      }),
    },
  );
  if (!initRes.ok) {
    throw new Error(`YouTube upload init failed (${initRes.status}): ${await initRes.text()}`);
  }
  const uploadUrl = initRes.headers.get("location");
  if (!uploadUrl) throw new Error("YouTube upload init missing Location header.");

  const putRes = await params.fetchFn(uploadUrl, {
    method: "PUT",
    headers: { "Content-Type": "video/mp4", "Content-Length": String(fileSize) },
    body: readFileSync(params.filePath),
  });
  if (!putRes.ok) {
    throw new Error(`YouTube binary upload failed (${putRes.status}): ${await putRes.text()}`);
  }
  const uploaded = (await putRes.json()) as { id?: string };
  if (!uploaded.id) throw new Error("YouTube upload did not return video ID.");
  return uploaded.id;
}

async function uploadFacebook(params: {
  filePath: string;
  account: SocialAccountRecord;
  description: string;
  scheduledAt?: string;
  fetchFn: typeof fetch;
}): Promise<string> {
  const pageId = params.account.facebookPageId;
  const accessToken = params.account.facebookPageAccessToken;
  if (!pageId || !accessToken) {
    throw new Error("Facebook Page ID or access token missing for this account.");
  }

  const startRes = await params.fetchFn(`https://graph.facebook.com/v25.0/${pageId}/video_reels`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ upload_phase: "start", access_token: accessToken }),
  });
  if (!startRes.ok) {
    throw new Error(`Facebook Reels start failed (${startRes.status}): ${await startRes.text()}`);
  }
  const { video_id: videoId } = (await startRes.json()) as { video_id?: string };
  if (!videoId) throw new Error("Facebook Reels start missing video_id.");

  const fileSize = statSync(params.filePath).size;
  const binRes = await params.fetchFn(
    `https://rupload.facebook.com/video-upload/v25.0/${videoId}`,
    {
      method: "POST",
      headers: {
        Authorization: `OAuth ${accessToken}`,
        offset: "0",
        file_size: String(fileSize),
        "Content-Type": "application/octet-stream",
      },
      body: readFileSync(params.filePath),
    },
  );
  if (!binRes.ok) {
    throw new Error(`Facebook binary upload failed (${binRes.status}): ${await binRes.text()}`);
  }

  const finishPayload: Record<string, string> = {
    access_token: accessToken,
    video_id: videoId,
    upload_phase: "finish",
    video_state: params.scheduledAt ? "SCHEDULED" : "PUBLISHED",
    description: params.description,
  };
  if (params.scheduledAt) {
    finishPayload.scheduled_publish_time = String(
      Math.floor(new Date(params.scheduledAt).getTime() / 1000),
    );
  }

  const finishRes = await params.fetchFn(`https://graph.facebook.com/v25.0/${pageId}/video_reels`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(finishPayload),
  });
  if (!finishRes.ok) {
    throw new Error(
      `Facebook Reels finish failed (${finishRes.status}): ${await finishRes.text()}`,
    );
  }
  return videoId;
}

function buildInitialPublishRecord(
  filePath: string,
  account: SocialAccountRecord,
  platform: SocialPlatform,
  title: string,
  rawDescription?: string,
  tags?: string[],
  privacyStatus?: PrivacyStatus,
  scheduledAt?: string,
): SocialPublishRecord {
  const now = new Date().toISOString();
  const baseDesc = (rawDescription ?? "").trim();
  const extraTags = account.defaultHashtags?.trim();
  const description = extraTags ? (baseDesc ? `${baseDesc}\n\n${extraTags}` : extraTags) : baseDesc;

  return {
    id: randomUUID(),
    platform,
    accountId: account.id,
    filePath,
    title: title.trim(),
    description,
    tags: tags ?? [],
    privacyStatus: privacyStatus ?? "public",
    scheduledAt: scheduledAt?.trim() ? new Date(scheduledAt).toISOString() : undefined,
    status: "pending",
    createdAt: now,
    updatedAt: now,
  };
}

export function registerSocialRoutes(
  api: Hono,
  adapter: StudioApiAdapter,
  deps: SocialRouteDeps = {},
): void {
  const dir = resolveStoreDir(deps.storeDir);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  const accountsPath = join(dir, "accounts.json");
  const historyPath = join(dir, "history.json");
  const configPath = join(dir, "config.json");
  const fetchFn = deps.fetchFn ?? fetch;

  api.get("/social/accounts", (c) => {
    const accounts = readJson<SocialAccountRecord[]>(accountsPath, []);
    return c.json({ accounts: accounts.map(maskAccount) });
  });

  api.post("/social/accounts", async (c) => {
    const body = (await c.req.json()) as Partial<SocialAccountRecord>;
    if (!body.platform || !body.name || !body.handle) {
      return c.json({ error: "platform, name, and handle are required" }, 400);
    }
    const accounts = readJson<SocialAccountRecord[]>(accountsPath, []);
    if (body.isDefault) {
      for (const acc of accounts) {
        if (acc.platform === body.platform) acc.isDefault = false;
      }
    }
    const record: SocialAccountRecord = {
      id: body.id?.trim() || randomUUID(),
      platform: body.platform,
      name: body.name.trim(),
      handle: body.handle.trim(),
      isDefault: Boolean(body.isDefault),
      youtubeChannelId: body.youtubeChannelId,
      youtubeRefreshToken: body.youtubeRefreshToken,
      facebookPageId: body.facebookPageId,
      facebookPageAccessToken: body.facebookPageAccessToken,
      defaultHashtags: body.defaultHashtags,
      createdAt: new Date().toISOString(),
    };
    const idx = accounts.findIndex((a) => a.id === record.id);
    if (idx >= 0) accounts[idx] = record;
    else accounts.push(record);
    writeJson(accountsPath, accounts, true);
    return c.json({ account: maskAccount(record) }, 201);
  });

  api.delete("/social/accounts/:accountId", (c) => {
    const id = c.req.param("accountId");
    const accounts = readJson<SocialAccountRecord[]>(accountsPath, []);
    const next = accounts.filter((a) => a.id !== id);
    if (next.length === accounts.length) return c.json({ error: "Account not found" }, 404);
    writeJson(accountsPath, next, true);
    return c.json({ ok: true });
  });

  api.get("/social/config", (c) => {
    const cfg = readJson<SocialConfigRecord>(configPath, {});
    return c.json({
      hasGoogleClientId: Boolean(cfg.googleClientId || process.env.GOOGLE_CLIENT_ID),
      hasGoogleClientSecret: Boolean(cfg.googleClientSecret || process.env.GOOGLE_CLIENT_SECRET),
    });
  });

  api.post("/social/config", async (c) => {
    const body = (await c.req.json()) as SocialConfigRecord;
    const prev = readJson<SocialConfigRecord>(configPath, {});
    const next: SocialConfigRecord = {
      ...prev,
      ...(body.googleClientId ? { googleClientId: body.googleClientId.trim() } : {}),
      ...(body.googleClientSecret ? { googleClientSecret: body.googleClientSecret.trim() } : {}),
    };
    writeJson(configPath, next, true);
    return c.json({ ok: true });
  });

  api.get("/social/history", (c) => {
    const history = readJson<SocialPublishRecord[]>(historyPath, []);
    history.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return c.json({ history });
  });

  api.get("/projects/:id/social/renders", async (c) => {
    const project = await adapter.resolveProject(c.req.param("id"));
    if (!project) return c.json({ error: "Project not found" }, 404);

    const candidateDirs = [
      adapter.rendersDir ? adapter.rendersDir(project) : join(project.dir, "renders"),
      join(project.dir, "out"),
      project.dir,
    ];
    const seen = new Set<string>();
    const files: Array<{ name: string; path: string; size: number }> = [];

    for (const d of candidateDirs) {
      if (!existsSync(d)) continue;
      for (const entry of readdirSync(d, { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.toLowerCase().endsWith(".mp4")) continue;
        const full = resolve(join(d, entry.name));
        if (seen.has(full)) continue;
        seen.add(full);
        files.push({ name: basename(full), path: full, size: statSync(full).size });
      }
    }
    return c.json({ files });
  });

  async function runRecordUpload(record: SocialPublishRecord): Promise<SocialPublishRecord> {
    const accounts = readJson<SocialAccountRecord[]>(accountsPath, []);
    const account = accounts.find((a) => a.id === record.accountId);
    if (!account) throw new Error(`Account "${record.accountId}" not found.`);
    const config = readJson<SocialConfigRecord>(configPath, {});

    const history = readJson<SocialPublishRecord[]>(historyPath, []);
    const update = (patch: Partial<SocialPublishRecord>) => {
      const updated = { ...record, ...patch, updatedAt: new Date().toISOString() };
      const idx = history.findIndex((h) => h.id === updated.id);
      if (idx >= 0) history[idx] = updated;
      else history.push(updated);
      writeJson(historyPath, history);
      record = updated;
      return updated;
    };

    update({ status: "uploading", errorMessage: undefined });
    try {
      const remoteVideoId =
        record.platform === "youtube"
          ? await uploadYouTube({
              filePath: record.filePath,
              account,
              config,
              title: record.title,
              description: record.description,
              tags: record.tags,
              privacyStatus: record.privacyStatus,
              scheduledAt: record.scheduledAt,
              fetchFn,
            })
          : await uploadFacebook({
              filePath: record.filePath,
              account,
              description: record.description,
              scheduledAt: record.scheduledAt,
              fetchFn,
            });
      return update({
        status: "published",
        remoteVideoId,
        publishedAt: new Date().toISOString(),
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      update({ status: "failed", errorMessage: msg });
      throw err;
    }
  }

  // fallow-ignore-next-line complexity
  api.post("/projects/:id/social/upload", async (c) => {
    const project = await adapter.resolveProject(c.req.param("id"));
    if (!project) return c.json({ error: "Project not found" }, 404);

    const body = (await c.req.json()) as {
      filePath?: string;
      platform?: SocialPlatform;
      accountId?: string;
      title?: string;
      description?: string;
      tags?: string[];
      privacyStatus?: PrivacyStatus;
      scheduledAt?: string;
    };

    if (!body.filePath || !body.platform || !body.title) {
      return c.json({ error: "filePath, platform, and title are required" }, 400);
    }
    const resolvedFile = resolve(body.filePath);
    if (!existsSync(resolvedFile)) {
      return c.json({ error: `Video file not found: ${resolvedFile}` }, 404);
    }

    const accounts = readJson<SocialAccountRecord[]>(accountsPath, []);
    const platformAccounts = accounts.filter((a) => a.platform === body.platform);
    const account = body.accountId
      ? platformAccounts.find((a) => a.id === body.accountId)
      : (platformAccounts.find((a) => a.isDefault) ?? platformAccounts[0]);
    if (!account) {
      return c.json({ error: `No ${body.platform} account configured` }, 400);
    }

    const record = buildInitialPublishRecord(
      resolvedFile,
      account,
      body.platform,
      body.title,
      body.description,
      body.tags,
      body.privacyStatus,
      body.scheduledAt,
    );

    try {
      const done = await runRecordUpload(record);
      return c.json({ record: done }, 200);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      return c.json({ error: msg, record }, 502);
    }
  });

  api.post("/social/retry/:recordId", async (c) => {
    const id = c.req.param("recordId");
    const history = readJson<SocialPublishRecord[]>(historyPath, []);
    const record = history.find((h) => h.id === id);
    if (!record) return c.json({ error: "Record not found" }, 404);
    if (!existsSync(record.filePath)) return c.json({ error: "Video file missing" }, 404);

    try {
      const done = await runRecordUpload(record);
      return c.json({ record: done }, 200);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      return c.json({ error: msg }, 502);
    }
  });
}
