import { useCallback, useEffect, useState } from "react";
import { useStudioShellContext } from "../../contexts/StudioContext";
import { studioApiFetch } from "../../utils/studioApiFetch";
import { Button } from "../ui";
import {
  AccountsTab,
  HistoryTab,
  PublishTab,
  type PublishRecordView,
  type RenderFileItem,
  type SocialAccountView,
  type SocialPlatform,
} from "./SocialPublishTabs";

type TabKey = "publish" | "history" | "accounts";

// fallow-ignore-next-line complexity
export function SocialPublishButton() {
  const { projectId } = useStudioShellContext();
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<TabKey>("publish");
  const [accounts, setAccounts] = useState<SocialAccountView[]>([]);
  const [history, setHistory] = useState<PublishRecordView[]>([]);
  const [renders, setRenders] = useState<RenderFileItem[]>([]);
  const [hasGoogleConfig, setHasGoogleConfig] = useState(false);
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const [platform, setPlatform] = useState<SocialPlatform>("youtube");
  const [accountId, setAccountId] = useState("");
  const [filePath, setFilePath] = useState("");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [privacyStatus, setPrivacyStatus] = useState<"public" | "private" | "unlisted">("public");
  const [scheduledLocal, setScheduledLocal] = useState("");

  const [newAccPlatform, setNewAccPlatform] = useState<SocialPlatform>("youtube");
  const [newAccName, setNewAccName] = useState("");
  const [newAccHandle, setNewAccHandle] = useState("");
  const [newAccId, setNewAccId] = useState("");
  const [newAccToken, setNewAccToken] = useState("");
  const [googleClientId, setGoogleClientId] = useState("");
  const [googleClientSecret, setGoogleClientSecret] = useState("");

  // fallow-ignore-next-line complexity
  const loadAll = useCallback(async () => {
    try {
      const [accRes, histRes, cfgRes, renRes] = await Promise.all([
        studioApiFetch("/api/social/accounts"),
        studioApiFetch("/api/social/history"),
        studioApiFetch("/api/social/config"),
        studioApiFetch(`/api/projects/${encodeURIComponent(projectId)}/social/renders`),
      ]);
      if (accRes.ok) {
        const data = (await accRes.json()) as { accounts?: SocialAccountView[] };
        setAccounts(data.accounts ?? []);
      }
      if (histRes.ok) {
        const data = (await histRes.json()) as { history?: PublishRecordView[] };
        setHistory(data.history ?? []);
      }
      if (cfgRes.ok) {
        const data = (await cfgRes.json()) as {
          hasGoogleClientId?: boolean;
          hasGoogleClientSecret?: boolean;
        };
        setHasGoogleConfig(Boolean(data.hasGoogleClientId && data.hasGoogleClientSecret));
      }
      if (renRes.ok) {
        const data = (await renRes.json()) as { files?: RenderFileItem[] };
        const files = data.files ?? [];
        setRenders(files);
        if (files[0] && !filePath) setFilePath(files[0].path);
      }
    } catch {
      // Ignore transient network errors when studio server is restarting.
    }
  }, [projectId, filePath]);

  useEffect(() => {
    if (open) void loadAll();
  }, [open, loadAll]);

  const handlePublish = async () => {
    if (!filePath.trim() || !title.trim()) {
      setStatusMsg("Select a rendered MP4 file and enter a title.");
      return;
    }
    setBusy(true);
    setStatusMsg(null);
    try {
      const scheduledAt = scheduledLocal ? new Date(scheduledLocal).toISOString() : undefined;
      const res = await studioApiFetch(
        `/api/projects/${encodeURIComponent(projectId)}/social/upload`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            filePath: filePath.trim(),
            platform,
            accountId: accountId || undefined,
            title: title.trim(),
            description,
            privacyStatus,
            scheduledAt,
          }),
        },
      );
      const data = (await res.json()) as { error?: string; record?: PublishRecordView };
      if (!res.ok) {
        setStatusMsg(`Upload failed: ${data.error ?? res.statusText}`);
      } else {
        setStatusMsg(`Published (${data.record?.remoteVideoId ?? "ok"})`);
        setTab("history");
      }
      await loadAll();
    } finally {
      setBusy(false);
    }
  };

  const handleRetry = async (recordId: string) => {
    setBusy(true);
    setStatusMsg(null);
    try {
      const res = await studioApiFetch(`/api/social/retry/${encodeURIComponent(recordId)}`, {
        method: "POST",
      });
      const data = (await res.json()) as { error?: string };
      setStatusMsg(res.ok ? "Retry succeeded." : `Retry failed: ${data.error ?? res.statusText}`);
      await loadAll();
    } finally {
      setBusy(false);
    }
  };

  const handleAddAccount = async () => {
    if (!newAccName.trim() || !newAccHandle.trim() || !newAccToken.trim()) {
      setStatusMsg("Name, handle, and token are required.");
      return;
    }
    setBusy(true);
    try {
      const payload =
        newAccPlatform === "youtube"
          ? {
              platform: "youtube",
              name: newAccName,
              handle: newAccHandle,
              youtubeChannelId: newAccId || undefined,
              youtubeRefreshToken: newAccToken,
              isDefault: true,
            }
          : {
              platform: "facebook",
              name: newAccName,
              handle: newAccHandle,
              facebookPageId: newAccId,
              facebookPageAccessToken: newAccToken,
              isDefault: true,
            };
      const res = await studioApiFetch("/api/social/accounts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (res.ok) {
        setNewAccName("");
        setNewAccHandle("");
        setNewAccId("");
        setNewAccToken("");
        setStatusMsg("Account saved.");
        await loadAll();
      }
    } finally {
      setBusy(false);
    }
  };

  const handleSaveGoogleConfig = async () => {
    if (!googleClientId.trim() || !googleClientSecret.trim()) return;
    setBusy(true);
    try {
      const res = await studioApiFetch("/api/social/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          googleClientId: googleClientId.trim(),
          googleClientSecret: googleClientSecret.trim(),
        }),
      });
      if (res.ok) {
        setGoogleClientId("");
        setGoogleClientSecret("");
        setStatusMsg("Google OAuth credentials saved.");
        await loadAll();
      }
    } finally {
      setBusy(false);
    }
  };

  const platformAccounts = accounts.filter((a) => a.platform === platform);

  return (
    <>
      <Button variant="secondary" data-testid="header-publish" onClick={() => setOpen(true)}>
        Publish
      </Button>
      {open ? (
        <div className="fixed inset-0 z-100 flex items-center justify-center bg-black/70 p-4">
          <div className="w-full max-w-xl rounded-xl border border-border-strong bg-surface p-4 text-text-1 shadow-2xl">
            <div className="mb-3 flex items-center justify-between border-b border-border-strong pb-2">
              <div className="flex items-center gap-2">
                <span className="text-sm font-semibold">Social Publish & Schedule</span>
                <div className="flex gap-1 text-xs">
                  {(["publish", "history", "accounts"] as const).map((k) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => setTab(k)}
                      className={`rounded px-2 py-1 capitalize ${tab === k ? "bg-bg-3 text-text-1" : "text-text-3 hover:text-text-1"}`}
                    >
                      {k}
                    </button>
                  ))}
                </div>
              </div>
              <Button variant="ghost" onClick={() => setOpen(false)}>
                Close
              </Button>
            </div>

            {statusMsg ? (
              <div className="mb-3 rounded border border-border-strong bg-bg-2 px-3 py-1.5 text-xs text-text-2">
                {statusMsg}
              </div>
            ) : null}

            {tab === "publish" ? (
              <PublishTab
                platform={platform}
                setPlatform={setPlatform}
                accountId={accountId}
                setAccountId={setAccountId}
                platformAccounts={platformAccounts}
                renders={renders}
                filePath={filePath}
                setFilePath={setFilePath}
                title={title}
                setTitle={setTitle}
                description={description}
                setDescription={setDescription}
                privacyStatus={privacyStatus}
                setPrivacyStatus={setPrivacyStatus}
                scheduledLocal={scheduledLocal}
                setScheduledLocal={setScheduledLocal}
                busy={busy}
                onPublish={() => void handlePublish()}
              />
            ) : null}

            {tab === "history" ? (
              <HistoryTab history={history} busy={busy} onRetry={(id) => void handleRetry(id)} />
            ) : null}

            {tab === "accounts" ? (
              <AccountsTab
                accounts={accounts}
                hasGoogleConfig={hasGoogleConfig}
                busy={busy}
                newAccPlatform={newAccPlatform}
                setNewAccPlatform={setNewAccPlatform}
                newAccName={newAccName}
                setNewAccName={setNewAccName}
                newAccHandle={newAccHandle}
                setNewAccHandle={setNewAccHandle}
                newAccId={newAccId}
                setNewAccId={setNewAccId}
                newAccToken={newAccToken}
                setNewAccToken={setNewAccToken}
                googleClientId={googleClientId}
                setGoogleClientId={setGoogleClientId}
                googleClientSecret={googleClientSecret}
                setGoogleClientSecret={setGoogleClientSecret}
                onRemoveAccount={async (id) => {
                  await studioApiFetch(`/api/social/accounts/${encodeURIComponent(id)}`, {
                    method: "DELETE",
                  });
                  await loadAll();
                }}
                onAddAccount={() => void handleAddAccount()}
                onSaveGoogleConfig={() => void handleSaveGoogleConfig()}
              />
            ) : null}
          </div>
        </div>
      ) : null}
    </>
  );
}
