"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ArrowLeft, ArrowRight, Building2, CheckCircle2, Clock3, Mail, Phone, RefreshCw, Send, Users, XCircle } from "lucide-react";
import { EmailComposerDialog } from "@/components/email-composer-dialog";
import { CallingQueueDialog } from "@/components/calling-queue-dialog";

type CampaignChannel = "EMAIL" | "CALL";
type SavedCampaign = {
  id: string;
  name: string;
  channel: CampaignChannel;
  status: string;
  salesforceSyncStatus: "PENDING" | "IN_PROGRESS" | "PARTIAL" | "COMPLETED" | "FAILED";
  salesforceCampaignId: string | null;
  salesforceSyncError: string | null;
  contactCount: number;
  emailAcceptedCount: number;
  emailFailedCount: number;
  emailSkippedCount: number;
  emailUnknownCount: number;
  emailRemainingCount: number;
  emailSendStatus: "NOT_STARTED" | "IN_PROGRESS" | "PARTIAL" | "COMPLETED";
  callReadyCount: number;
  callCompletedCount: number;
  callFailedCount: number;
  callSkippedCount: number;
  createdAt: string;
  updatedAt: string;
  salesforceSyncedAt: string | null;
};

function statusLabel(status: SavedCampaign["salesforceSyncStatus"]) {
  if (status === "COMPLETED") return "Synced to Salesforce";
  if (status === "IN_PROGRESS") return "Syncing";
  if (status === "PARTIAL") return "Partially synced";
  if (status === "FAILED") return "Sync failed";
  return "Saved · pending Salesforce sync";
}

