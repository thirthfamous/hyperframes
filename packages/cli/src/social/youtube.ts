import { readFileSync, statSync } from "node:fs";
import type { FetchLike, PlatformUploadResult, PrivacyStatus, SocialAccount } from "./types.js";

const OAUTH_TOKEN_URL = "https://oauth2.googleapis.com/token";
const YOUTUBE_RESUMABLE_UPLOAD_URL =
  "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status";

export interface YouTubeUploadParams {
  filePath: string;
  account: SocialAccount;
  title: string;
  description: string;
  tags: string[];
  privacyStatus: PrivacyStatus;
  scheduledAt?: string;
  shortsTag?: boolean;
  thumbnailPath?: string;
  clientId?: string;
  clientSecret?: string;
  fetchFn?: FetchLike;
}

export function formatYouTubeTitle(title: string, shortsTag = true): string {
  const trimmed = title.trim();
  if (!shortsTag || trimmed.includes("#Shorts")) return trimmed;
  return `${trimmed} #Shorts`;
}

async function refreshYouTubeAccessToken(
  refreshToken: string,
  clientId: string,
  clientSecret: string,
  fetchFn: FetchLike = fetch,
): Promise<string> {
  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    refresh_token: refreshToken,
    grant_type: "refresh_token",
  });

  const res = await fetchFn(OAUTH_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`YouTube OAuth refresh failed (${res.status}): ${text}`);
  }

  const json = (await res.json()) as { access_token?: string };
  if (!json.access_token) {
    throw new Error("YouTube OAuth refresh succeeded without access_token.");
  }
  return json.access_token;
}

export async function uploadToYouTube(params: YouTubeUploadParams): Promise<PlatformUploadResult> {
  const fetchFn = params.fetchFn ?? fetch;
  const refreshToken = params.account.youtubeRefreshToken;
  if (!refreshToken) {
    throw new Error(`YouTube refresh token missing for account "${params.account.name}".`);
  }

  const clientId = params.clientId ?? process.env.GOOGLE_CLIENT_ID ?? "";
  const clientSecret = params.clientSecret ?? process.env.GOOGLE_CLIENT_SECRET ?? "";
  if (!clientId || !clientSecret) {
    throw new Error("GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are required for YouTube upload.");
  }

  const accessToken = await refreshYouTubeAccessToken(
    refreshToken,
    clientId,
    clientSecret,
    fetchFn,
  );

  const fileSize = statSync(params.filePath).size;
  const title = formatYouTubeTitle(params.title, params.shortsTag ?? true);
  const statusPayload: Record<string, unknown> = {
    privacyStatus: params.scheduledAt ? "private" : params.privacyStatus,
    selfDeclaredMadeForKids: false,
  };
  if (params.scheduledAt) {
    statusPayload.publishAt = new Date(params.scheduledAt).toISOString();
  }

  const initRes = await fetchFn(YOUTUBE_RESUMABLE_UPLOAD_URL, {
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
  });

  if (!initRes.ok) {
    const text = await initRes.text();
    throw new Error(`YouTube upload session init failed (${initRes.status}): ${text}`);
  }

  const uploadUrl = initRes.headers.get("location");
  if (!uploadUrl) {
    throw new Error("YouTube upload session init did not return a Location header.");
  }

  const fileBytes = readFileSync(params.filePath);
  const uploadRes = await fetchFn(uploadUrl, {
    method: "PUT",
    headers: {
      "Content-Type": "video/mp4",
      "Content-Length": String(fileSize),
    },
    body: fileBytes,
  });

  if (!uploadRes.ok) {
    const text = await uploadRes.text();
    throw new Error(`YouTube binary upload failed (${uploadRes.status}): ${text}`);
  }

  const uploaded = (await uploadRes.json()) as { id?: string };
  if (!uploaded.id) {
    throw new Error("YouTube upload completed without returning a video ID.");
  }

  if (params.thumbnailPath) {
    await uploadYouTubeThumbnail(uploaded.id, params.thumbnailPath, accessToken, fetchFn);
  }

  return { remoteVideoId: uploaded.id };
}

async function uploadYouTubeThumbnail(
  videoId: string,
  thumbnailPath: string,
  accessToken: string,
  fetchFn: FetchLike,
): Promise<void> {
  const thumbBytes = readFileSync(thumbnailPath);
  const res = await fetchFn(
    `https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=${encodeURIComponent(videoId)}`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "image/jpeg",
      },
      body: thumbBytes,
    },
  );
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`YouTube thumbnail upload failed (${res.status}): ${text}`);
  }
}
