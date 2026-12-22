"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import {
  ArrowLeft, BarChart3, Building2, CalendarClock, CheckCircle2, Clock3, Mail, Phone,
  RefreshCw, Users, XCircle, Search, ExternalLink
} from "lucide-react";

type CampaignContact = {
  id: string;
  accountId: string | null;
  campaignMemberId: string | null;
  name: string;
  email: string;
  phone: string | null;
  mobilePhone: string | null;
  accountName: string | null;
  industry: string | null;
  syncStatus: string;
  failureReason: string | null;
  emailStatus: string;
  emailSentAt: string | null;
  emailError: string | null;
  callStatus: string;
  callAttemptedAt: string | null;
  callResult: string | null;
};
type CampaignAccount = {
  salesforceAccountId: string;
  accountName: string;
  accountIndustry: string | null;
  contactCount: number;
  salesforceUrl: string;
};
type Campaign = {
  id: string; name: string; channel: "EMAIL" | "CALL"; status: string;
  associatedAccountCount: number;
  associatedAccounts: CampaignAccount[];
  team: string | null; campaignType: string | null; description: string;
  createdAt: string; updatedAt: string; lookbackDays: number;
  filters: Record<string, unknown>; regions: string[]; industries: string[];
  countries: string[]; states: string[]; timeZones: string[]; hqRegions: string[];
  salesforceSyncStatus: string; salesforceCampaignId: string | null;
  salesforceAccountSyncStatus: string;
  salesforceAccountSyncError: string | null;
  salesforceAccountMemberCount: number;
  salesforceSyncError: string | null; salesforceSyncedAt: string | null;
  emailSendStatus: string; emailSendStartedAt: string | null;
  contactCount: number; emailAcceptedCount: number; emailFailedCount: number;
  emailSkippedCount: number; emailUnknownCount: number; emailReadyCount: number;
  callReadyCount: number; callCompletedCount: number; callFailedCount: number;
  callSkippedCount: number; contacts: CampaignContact[]; callEvents: Array<Record<string, unknown>>;
};

function prettyStatus(value: string) {
  return value.toLowerCase().replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}
function dateTime(value: string | null) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString();
}