export function SavedCampaignsWorkspace({
  username,
  channel = "EMAIL",
}: {
  username: string;
  channel?: CampaignChannel;
}) {
  const [campaigns, setCampaigns] = useState<SavedCampaign[]>([]);
  const [loading, setLoading] = useState(true);
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [composerCampaignId, setComposerCampaignId] = useState<string | null>(null);
  const [callQueueCampaignId, setCallQueueCampaignId] = useState<string | null>(null);

  const isCalling = channel === "CALL";
  const pageTitle = isCalling ? "Saved calling campaigns" : "Saved email campaigns";

  const loadCampaigns = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const response = await fetch("/api/campaigns?channel=" + channel, { cache: "no-store" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Saved campaigns could not be loaded.");
      setCampaigns(Array.isArray(data.campaigns) ? data.campaigns : []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Saved campaigns could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, [channel]);

  useEffect(() => { void loadCampaigns(); }, [loadCampaigns]);

  useEffect(() => {
    if (isCalling) return;
    const params = new URLSearchParams(window.location.search);
    const campaignId = params.get("compose");
    if (campaignId) {
      setComposerCampaignId(campaignId);
      params.delete("compose");
      const query = params.toString();
      window.history.replaceState({}, "", window.location.pathname + (query ? "?" + query : ""));
    }
  }, [isCalling]);

  async function syncCampaign(campaign: SavedCampaign) {
    setSyncingId(campaign.id);
    setError("");
    setNotice("");
    try {
      const response = await fetch("/api/campaigns/" + encodeURIComponent(campaign.id) + "/sync", {
        method: "POST",
        cache: "no-store",
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Salesforce sync failed.");
      setNotice(data.message || "Campaign sync completed.");
      await loadCampaigns();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Salesforce sync failed.");
      await loadCampaigns();
    } finally {
      setSyncingId(null);
    }
  }

  return (
    <main className="app-shell">
      <aside className="sidebar">
        <div className="side-brand"><span className="brand-mark small">CM</span><span>campaign<span className="brand-light">manager</span></span></div>
        <div className="workspace-label">WORKSPACE</div>
        <Link className="nav-link" href="/dashboard"><Users size={17} /> Discover contacts</Link>
        <Link className={"nav-link " + (!isCalling ? "active" : "")} href="/campaigns"><Mail size={17} /> Email campaigns</Link>
        <Link className={"nav-link " + (isCalling ? "active" : "")} href="/calling-campaigns"><Phone size={17} /> Calling campaigns</Link>
        <div className="sidebar-bottom">
          <div className="help-link">Phase 02 · Campaign management</div>
          <div className="user-chip"><div className="avatar">{username.slice(0, 1).toUpperCase()}</div><div className="user-meta"><strong>{username}</strong><small>Salesforce connected</small></div></div>
        </div>
      </aside>
      <section className="main-area">
        <header className="topbar">
          <div><span className="breadcrumb">Workspace</span><span className="crumb-divider">/</span><strong>{isCalling ? "Calling campaigns" : "Email campaigns"}</strong></div>
          <div className="top-user"><span className="connection-dot" /> Salesforce connected</div>
        </header>
        <div className="content-wrap saved-campaigns-wrap">
          <div className="page-heading">
            <div>
              <p className="eyebrow">PHASE 02 · CAMPAIGN MANAGEMENT</p>
              <h1>{pageTitle}</h1>
              <p className="subtitle">{isCalling
                ? "Review Salesforce-synced calling audiences, refresh mobile-number eligibility, and open the call queue."
                : "Review saved email batches, check Salesforce Campaign Member sync, and safely retry incomplete syncs."}</p>
            </div>
            <Link className="primary-button saved-new-campaign" href="/dashboard"><ArrowLeft size={15} /> Discover contacts</Link>
          </div>

          {notice && <div className="alert success"><CheckCircle2 size={16} />{notice}</div>}
          {error && <div className="alert error"><XCircle size={16} />{error}</div>}

          <section className="saved-campaigns-card">
            <div className="saved-campaigns-heading">
              <div>
                <div className="section-kicker">{isCalling ? <Phone size={14} /> : <Mail size={14} />} CAMPAIGN LIBRARY</div>
                <h2>Your {isCalling ? "calling" : "email"} campaigns</h2>
                <p>{campaigns.length} saved campaigns · Maximum 50 Contacts per batch</p>
              </div>
              <button className="icon-button" type="button" onClick={loadCampaigns} disabled={loading}><RefreshCw size={15} className={loading ? "spin" : ""} /></button>
            </div>
            {loading ? (
              <div className="saved-campaigns-empty"><RefreshCw size={18} className="spin" /> Loading saved campaigns...</div>
            ) : campaigns.length === 0 ? (
              <div className="saved-campaigns-empty">
                {isCalling ? <Phone size={25} /> : <Mail size={25} />}
                <strong>No saved {isCalling ? "calling" : "email"} campaigns yet</strong>
                <span>{isCalling
                  ? "Discover an audience, select Contacts with Salesforce MobilePhone, run calling eligibility, and save a calling campaign."
                  : "Discover an audience, select up to 50 Contacts, check email eligibility, and save your first campaign."}</span>
                <Link className="primary-button" href="/dashboard">Start with contact discovery <ArrowRight size={15} /></Link>
              </div>
            ) : (
              <div className="saved-campaign-list">
                {campaigns.map((campaign) => (
                  <article className="saved-campaign-item" key={campaign.id}>
                    <div className="saved-campaign-main">
                      <div className="saved-campaign-icon">{isCalling ? <Phone size={17} /> : <Mail size={17} />}</div>
                      <div className="saved-campaign-details">
                        <h3><Link className="saved-campaign-title-link" href={"/campaigns/" + encodeURIComponent(campaign.id)}>{campaign.name}<ArrowRight size={13} /></Link></h3>
                        <div className="saved-campaign-meta">
                          <span><Users size={12} /> {campaign.contactCount} Contacts</span>
                          <span><Clock3 size={12} /> {new Date(campaign.createdAt).toLocaleString()}</span>
                          {isCalling ? (
                            <span><Phone size={12} /> {campaign.callReadyCount} callable · {campaign.callCompletedCount} completed</span>
                          ) : (
                            <span><Mail size={12} /> {campaign.emailAcceptedCount} accepted · {campaign.emailRemainingCount} ready</span>
                          )}
                          {isCalling && campaign.callFailedCount > 0 && <span>{campaign.callFailedCount} failed</span>}
                          {!isCalling && campaign.emailUnknownCount > 0 && <span>{campaign.emailUnknownCount} need review</span>}
                          {campaign.salesforceCampaignId && <span>SF Campaign · {campaign.salesforceCampaignId}</span>}
                        </div>
                        {campaign.salesforceSyncError && <p className="saved-campaign-error">{campaign.salesforceSyncError}</p>}
                      </div>
                    </div>
                    <div className="saved-campaign-actions">
                      <span className={"saved-sync-status " + campaign.salesforceSyncStatus.toLowerCase()}>
                        {campaign.salesforceSyncStatus === "COMPLETED" ? <CheckCircle2 size={13} /> : campaign.salesforceSyncStatus === "FAILED" ? <XCircle size={13} /> : <Clock3 size={13} />}
                        {statusLabel(campaign.salesforceSyncStatus)}
                      </span>
                      <div className="saved-campaign-action-row">
                        {isCalling ? (
                          <button
                            className="primary-button saved-compose-button"
                            type="button"
                            onClick={() => setCallQueueCampaignId(campaign.id)}
                            disabled={campaign.contactCount === 0 || campaign.salesforceSyncStatus !== "COMPLETED"}
                            title={campaign.salesforceSyncStatus !== "COMPLETED" ? "Sync this campaign to Salesforce before opening its call queue." : "Open currently eligible MobilePhone Contacts"}
                          >
                            <Phone size={14} /> Open call queue
                          </button>
                        ) : (
                          <button
                            className="primary-button saved-compose-button"
                            type="button"
                            onClick={() => setComposerCampaignId(campaign.id)}
                            disabled={campaign.contactCount === 0}
                          >
                            <Send size={14} /> {campaign.emailAcceptedCount > 0 ? "Continue email" : "Send email"}
                          </button>
                        )}
                        {campaign.salesforceSyncStatus !== "COMPLETED" && (
                          <button className="secondary-button saved-sync-button" type="button" onClick={() => syncCampaign(campaign)} disabled={syncingId !== null}>
                            {syncingId === campaign.id ? <RefreshCw size={14} className="spin" /> : <ArrowRight size={14} />}
                            {syncingId === campaign.id ? "Syncing..." : campaign.salesforceSyncStatus === "FAILED" || campaign.salesforceSyncStatus === "PARTIAL" ? "Retry sync" : "Sync to Salesforce"}
                          </button>
                        )}
                      </div>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </section>
        </div>
      </section>
      {composerCampaignId && !isCalling && (
        <EmailComposerDialog
          campaignId={composerCampaignId}
          onClose={() => setComposerCampaignId(null)}
          onSent={() => { void loadCampaigns(); }}
        />
      )}
      {callQueueCampaignId && isCalling && (
        <CallingQueueDialog
          campaignId={callQueueCampaignId}
          onClose={() => { setCallQueueCampaignId(null); void loadCampaigns(); }}
        />
      )}
    </main>
  );
}
