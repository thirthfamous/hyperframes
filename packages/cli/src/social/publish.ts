import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { uploadToFacebookReels } from "./facebook.js";
import { generateTitleAndDescription } from "./metadata.js";
import { SocialStore } from "./store.js";
import { extractFrameThumbnail, type FfmpegSpawn } from "./thumbnail.js";
import type { FetchLike, PublishRecord, SocialAccount, UploadRequest } from "./types.js";
import { uploadToYouTube } from "./youtube.js";

export interface PublishDeps {
  store?: SocialStore;
  fetchFn?: FetchLike;
  spawnFn?: FfmpegSpawn;
  clientId?: string;
  clientSecret?: string;
}

function buildDescriptionWithHashtags(description: string, defaultHashtags?: string): string {
  const base = description.trim();
  const extra = defaultHashtags?.trim();
  if (!extra) return base;
  return base ? `${base}\n\n${extra}` : extra;
}

function validateScheduleIso(scheduledAt?: string): string | undefined {
  if (!scheduledAt?.trim()) return undefined;
  const ms = Date.parse(scheduledAt.trim());
  if (!Number.isFinite(ms)) {
    throw new Error(`Invalid scheduledAt timestamp: "${scheduledAt}". Use ISO 8601 format.`);
  }
  return new Date(ms).toISOString();
}

async function executeRecordUpload(
  store: SocialStore,
  record: PublishRecord,
  account: SocialAccount,
  deps: PublishDeps,
  shortsTag = true,
): Promise<PublishRecord> {
  store.updateRecord(record.id, { status: "uploading", errorMessage: undefined });

  const config = store.getConfig();
  const clientId = deps.clientId ?? process.env.GOOGLE_CLIENT_ID ?? config.googleClientId;
  const clientSecret =
    deps.clientSecret ?? process.env.GOOGLE_CLIENT_SECRET ?? config.googleClientSecret;

  try {
    const result =
      record.platform === "youtube"
        ? await uploadToYouTube({
            filePath: record.filePath,
            account,
            title: record.title,
            description: record.description,
            tags: record.tags,
            privacyStatus: record.privacyStatus,
            scheduledAt: record.scheduledAt,
            shortsTag,
            thumbnailPath: record.thumbnailPath,
            clientId,
            clientSecret,
            fetchFn: deps.fetchFn,
          })
        : await uploadToFacebookReels({
            filePath: record.filePath,
            account,
            description: record.description,
            scheduledAt: record.scheduledAt,
            fetchFn: deps.fetchFn,
          });

    return store.updateRecord(record.id, {
      status: "published",
      remoteVideoId: result.remoteVideoId,
      publishedAt: new Date().toISOString(),
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    store.updateRecord(record.id, {
      status: "failed",
      errorMessage: message,
    });
    throw err;
  }
}

export async function publishVideo(
  request: UploadRequest,
  deps: PublishDeps = {},
): Promise<PublishRecord> {
  const filePath = resolve(request.filePath);
  if (!existsSync(filePath)) {
    throw new Error(`Video file not found: ${filePath}`);
  }

  const store = deps.store ?? new SocialStore();
  const account = store.resolveAccount(request.platform, request.accountId);
  const scheduledAt = validateScheduleIso(request.scheduledAt);
  const config = store.getConfig();

  const needsAutoMeta = request.autoMeta || !request.title?.trim();
  const generated = needsAutoMeta
    ? await generateTitleAndDescription({
        videoPath: filePath,
        geminiApiKey: config.geminiApiKey,
        fetchFn: deps.fetchFn,
      })
    : null;

  const title = request.title?.trim() || generated?.title || "Video Clip";
  const rawDescription = request.description?.trim() || generated?.description || "";
  const description = buildDescriptionWithHashtags(rawDescription, account.defaultHashtags);
  const tags = request.tags?.length ? request.tags : (generated?.tags ?? []);

  let thumbnailPath = request.thumbnailPath ? resolve(request.thumbnailPath) : undefined;
  if (!thumbnailPath && request.autoThumbnail) {
    thumbnailPath = await extractFrameThumbnail(filePath, {
      frameIndex: 9,
      spawnFn: deps.spawnFn,
    });
  }

  const record = store.createRecord({
    platform: request.platform,
    accountId: account.id,
    filePath,
    title,
    description,
    tags,
    privacyStatus: request.privacyStatus ?? "public",
    scheduledAt,
    thumbnailPath,
    status: "pending",
  });

  return executeRecordUpload(store, record, account, deps, request.shortsTag ?? true);
}

export async function retryPublish(
  recordId: string,
  deps: PublishDeps = {},
): Promise<PublishRecord> {
  const store = deps.store ?? new SocialStore();
  const record = store.getRecord(recordId);
  if (!record) {
    throw new Error(`Publish record "${recordId}" not found.`);
  }
  if (!existsSync(record.filePath)) {
    throw new Error(`Video file no longer exists: ${record.filePath}`);
  }

  const account = store.resolveAccount(record.platform, record.accountId);
  return executeRecordUpload(store, record, account, deps);
}
