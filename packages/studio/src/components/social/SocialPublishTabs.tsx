import { Button } from "../ui";

export type SocialPlatform = "youtube" | "facebook";

export interface SocialAccountView {
  id: string;
  name: string;
  handle: string;
  platform: SocialPlatform;
  isDefault: boolean;
  hasToken: boolean;
}

export interface PublishRecordView {
  id: string;
  platform: SocialPlatform;
  filePath: string;
  title: string;
  status: "pending" | "uploading" | "published" | "failed";
  remoteVideoId?: string;
  errorMessage?: string;
  scheduledAt?: string;
  createdAt: string;
}

export interface RenderFileItem {
  name: string;
  path: string;
  size: number;
}

export function PublishTab(props: {
  platform: SocialPlatform;
  setPlatform: (p: SocialPlatform) => void;
  accountId: string;
  setAccountId: (id: string) => void;
  platformAccounts: SocialAccountView[];
  renders: RenderFileItem[];
  filePath: string;
  setFilePath: (p: string) => void;
  title: string;
  setTitle: (t: string) => void;
  description: string;
  setDescription: (d: string) => void;
  privacyStatus: "public" | "private" | "unlisted";
  setPrivacyStatus: (p: "public" | "private" | "unlisted") => void;
  scheduledLocal: string;
  setScheduledLocal: (s: string) => void;
  busy: boolean;
  onPublish: () => void;
}) {
  return (
    <div className="flex flex-col gap-2.5 text-xs">
      <div className="grid grid-cols-2 gap-2">
        <label className="flex flex-col gap-1">
          <span className="text-text-3">Platform</span>
          <select
            value={props.platform}
            onChange={(e) => {
              props.setPlatform(e.target.value as SocialPlatform);
              props.setAccountId("");
            }}
            className="rounded border border-border-strong bg-bg-2 px-2 py-1.5"
          >
            <option value="youtube">YouTube Shorts</option>
            <option value="facebook">Facebook Reels</option>
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-text-3">Account</span>
          <select
            value={props.accountId}
            onChange={(e) => props.setAccountId(e.target.value)}
            className="rounded border border-border-strong bg-bg-2 px-2 py-1.5"
          >
            <option value="">Default ({props.platformAccounts[0]?.handle ?? "none"})</option>
            {props.platformAccounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name} ({a.handle})
              </option>
            ))}
          </select>
        </label>
      </div>

      <label className="flex flex-col gap-1">
        <span className="text-text-3">Rendered MP4</span>
        {props.renders.length > 0 ? (
          <select
            value={props.filePath}
            onChange={(e) => props.setFilePath(e.target.value)}
            className="rounded border border-border-strong bg-bg-2 px-2 py-1.5"
          >
            {props.renders.map((r) => (
              <option key={r.path} value={r.path}>
                {r.name}
              </option>
            ))}
          </select>
        ) : (
          <input
            value={props.filePath}
            onChange={(e) => props.setFilePath(e.target.value)}
            placeholder="/path/to/rendered.mp4"
            className="rounded border border-border-strong bg-bg-2 px-2 py-1.5"
          />
        )}
      </label>

      <label className="flex flex-col gap-1">
        <span className="text-text-3">Title</span>
        <input
          value={props.title}
          onChange={(e) => props.setTitle(e.target.value)}
          placeholder="Highlight Podcast #1"
          className="rounded border border-border-strong bg-bg-2 px-2 py-1.5"
        />
      </label>

      <label className="flex flex-col gap-1">
        <span className="text-text-3">Description</span>
        <textarea
          rows={2}
          value={props.description}
          onChange={(e) => props.setDescription(e.target.value)}
          className="rounded border border-border-strong bg-bg-2 px-2 py-1.5"
        />
      </label>

      <div className="grid grid-cols-2 gap-2">
        <label className="flex flex-col gap-1">
          <span className="text-text-3">Privacy</span>
          <select
            value={props.privacyStatus}
            onChange={(e) =>
              props.setPrivacyStatus(e.target.value as "public" | "private" | "unlisted")
            }
            className="rounded border border-border-strong bg-bg-2 px-2 py-1.5"
          >
            <option value="public">Public</option>
            <option value="unlisted">Unlisted</option>
            <option value="private">Private</option>
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-text-3">Schedule (optional)</span>
          <input
            type="datetime-local"
            value={props.scheduledLocal}
            onChange={(e) => props.setScheduledLocal(e.target.value)}
            className="rounded border border-border-strong bg-bg-2 px-2 py-1.5"
          />
        </label>
      </div>

      <div className="mt-2 flex justify-end gap-2">
        <Button variant="primary" disabled={props.busy} onClick={props.onPublish}>
          {props.busy ? "Uploading…" : props.scheduledLocal ? "Schedule Upload" : "Publish Now"}
        </Button>
      </div>
    </div>
  );
}

