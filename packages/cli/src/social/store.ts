import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { PublishRecord, SocialAccount, SocialConfig, SocialPlatform } from "./types.js";

const DEFAULT_WORKSPACE_SOCIAL = "/mnt/hdd2/hyperframes-workspace/.social";

function resolveSocialStoreDir(customDir?: string): string {
  if (customDir) return resolve(customDir);
  if (process.env.HYPERFRAMES_SOCIAL_DIR) return resolve(process.env.HYPERFRAMES_SOCIAL_DIR);
  if (existsSync("/mnt/hdd2/hyperframes-workspace")) return DEFAULT_WORKSPACE_SOCIAL;
  return join(homedir(), ".hyperframes", "social");
}

function ensureDir(dir: string): void {
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }
}

function readJsonArray<T>(filePath: string): T[] {
  if (!existsSync(filePath)) return [];
  const raw = readFileSync(filePath, "utf8").trim();
  if (!raw) return [];
  return JSON.parse(raw) as T[];
}

function writeJsonArray<T>(filePath: string, items: T[], restricted = false): void {
  writeFileSync(filePath, `${JSON.stringify(items, null, 2)}\n`, "utf8");
  if (restricted) {
    try {
      chmodSync(filePath, 0o600);
    } catch {
      // Ignore chmod failures on filesystems that don't support POSIX modes.
    }
  }
}

export class SocialStore {
  readonly dir: string;
  readonly accountsPath: string;
  readonly historyPath: string;
  readonly configPath: string;

  constructor(storeDir?: string) {
    this.dir = resolveSocialStoreDir(storeDir);
    ensureDir(this.dir);
    this.accountsPath = join(this.dir, "accounts.json");
    this.historyPath = join(this.dir, "history.json");
    this.configPath = join(this.dir, "config.json");
  }

  getConfig(): SocialConfig {
    if (!existsSync(this.configPath)) return {};
    const raw = readFileSync(this.configPath, "utf8").trim();
    if (!raw) return {};
    return JSON.parse(raw) as SocialConfig;
  }

  saveConfig(patch: SocialConfig): SocialConfig {
    const next: SocialConfig = { ...this.getConfig(), ...patch };
    writeFileSync(this.configPath, `${JSON.stringify(next, null, 2)}\n`, "utf8");
    try {
      chmodSync(this.configPath, 0o600);
    } catch {
      // Ignore chmod failures on filesystems that don't support POSIX modes.
    }
    return next;
  }

  listAccounts(platform?: SocialPlatform): SocialAccount[] {
    const accounts = readJsonArray<SocialAccount>(this.accountsPath);
    return platform ? accounts.filter((a) => a.platform === platform) : accounts;
  }

  resolveAccount(platform: SocialPlatform, accountId?: string): SocialAccount {
    const accounts = this.listAccounts(platform);
    if (accountId) {
      const match = accounts.find((a) => a.id === accountId);
      if (!match) {
        throw new Error(`Account "${accountId}" not found for platform "${platform}".`);
      }
      return match;
    }

    const preferred = accounts.find((a) => a.isDefault) ?? accounts[0];
    if (!preferred) {
      throw new Error(`No ${platform} account configured. Add one first.`);
    }
    return preferred;
  }

  upsertAccount(input: Omit<SocialAccount, "id" | "createdAt"> & { id?: string }): SocialAccount {
    const accounts = this.listAccounts();
    const id = input.id?.trim() || randomUUID();
    const existingIndex = accounts.findIndex((a) => a.id === id);
    const now = new Date().toISOString();

    if (input.isDefault) {
      for (const acc of accounts) {
        if (acc.platform === input.platform) acc.isDefault = false;
      }
    }

    const record: SocialAccount = {
      ...input,
      id,
      createdAt: existingIndex >= 0 ? accounts[existingIndex]!.createdAt : now,
    };

    if (existingIndex >= 0) {
      accounts[existingIndex] = record;
    } else {
      accounts.push(record);
    }

    writeJsonArray(this.accountsPath, accounts, true);
    return record;
  }

  removeAccount(id: string): boolean {
    const accounts = this.listAccounts();
    const filtered = accounts.filter((a) => a.id !== id);
    if (filtered.length === accounts.length) return false;
    writeJsonArray(this.accountsPath, filtered, true);
    return true;
  }

  listHistory(filter?: { platform?: SocialPlatform; limit?: number }): PublishRecord[] {
    let records = readJsonArray<PublishRecord>(this.historyPath);
    if (filter?.platform) {
      records = records.filter((r) => r.platform === filter.platform);
    }
    records.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return filter?.limit ? records.slice(0, filter.limit) : records;
  }

  getRecord(id: string): PublishRecord | undefined {
    return readJsonArray<PublishRecord>(this.historyPath).find((r) => r.id === id);
  }

  createRecord(input: Omit<PublishRecord, "id" | "createdAt" | "updatedAt">): PublishRecord {
    const records = readJsonArray<PublishRecord>(this.historyPath);
    const now = new Date().toISOString();
    const record: PublishRecord = {
      ...input,
      id: randomUUID(),
      createdAt: now,
      updatedAt: now,
    };
    records.push(record);
    writeJsonArray(this.historyPath, records);
    return record;
  }

  updateRecord(id: string, patch: Partial<PublishRecord>): PublishRecord {
    const records = readJsonArray<PublishRecord>(this.historyPath);
    const index = records.findIndex((r) => r.id === id);
    if (index < 0) {
      throw new Error(`Publish record "${id}" not found.`);
    }
    const updated: PublishRecord = {
      ...records[index]!,
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    records[index] = updated;
    writeJsonArray(this.historyPath, records);
    return updated;
  }
}