export function CampaignDetailsWorkspace() {
  const params = useParams<{ campaignId: string }>();
  const campaignId = params.campaignId;
  const [campaign, setCampaign] = useState<Campaign | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("ALL");

  const loadCampaign = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const response = await fetch("/api/campaigns/" + encodeURIComponent(campaignId), { cache: "no-store" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Campaign details could not be loaded.");
      setCampaign(data.campaign as Campaign);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Campaign details could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, [campaignId]);

  useEffect(() => { void loadCampaign(); }, [loadCampaign]);

  const filteredContacts = useMemo(() => {
    if (!campaign) return [];
    const normalized = query.trim().toLowerCase();
    return campaign.contacts.filter((contact) => {
      const matchesQuery = !normalized || [
        contact.name, contact.email, contact.accountName ?? "", contact.id,
      ].some((value) => value.toLowerCase().includes(normalized));
      const currentStatus = campaign.channel === "EMAIL" ? contact.emailStatus : contact.callStatus;
      return matchesQuery && (statusFilter === "ALL" || currentStatus === statusFilter);
    });
  }, [campaign, query, statusFilter]);

  if (loading) return (
    <main className="campaign-detail-page">
      <div className="campaign-detail-loading"><RefreshCw size={18} className="spin" /> Loading campaign details...</div>
    </main>
  );

  if (error || !campaign) return (
    <main className="campaign-detail-page">
      <Link className="secondary-button campaign-detail-back" href="/campaigns"><ArrowLeft size={14} /> Back to campaigns</Link>
      <div className="campaign-detail-error"><XCircle size={18} /><strong>{error || "Campaign was not found."}</strong><button className="secondary-button" onClick={() => void loadCampaign()}>Try again</button></div>
    </main>
  );

  const isEmail = campaign.channel === "EMAIL";
  const syncClass = campaign.salesforceSyncStatus.toLowerCase();

  return (
    <main className="app-shell">
      <aside className="sidebar">
        <a href="/dashboard" className="side-brand" aria-label="Campaign Manager home" title="Home"><span className="brand-mark small">CM</span><span>campaign<span className="brand-light">manager</span></span></a>
        <div className="workspace-label">WORKSPACE</div>
        <Link className="nav-link" href="/dashboard"><Users size={17} /> Discover contacts</Link>
        <Link className={"nav-link " + (isEmail ? "active" : "")} href="/campaigns"><Mail size={17} /> Email campaigns</Link>
        <Link className={"nav-link " + (!isEmail ? "active" : "")} href="/calling-campaigns"><Phone size={17} /> Calling campaigns</Link>
        <Link className="nav-link" href="/reports"><BarChart3 size={17} /> Reports</Link>
        <div className="sidebar-bottom"><div className="help-link">Phase 02 · Campaign management</div></div>
      </aside>
      <section className="main-area">
        <header className="topbar">
          <div><span className="breadcrumb">Workspace</span><span className="crumb-divider">/</span><Link href={isEmail ? "/campaigns" : "/calling-campaigns"}>{isEmail ? "Email campaigns" : "Calling campaigns"}</Link><span className="crumb-divider">/</span><strong>{campaign.name}</strong></div>
          <div className="top-user"><span className="connection-dot" /> Salesforce connected</div>
        </header>
        <div className="content-wrap campaign-detail-wrap">
          <Link className="campaign-detail-back-link" href={isEmail ? "/campaigns" : "/calling-campaigns"}><ArrowLeft size={14} /> Back to {isEmail ? "email" : "calling"} campaigns</Link>
          <div className="campaign-detail-heading">
            <div>
              <p className="eyebrow">PHASE 02 · CAMPAIGN MANAGEMENT / DETAILS</p>
              <div className="campaign-detail-title"><span className="campaign-detail-channel">{isEmail ? <Mail size={20} /> : <Phone size={20} />}</span><h1>{campaign.name}</h1></div>
              <p className="subtitle">{campaign.description || (isEmail ? "Saved email campaign and recipient details." : "Saved calling campaign and recipient details.")}</p>
              <div className="campaign-detail-meta"><span><CalendarClock size={13} /> Created {dateTime(campaign.createdAt)}</span><span><Clock3 size={13} /> Updated {dateTime(campaign.updatedAt)}</span></div>
            </div>
            <button className="secondary-button" type="button" onClick={() => void loadCampaign()}><RefreshCw size={14} /> Refresh details</button>
          </div>

          <div className="campaign-detail-stats">
            <article><small>Total contacts</small><strong>{campaign.contactCount}</strong><Users size={16} /></article>
            <article><small>Associated Accounts</small><strong>{campaign.associatedAccountCount}</strong><Building2 size={16} /></article>
            {isEmail ? <>
              <article><small>Ready to send</small><strong>{campaign.emailReadyCount}</strong><Mail size={16} /></article>
              <article><small>Accepted</small><strong>{campaign.emailAcceptedCount}</strong><CheckCircle2 size={16} /></article>
              <article><small>Failed</small><strong>{campaign.emailFailedCount}</strong><XCircle size={16} /></article>
            </> : <>
              <article><small>Ready to call</small><strong>{campaign.callReadyCount}</strong><Phone size={16} /></article>
              <article><small>Completed</small><strong>{campaign.callCompletedCount}</strong><CheckCircle2 size={16} /></article>
              <article><small>Failed</small><strong>{campaign.callFailedCount}</strong><XCircle size={16} /></article>
            </>}
          </div>

          <section className="campaign-detail-card">
            <div className="campaign-detail-card-heading"><div><span className="section-kicker">CAMPAIGN INFORMATION</span><h2>Overview & Salesforce sync</h2></div><span className={"saved-sync-status " + syncClass}>{prettyStatus(campaign.salesforceSyncStatus)}</span></div>
            <div className="campaign-detail-info-grid">
              <div><small>Campaign status</small><strong>{prettyStatus(campaign.status)}</strong></div>
              <div><small>Channel</small><strong>{isEmail ? "Email" : "Calling"}</strong></div>
              <div><small>Team</small><strong>{campaign.team || "—"}</strong></div>
              <div><small>Campaign type</small><strong>{campaign.campaignType || "—"}</strong></div>
              <div><small>Salesforce Campaign ID</small><strong className="mono">{campaign.salesforceCampaignId || "Not synced yet"}</strong></div>
              <div><small>Account Campaign Members</small><strong>{campaign.salesforceAccountSyncStatus === "NOT_ENABLED" ? "Feature not enabled" : campaign.salesforceAccountSyncStatus === "COMPLETED" ? campaign.salesforceAccountMemberCount + " Accounts synced" : prettyStatus(campaign.salesforceAccountSyncStatus)}</strong></div>
              <div><small>Last Salesforce sync</small><strong>{dateTime(campaign.salesforceSyncedAt)}</strong></div>
              <div><small>Send status</small><strong>{prettyStatus(campaign.emailSendStatus)}</strong></div>
              <div><small>Engagement lookback</small><strong>{campaign.lookbackDays} days</strong></div>
            </div>
            {campaign.salesforceSyncError && <div className="campaign-detail-warning"><XCircle size={15} />{campaign.salesforceSyncError}</div>}
            {campaign.salesforceAccountSyncError && <div className="campaign-detail-warning"><XCircle size={15} />{campaign.salesforceAccountSyncError}</div>}
          </section>

          <section className="campaign-detail-card">
            <div className="campaign-detail-card-heading">
              <div>
                <span className="section-kicker">ACCOUNT COVERAGE</span>
                <h2>Accounts associated with this campaign</h2>
                <p>{campaign.associatedAccountCount} unique Salesforce Accounts derived automatically from {campaign.contactCount} campaign Contacts</p>
              </div>
              <span className="campaign-account-count"><Building2 size={14} /> {campaign.associatedAccountCount} Accounts</span>
            </div>
            {campaign.associatedAccounts.length ? (
              <div className="campaign-associated-accounts">
                {campaign.associatedAccounts.map((account) => (
                  <article key={account.salesforceAccountId} className="campaign-associated-account">
                    <span className="campaign-associated-account-icon"><Building2 size={17} /></span>
                    <div className="campaign-associated-account-main">
                      <strong>{account.accountName}</strong>
                      <small>{account.accountIndustry || "Industry not specified"} · {account.contactCount} {account.contactCount === 1 ? "Contact" : "Contacts"}</small>
                      <small className="campaign-account-id">Salesforce Account · {account.salesforceAccountId}</small>
                    </div>
                    <a href={account.salesforceUrl} target="_blank" rel="noreferrer" className="campaign-account-link">
                      Open Account <ExternalLink size={12} />
                    </a>
                  </article>
                ))}
              </div>
            ) : (
              <div className="campaign-no-accounts">
                <Building2 size={18} />
                <div><strong>No parent Accounts found</strong><small>Some selected Contacts are not linked to a Salesforce Account. Link them to an Account in Salesforce and refresh this campaign.</small></div>
              </div>
            )}
            <p className="campaign-detail-footnote">Each parent Account is included once, even when several campaign Contacts belong to the same Account. Opportunity creation can use this Account's Salesforce ID as Opportunity.AccountId.</p>
          </section>

          <section className="campaign-detail-card">
            <div className="campaign-detail-card-heading"><div><span className="section-kicker">AUDIENCE</span><h2>Saved recipients</h2><p>{filteredContacts.length} of {campaign.contacts.length} contacts shown</p></div></div>
            <div className="campaign-detail-toolbar">
              <label><Search size={15} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search contact, email, account or Salesforce ID" /></label>
              <select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}>
                <option value="ALL">All statuses</option>
                {(isEmail ? ["NOT_SENT", "SENDING", "ACCEPTED", "FAILED", "UNKNOWN", "SKIPPED"] : ["NOT_STARTED", "QUEUED", "IN_PROGRESS", "COMPLETED", "FAILED", "SKIPPED"]).map((status) => <option key={status} value={status}>{prettyStatus(status)}</option>)}
              </select>
            </div>
            <div className="campaign-detail-table-wrap">
              <table className="campaign-detail-table">
                <thead><tr><th>CONTACT</th><th>ACCOUNT</th><th>{isEmail ? "EMAIL" : "PHONE"}</th><th>STATUS</th><th>{isEmail ? "SENT AT / ERROR" : "CALL ACTIVITY"}</th><th>SALESFORCE IDs</th></tr></thead>
                <tbody>
                  {filteredContacts.map((contact) => {
                    const status = isEmail ? contact.emailStatus : contact.callStatus;
                    return <tr key={contact.id}>
                      <td><strong>{contact.name}</strong><small>{contact.id}</small></td>
                      <td><span className="campaign-detail-account"><Building2 size={12} />{contact.accountName || "—"}</span></td>
                      <td>{isEmail ? contact.email : contact.mobilePhone || contact.phone || "—"}</td>
                      <td><span className={"campaign-detail-status " + status.toLowerCase()}>{prettyStatus(status)}</span></td>
                      <td>{isEmail ? <>{dateTime(contact.emailSentAt)}{contact.emailError && <small className="campaign-detail-cell-error">{contact.emailError}</small>}</> : <>{dateTime(contact.callAttemptedAt)}{contact.callResult && <small>{contact.callResult}</small>}</>}</td>
                      <td><small>Contact: {contact.id}</small>{contact.accountId && <small>Account: {contact.accountId}</small>}{contact.campaignMemberId && <small>Member: {contact.campaignMemberId}</small>}</td>
                    </tr>;
                  })}
                  {filteredContacts.length === 0 && <tr><td colSpan={6} className="campaign-detail-no-results">No recipients match these filters.</td></tr>}
                </tbody>
              </table>
            </div>
            <p className="campaign-detail-footnote">Recipient records are read from the saved campaign. Status values reflect the latest locally recorded send, call and Salesforce sync state.</p>
          </section>

          {campaign.callEvents.length > 0 && <section className="campaign-detail-card">
            <div className="campaign-detail-card-heading"><div><span className="section-kicker">CALL HISTORY</span><h2>Orum call events</h2></div></div>
            <div className="campaign-detail-events">{campaign.callEvents.map((event, index) => <article key={String(event.eventKey ?? index)}><strong>{String(event.disposition ?? "Call event")}</strong><span>{dateTime(String(event.occurredAt ?? ""))}</span><p>{String(event.notes ?? event.error ?? "No additional notes")}</p>{typeof event.salesforceTaskId === "string" && <small>Salesforce Task: {event.salesforceTaskId}</small>}</article>)}</div>
          </section>}
        </div>
      </section>
    </main>
  );
}
