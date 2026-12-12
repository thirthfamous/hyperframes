import { readFileSync, statSync } from "node:fs";
import type { FetchLike, PlatformUploadResult, SocialAccount } from "./types.js";

const GRAPH_BASE_URL = "https://graph.facebook.com/v25.0";
const RUPLOAD_BASE_URL = "https://rupload.facebook.com/video-upload/v25.0";

export interface FacebookUploadParams {
  filePath: string;
  account: SocialAccount;
  description: string;
  scheduledAt?: string;
  fetchFn?: FetchLike;
}

export async function uploadToFacebookReels(
  params: FacebookUploadParams,
): Promise<PlatformUploadResult> {
  const fetchFn = params.fetchFn ?? fetch;
  const pageId = params.account.facebookPageId;
  const accessToken = params.account.facebookPageAccessToken;

  if (!pageId || !accessToken) {
    throw new Error(
      `Facebook Page ID or access token missing for account "${params.account.name}".`,
    );
  }

  const startRes = await fetchFn(`${GRAPH_BASE_URL}/${pageId}/video_reels`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      upload_phase: "start",
      access_token: accessToken,
    }),
  });

  if (!startRes.ok) {
    const text = await startRes.text();
    throw new Error(`Facebook Reels start failed (${startRes.status}): ${text}`);
  }

  const startJson = (await startRes.json()) as { video_id?: string };
  const videoId = startJson.video_id;
  if (!videoId) {
    throw new Error("Facebook Reels start did not return a video_id.");
  }

  const fileSize = statSync(params.filePath).size;
  const fileBytes = readFileSync(params.filePath);

  const uploadRes = await fetchFn(`${RUPLOAD_BASE_URL}/${videoId}`, {
    method: "POST",
    headers: {
      Authorization: `OAuth ${accessToken}`,
      offset: "0",
      file_size: String(fileSize),
      "Content-Type": "application/octet-stream",
    },
    body: fileBytes,
  });

  if (!uploadRes.ok) {
    const text = await uploadRes.text();
    throw new Error(`Facebook Reels binary upload failed (${uploadRes.status}): ${text}`);
  }

  const finishParams: Record<string, string> = {
    access_token: accessToken,
    video_id: videoId,
    upload_phase: "finish",
    video_state: params.scheduledAt ? "SCHEDULED" : "PUBLISHED",
    description: params.description,
  };

  if (params.scheduledAt) {
    const unixSeconds = Math.floor(new Date(params.scheduledAt).getTime() / 1000);
    finishParams.scheduled_publish_time = String(unixSeconds);
  }

  const finishRes = await fetchFn(`${GRAPH_BASE_URL}/${pageId}/video_reels`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(finishParams),
  });

  if (!finishRes.ok) {
    const text = await finishRes.text();
    throw new Error(`Facebook Reels finish failed (${finishRes.status}): ${text}`);
  }

  return { remoteVideoId: videoId };
}
