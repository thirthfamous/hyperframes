#!/usr/bin/env bun
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { publishVideo, retryPublish } from "./publish.js";
import { SocialStore } from "./store.js";
import type { PrivacyStatus, SocialPlatform } from "./types.js";

function printSocialUsage(): void {
  console.log(
    [
      "Usage: bun packages/cli/src/social/cli.ts <command> [options]",
      "",
      "Commands:",
      "  upload <file.mp4>    Upload video to YouTube and/or Facebook Reels",
      "  retry <recordId>     Retry a failed upload",
      "  history              List upload history",
      "  accounts list        List configured social accounts",
      "  accounts add         Add or update a social account",
      "  accounts remove <id> Remove a social account",
      "  config set           Save Google OAuth client credentials to config.json",
      "  config show          Show saved credential status",
    ].join("\n"),
  );
}

function parsePlatforms(raw?: string): SocialPlatform[] {
  const parts = (raw ?? "youtube")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  for (const p of parts) {
    if (p !== "youtube" && p !== "facebook") {
      throw new Error(`Unsupported platform "${p}". Use youtube or facebook.`);
    }
  }
  return parts as SocialPlatform[];
}

async function handleUpload(args: string[], store: SocialStore): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      platform: { type: "string", short: "p", default: "youtube" },
      title: { type: "string", short: "t" },
      description: { type: "string", short: "d", default: "" },
      tags: { type: "string", default: "" },
      privacy: { type: "string", default: "public" },
      schedule: { type: "string", short: "s" },
      account: { type: "string", short: "a" },
      "no-shorts-tag": { type: "boolean", default: false },
      "auto-meta": { type: "boolean", default: false },
      "auto-thumbnail": { type: "boolean", default: false },
      thumbnail: { type: "string" },
    },
  });

  const filePath = positionals[0];
  if (!filePath) {
    console.error("upload requires <file.mp4>");
    return 1;
  }

  const platforms = parsePlatforms(values.platform);
  const tags = values.tags
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  for (const platform of platforms) {
    const record = await publishVideo(
      {
        filePath,
        platform,
        accountId: values.account,
        title: values.title,
        description: values.description,
        tags,
        privacyStatus: values.privacy as PrivacyStatus,
        scheduledAt: values.schedule,
        shortsTag: !values["no-shorts-tag"],
        autoMeta: values["auto-meta"],
        autoThumbnail: values["auto-thumbnail"],
        thumbnailPath: values.thumbnail,
      },
      { store },
    );
    console.log(
      `[${record.platform}] ${record.status} (${record.id}) → remoteId=${record.remoteVideoId ?? "n/a"}`,
    );
  }
  return 0;
}

async function handleRetry(args: string[], store: SocialStore): Promise<number> {
  const id = args[0];
  if (!id) {
    console.error("retry requires <recordId>");
    return 1;
  }
  const record = await retryPublish(id, { store });
  console.log(`[${record.platform}] ${record.status} → remoteId=${record.remoteVideoId ?? "n/a"}`);
  return 0;
}

function handleHistory(args: string[], store: SocialStore): number {
  const { values } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      platform: { type: "string", short: "p" },
      limit: { type: "string", default: "20" },
    },
  });
  const platform = values.platform ? parsePlatforms(values.platform)[0] : undefined;
  const limit = Number.parseInt(values.limit, 10) || 20;
  const rows = store.listHistory({ platform, limit });
  console.log(JSON.stringify(rows, null, 2));
  return 0;
}

