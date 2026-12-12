export type SocialPlatform = "youtube" | "facebook";

export type PublishStatus = "pending" | "uploading" | "published" | "failed";

export type PrivacyStatus = "public" | "private" | "unlisted";

export interface SocialAccount {
  id: string;
  name: string;
  handle: string;
  platform: SocialPlatform;
  isDefault?: boolean;
  /** YouTube channel ID */
  youtubeChannelId?: string;
  /** YouTube OAuth2 refresh token */
  youtubeRefreshToken?: string;
  /** Facebook Page ID */
  facebookPageId?: string;
  /** Facebook Page access token */
  facebookPageAccessToken?: string;
  /** Default hashtags appended to description */
  defaultHashtags?: string;
  createdAt: string;
}

export interface PublishRecord {
  id: string;
  platform: SocialPlatform;
  accountId: string;
  filePath: string;
  title: string;
  description: string;
  tags: string[];
  privacyStatus: PrivacyStatus;
  /** ISO 8601 timestamp or undefined for immediate publish */
  scheduledAt?: string;
  thumbnailPath?: string;
  status: PublishStatus;
  remoteVideoId?: string;
  errorMessage?: string;
  createdAt: string;
  updatedAt: string;
  publishedAt?: string;
}

export interface UploadRequest {
  filePath: string;
  platform: SocialPlatform;
  accountId?: string;
  title?: string;
  description?: string;
  tags?: string[];
  privacyStatus?: PrivacyStatus;
  /** ISO 8601 timestamp for scheduled publishing */
  scheduledAt?: string;
  /** Append #Shorts to YouTube title if missing (default true) */
  shortsTag?: boolean;
  /** Auto-generate title/description/tags when omitted or requested */
  autoMeta?: boolean;
  /** Explicit thumbnail image path */
  thumbnailPath?: string;
  /** Auto-extract 10th frame as thumbnail via ffmpeg */
  autoThumbnail?: boolean;
}

export interface PlatformUploadResult {
  remoteVideoId: string;
}

export interface SocialConfig {
  googleClientId?: string;
  googleClientSecret?: string;
  geminiApiKey?: string;
}

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