export function HistoryTab(props: {
  history: PublishRecordView[];
  busy: boolean;
  onRetry: (id: string) => void;
}) {
  return (
    <div className="max-h-80 space-y-2 overflow-y-auto text-xs">
      {props.history.length === 0 ? (
        <p className="text-text-3">No publish history yet.</p>
      ) : (
        props.history.map((item) => (
          <div
            key={item.id}
            className="flex items-center justify-between rounded border border-border-strong bg-bg-2 p-2"
          >
            <div className="min-w-0">
              <div className="font-medium">
                [{item.platform}] {item.title} — <span className="uppercase">{item.status}</span>
              </div>
              <div className="truncate text-text-3">
                {item.remoteVideoId
                  ? `ID: ${item.remoteVideoId}`
                  : (item.errorMessage ?? item.filePath)}
              </div>
            </div>
            {item.status === "failed" ? (
              <Button
                variant="secondary"
                disabled={props.busy}
                onClick={() => props.onRetry(item.id)}
              >
                Retry
              </Button>
            ) : null}
          </div>
        ))
      )}
    </div>
  );
}

export function AccountsTab(props: {
  accounts: SocialAccountView[];
  hasGoogleConfig: boolean;
  busy: boolean;
  newAccPlatform: SocialPlatform;
  setNewAccPlatform: (p: SocialPlatform) => void;
  newAccName: string;
  setNewAccName: (s: string) => void;
  newAccHandle: string;
  setNewAccHandle: (s: string) => void;
  newAccId: string;
  setNewAccId: (s: string) => void;
  newAccToken: string;
  setNewAccToken: (s: string) => void;
  googleClientId: string;
  setGoogleClientId: (s: string) => void;
  googleClientSecret: string;
  setGoogleClientSecret: (s: string) => void;
  onRemoveAccount: (id: string) => void;
  onAddAccount: () => void;
  onSaveGoogleConfig: () => void;
}) {
  return (
    <div className="max-h-80 space-y-3 overflow-y-auto text-xs">
      <div className="space-y-1">
        <div className="font-medium">Configured Accounts ({props.accounts.length})</div>
        {props.accounts.map((acc) => (
          <div
            key={acc.id}
            className="flex items-center justify-between rounded border border-border-strong bg-bg-2 px-2 py-1.5"
          >
            <span>
              [{acc.platform}] {acc.name} ({acc.handle})
            </span>
            <button
              type="button"
              className="text-red-400 hover:underline"
              onClick={() => props.onRemoveAccount(acc.id)}
            >
              Remove
            </button>
          </div>
        ))}
      </div>

      <div className="space-y-2 rounded border border-border-strong bg-bg-2 p-2.5">
        <div className="font-medium">Add Account</div>
        <div className="grid grid-cols-3 gap-1.5">
          <select
            value={props.newAccPlatform}
            onChange={(e) => props.setNewAccPlatform(e.target.value as SocialPlatform)}
            className="rounded border border-border-strong bg-surface px-2 py-1"
          >
            <option value="youtube">YouTube</option>
            <option value="facebook">Facebook</option>
          </select>
          <input
            value={props.newAccName}
            onChange={(e) => props.setNewAccName(e.target.value)}
            placeholder="Name"
            className="rounded border border-border-strong bg-surface px-2 py-1"
          />
          <input
            value={props.newAccHandle}
            onChange={(e) => props.setNewAccHandle(e.target.value)}
            placeholder="@handle"
            className="rounded border border-border-strong bg-surface px-2 py-1"
          />
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          <input
            value={props.newAccId}
            onChange={(e) => props.setNewAccId(e.target.value)}
            placeholder={props.newAccPlatform === "youtube" ? "Channel ID (opt)" : "Page ID"}
            className="rounded border border-border-strong bg-surface px-2 py-1"
          />
          <input
            value={props.newAccToken}
            onChange={(e) => props.setNewAccToken(e.target.value)}
            placeholder={props.newAccPlatform === "youtube" ? "Refresh Token" : "Page Access Token"}
            className="rounded border border-border-strong bg-surface px-2 py-1"
          />
        </div>
        <Button variant="secondary" disabled={props.busy} onClick={props.onAddAccount}>
          Save Account
        </Button>
      </div>

      <div className="space-y-1.5 rounded border border-border-strong bg-bg-2 p-2.5">
        <div className="font-medium">
          Google OAuth Credentials ({props.hasGoogleConfig ? "Configured" : "Not set"})
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          <input
            value={props.googleClientId}
            onChange={(e) => props.setGoogleClientId(e.target.value)}
            placeholder="Google Client ID"
            className="rounded border border-border-strong bg-surface px-2 py-1"
          />
          <input
            type="password"
            value={props.googleClientSecret}
            onChange={(e) => props.setGoogleClientSecret(e.target.value)}
            placeholder="Google Client Secret"
            className="rounded border border-border-strong bg-surface px-2 py-1"
          />
        </div>
        <Button variant="secondary" disabled={props.busy} onClick={props.onSaveGoogleConfig}>
          Save Google OAuth Config
        </Button>
      </div>
    </div>
  );
}