function handleAccountsAdd(rest: string[], store: SocialStore): number {
  const { values } = parseArgs({
    args: rest,
    allowPositionals: true,
    options: {
      id: { type: "string" },
      platform: { type: "string", short: "p" },
      name: { type: "string", short: "n" },
      handle: { type: "string" },
      "channel-id": { type: "string" },
      "refresh-token": { type: "string" },
      "page-id": { type: "string" },
      "access-token": { type: "string" },
      hashtags: { type: "string" },
      default: { type: "boolean", default: false },
    },
  });
  if (!values.platform || !values.name || !values.handle) {
    console.error("accounts add requires --platform, --name, and --handle");
    return 1;
  }
  const platform = parsePlatforms(values.platform)[0]!;
  const saved = store.upsertAccount({
    id: values.id,
    platform,
    name: values.name,
    handle: values.handle,
    isDefault: values.default,
    youtubeChannelId: values["channel-id"],
    youtubeRefreshToken: values["refresh-token"],
    facebookPageId: values["page-id"],
    facebookPageAccessToken: values["access-token"],
    defaultHashtags: values.hashtags,
  });
  console.log(JSON.stringify(saved, null, 2));
  return 0;
}

function handleAccounts(args: string[], store: SocialStore): number {
  const [sub = "list", ...rest] = args;
  if (sub === "list") {
    const { values } = parseArgs({
      args: rest,
      allowPositionals: true,
      options: { platform: { type: "string", short: "p" } },
    });
    const platform = values.platform ? parsePlatforms(values.platform)[0] : undefined;
    console.log(JSON.stringify(store.listAccounts(platform), null, 2));
    return 0;
  }

  if (sub === "remove") {
    const id = rest[0];
    if (!id) {
      console.error("accounts remove requires <id>");
      return 1;
    }
    console.log(store.removeAccount(id) ? `Removed ${id}` : `Account ${id} not found`);
    return 0;
  }

  if (sub === "add") return handleAccountsAdd(rest, store);

  printSocialUsage();
  return 1;
}

function handleConfig(args: string[], store: SocialStore): number {
  const [sub = "show", ...rest] = args;
  if (sub === "show") {
    const cfg = store.getConfig();
    console.log(
      JSON.stringify(
        {
          configPath: store.configPath,
          hasGoogleClientId: Boolean(cfg.googleClientId),
          hasGoogleClientSecret: Boolean(cfg.googleClientSecret),
          hasGeminiApiKey: Boolean(cfg.geminiApiKey),
        },
        null,
        2,
      ),
    );
    return 0;
  }

  if (sub === "set") {
    const { values } = parseArgs({
      args: rest,
      allowPositionals: true,
      options: {
        "google-client-id": { type: "string" },
        "google-client-secret": { type: "string" },
        "gemini-api-key": { type: "string" },
      },
    });
    if (
      !values["google-client-id"] &&
      !values["google-client-secret"] &&
      !values["gemini-api-key"]
    ) {
      console.error(
        "config set requires --google-client-id, --google-client-secret, and/or --gemini-api-key",
      );
      return 1;
    }
    store.saveConfig({
      ...(values["google-client-id"] ? { googleClientId: values["google-client-id"] } : {}),
      ...(values["google-client-secret"]
        ? { googleClientSecret: values["google-client-secret"] }
        : {}),
      ...(values["gemini-api-key"] ? { geminiApiKey: values["gemini-api-key"] } : {}),
    });
    console.log(`Saved credentials to ${store.configPath}`);
    return 0;
  }

  printSocialUsage();
  return 1;
}

export async function runSocialCli(argv: string[], store = new SocialStore()): Promise<number> {
  const [command, ...rest] = argv;
  if (!command || command === "--help" || command === "-h") {
    printSocialUsage();
    return command ? 0 : 1;
  }
  if (command === "upload") return handleUpload(rest, store);
  if (command === "retry") return handleRetry(rest, store);
  if (command === "history") return handleHistory(rest, store);
  if (command === "accounts") return handleAccounts(rest, store);
  if (command === "config") return handleConfig(rest, store);

  printSocialUsage();
  return 1;
}

const isEntrypoint =
  typeof process.argv[1] === "string" && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isEntrypoint) {
  const code = await runSocialCli(process.argv.slice(2));
  if (code !== 0) {
    throw new Error(`social CLI exited with status ${code}`);
  }
}
