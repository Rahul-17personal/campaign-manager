"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle, BarChart3, Download, Printer, Trash2,
  FileSpreadsheet, Mail, Phone, RefreshCw, Search, ShieldCheck, Target, Users, XCircle, BriefcaseBusiness, Building2,
} from "lucide-react";

type RangeKey = "7d" | "30d" | "90d" | "all";
type CampaignStatus = "Planned" | "Pending" | "Completed";
type KpiDrilldown = "campaigns" | "recipients" | "emails" | "calls" | "opportunities" | "accounts";
const KPI_LABELS: Record<KpiDrilldown, string> = {
  campaigns: "All campaigns",
  recipients: "Campaign recipients",
  emails: "Emails accepted",
  calls: "Calls completed",
  opportunities: "Linked opportunities",
  accounts: "Accounts reached out",
};
type ReportCampaign = {
  id: string;
  name: string;
  channel: "EMAIL" | "CALL" | "OTHER";
  source: "CAMPAIGN_MANAGER" | "SALESFORCE";
  salesforceUrl: string | null;
  ownerSalesforceUserId: string;
  ownerName: string;
  salesforceMetrics: {
    members: number;
    contacts: number;
    leads: number;
    responses: number;
    numberSent: number;
    status: string | null;
    type: string | null;
    isActive: boolean | null;
    startDate: string | null;
    endDate: string | null;
  };
  team: string;
  createdBy: string;
  createdByUsername: string | null;
  campaignType: string | null;
  createdAt: string;
  updatedAt: string;
  contactCount: number;
  accountCount: number;
  opportunities: Array<{
    id: string;
    name: string;
    accountId: string | null;
    campaignId: string | null;
    stageName: string;
    isClosed: boolean;
    isWon: boolean;
    closeDate: string | null;
    salesforceUrl: string;
    association: "PRIMARY_CAMPAIGN" | "ACCOUNT";
    outcome: "OPEN" | "CLOSED_WON" | "CLOSED_LOST";
  }>;
  opportunitySummary: { total: number; open: number; closedWon: number; closedLost: number };
  email: { accepted: number; failed: number; skipped: number; uncertain: number; sending: number; notSent: number };
  calling: { completed: number; failed: number; skipped: number; queued: number; inProgress: number; notStarted: number };
  salesforceSyncStatus: string;
  salesforceCampaignId: string | null;
  cadence: null | {
    status: string;
    frequency: string;
    interval: number;
    runCount: number;
    maxRuns: number;
    nextRunAt: string | null;
    lastRunAt: string | null;
    lastRunSummary: null | {
      attemptedCount: number; acceptedCount: number; failedCount: number;
      skippedCount: number; unknownCount: number;
    };
    lastRunError: string | null;
  };
};
type ReportsData = {
  generatedAt: string;
  range: RangeKey;
  actions: {
    canUpdateStatus: boolean;
    canCreateStatus: boolean;
    canSetEndDate: boolean;
    canCreateEndDate: boolean;
    statusOptions: string[];
    canDeleteFromSalesforce: boolean;
    isCampaignManagerAdmin: boolean;
    warning: string | null;
  };
  sources: {
    campaignManagerCampaignCount: number;
    salesforceOnlyCampaignCount: number;
    salesforceCampaignsAvailable: boolean;
    warning: string | null;
    accountRollupWarning: string | null;
    opportunityWarning: string | null;
    userMetadataWarning: string | null;
  };
  scope: {
    level: "ADMIN" | "MANAGER" | "USER";
    label: string;
    roleName: string | null;
    visibleOwnerCount: number;
    allOrg: boolean;
    warning: string | null;
  };
  filters: {
    teams: string[];
    owners: Array<{ id: string; name: string; team: string }>;
  };
  appliedFilters: { team: string; owner: string };
  summary: {
    campaignCount: number;
    campaignManagerCampaignCount: number;
    salesforceOnlyCampaignCount: number;
    emailCampaignCount: number;
    callingCampaignCount: number;
    otherCampaignCount: number;
    totalContacts: number;
    accountsReachedOut: number;
    totalOpportunities: number;
    openOpportunities: number;
    closedWonOpportunities: number;
    closedLostOpportunities: number;
    salesforceResponses: number;
    salesforceSent: number;
    salesforceSyncedCampaigns: number;
    salesforcePendingCampaigns: number;
    salesforcePartialCampaigns: number;
    salesforceFailedCampaigns: number;
    activeCadences: number;
    pausedCadences: number;
    completedCadences: number;
  };
  email: { accepted: number; failed: number; skipped: number; uncertain: number; sending: number; notSent: number };
  calling: { completed: number; failed: number; skipped: number; queued: number; inProgress: number; notStarted: number };
  teams: Array<{ team: string; campaigns: number; contacts: number; emailCampaigns: number; callingCampaigns: number; opportunities: number; openOpportunities: number; closedWonOpportunities: number; closedLostOpportunities: number }>;
  campaigns: ReportCampaign[];
  dataNotes: string[];
};

const number = (value: number) => new Intl.NumberFormat("en-IN").format(value);
const dateTime = (value: string | null) => {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString();
};
const statusText = (value: string) => value.toLowerCase().replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
const csvCell = (value: unknown) => '"' + String(value ?? "").replaceAll('"', '""') + '"';

export function ReportsWorkspace({ username }: { username: string }) {
  const [range, setRange] = useState<RangeKey>("all");
  const [team, setTeam] = useState("");
  const [owner, setOwner] = useState("");
  const [data, setData] = useState<ReportsData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [query, setQuery] = useState("");
  const [activeKpi, setActiveKpi] = useState<KpiDrilldown | null>(null);
  const [busyCampaignId, setBusyCampaignId] = useState<string | null>(null);

  const loadReport = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const params = new URLSearchParams({ range });
      if (team) params.set("team", team);
      if (owner) params.set("owner", owner);
      const response = await fetch("/api/reports?" + params.toString(), { cache: "no-store" });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Reports could not be loaded.");
      setData(result as ReportsData);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Reports could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, [range, team, owner]);

  useEffect(() => { void loadReport(); }, [loadReport]);

  useEffect(() => {
    if (!data) return;
    if (team && !data.filters.teams.includes(team)) setTeam("");
    if (owner && !data.filters.owners.some((item) => item.id === owner)) setOwner("");
  }, [data, team, owner]);

  const visibleCampaigns = useMemo(() => {
    if (!data) return [];
    const term = query.trim().toLowerCase();
    return data.campaigns.filter((campaign) => {
      const matchesKpi = !activeKpi
        || activeKpi === "campaigns"
        || (activeKpi === "recipients" && campaign.contactCount > 0)
        || (activeKpi === "emails" && campaign.email.accepted > 0)
        || (activeKpi === "calls" && campaign.calling.completed > 0)
        || (activeKpi === "opportunities" && campaign.opportunitySummary.total > 0)
        || (activeKpi === "accounts" && campaign.accountCount > 0);
      const matchesSearch = !term || [
        campaign.name, campaign.team, campaign.createdBy, campaign.createdByUsername ?? "",
        campaign.ownerName, campaign.channel, campaign.campaignType ?? "",
        campaign.salesforceMetrics.status ?? "", campaign.source,
      ].some((value) => value.toLowerCase().includes(term));
      return matchesKpi && matchesSearch;
    });
  }, [data, query, activeKpi]);

  function selectKpi(kpi: KpiDrilldown) {
    setActiveKpi(kpi);
    setQuery("");
    window.requestAnimationFrame(() => {
      document.getElementById("campaign-register")?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  }

  function exportCsv() {
    if (!data) return;
    const headers = [
      "Campaign", "Source", "Channel", "Team", "Owner", "Created by", "Creator username", "Created at", "Recipients", "Unique Accounts", "Opportunities", "Open opportunities", "Closed won opportunities", "Closed lost opportunities", "Salesforce contacts", "Salesforce leads", "Salesforce responses", "Salesforce number sent",
      "Email accepted (current status)", "Email failed", "Email skipped", "Email uncertain",
      "Calls completed", "Calls failed", "Campaign status", "Campaign end date", "Salesforce sync status",
      "Cadence status", "Cadence run count", "Cadence max runs", "Next cadence run",
    ];
    const rows = visibleCampaigns.map((campaign) => [
      campaign.name, campaign.source, campaign.channel, campaign.team, campaign.ownerName, campaign.createdBy, campaign.createdByUsername ?? "", campaign.createdAt, campaign.contactCount, campaign.accountCount, campaign.opportunitySummary.total, campaign.opportunitySummary.open, campaign.opportunitySummary.closedWon, campaign.opportunitySummary.closedLost, campaign.salesforceMetrics.contacts, campaign.salesforceMetrics.leads, campaign.salesforceMetrics.responses, campaign.salesforceMetrics.numberSent,
      campaign.email.accepted, campaign.email.failed, campaign.email.skipped, campaign.email.uncertain,
      campaign.calling.completed, campaign.calling.failed, campaign.salesforceMetrics.status ?? "", campaign.salesforceMetrics.endDate ?? "", campaign.salesforceSyncStatus,
      campaign.cadence?.status ?? "", campaign.cadence?.runCount ?? "", campaign.cadence?.maxRuns ?? "",
      campaign.cadence?.nextRunAt ?? "",
    ]);
    const csv = [headers, ...rows].map((row) => row.map(csvCell).join(",")).join("\r\n");
    const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "campaign-manager-report-" + range + ".csv";
    anchor.click();
    URL.revokeObjectURL(url);
  }

  function localCalendarDate() {
    const now = new Date();
    const year = now.getFullYear();
    const month = String(now.getMonth() + 1).padStart(2, "0");
    const day = String(now.getDate()).padStart(2, "0");
    return year + "-" + month + "-" + day;
  }

  async function changeCampaignStatus(campaign: ReportCampaign, status: CampaignStatus) {
    setBusyCampaignId(campaign.id);
    setError("");
    setNotice("");
    try {
      const response = await fetch("/api/campaigns/" + encodeURIComponent(campaign.id) + "/lifecycle", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          status,
          ...(status === "Completed" ? { completedOn: localCalendarDate() } : {}),
        }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Campaign status could not be updated.");
      setNotice(result.message || "Campaign status updated.");
      await loadReport();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Campaign status could not be updated.");
    } finally {
      setBusyCampaignId(null);
    }
  }

  async function deleteCampaign(campaign: ReportCampaign) {
    const remoteDelete = campaign.source === "SALESFORCE" || Boolean(campaign.salesforceCampaignId);
    const confirmation = remoteDelete
      ? "Delete \"" + campaign.name + "\" from Salesforce and Campaign Manager? Salesforce may also remove related campaign events, tasks and attachments. Continue only if you are sure."
      : "Delete the unsynced campaign \"" + campaign.name + "\" from Campaign Manager? There is no linked Salesforce Campaign record.";
    if (!window.confirm(confirmation)) return;

    setBusyCampaignId(campaign.id);
    setError("");
    setNotice("");
    try {
      const response = await fetch("/api/campaigns/" + encodeURIComponent(campaign.id), { method: "DELETE" });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Campaign could not be deleted.");
      setNotice(result.message || "Campaign deleted.");
      await loadReport();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Campaign could not be deleted.");
    } finally {
      setBusyCampaignId(null);
    }
  }

  const summary = data?.summary;
  const emailTotal = data ? data.email.accepted + data.email.failed + data.email.skipped + data.email.uncertain + data.email.sending + data.email.notSent : 0;
  const callTotal = data ? data.calling.completed + data.calling.failed + data.calling.skipped + data.calling.queued + data.calling.inProgress + data.calling.notStarted : 0;
  const maxTeamContacts = Math.max(1, ...(data?.teams.map((team) => team.contacts) ?? [1]));

  return (
    <main className="app-shell">
      <aside className="sidebar">
        <a href="/dashboard" className="side-brand" aria-label="Campaign Manager home" title="Home"><span className="brand-mark small">CM</span><span>campaign<span className="brand-light">manager</span></span></a>
        <div className="workspace-label">WORKSPACE</div>
        <Link className="nav-link" href="/dashboard"><Users size={17} /> Discover contacts</Link>
        <Link className="nav-link" href="/campaigns"><Mail size={17} /> Email campaigns</Link>
        <Link className="nav-link" href="/calling-campaigns"><Phone size={17} /> Calling campaigns</Link>
        <Link className="nav-link active" href="/reports"><BarChart3 size={17} /> Reports</Link>
        <div className="sidebar-bottom">
          <div className="help-link">Manager reporting</div>
          <div className="user-chip"><div className="avatar">{username.slice(0, 1).toUpperCase()}</div><div className="user-meta"><strong>{username}</strong><small>Salesforce connected</small></div></div>
        </div>
      </aside>

      <section className="main-area">
        <header className="topbar">
          <div><span className="breadcrumb">Workspace</span><span className="crumb-divider">/</span><strong>Reports</strong></div>
          <div className="top-user"><span className="connection-dot" /> Salesforce connected</div>
        </header>

        <div className="content-wrap reports-wrap">
          <div className="reports-heading">
            <div>
              <p className="eyebrow">MANAGEMENT · PERFORMANCE & ACTIVITY</p>
              <h1>Campaign reports</h1>
              <p className="subtitle">A management overview of campaign reach, email and calling outcomes, cadence activity, and Salesforce sync health.</p>
            </div>
            <div className="reports-heading-actions">
              {data?.scope.level !== "USER" && (
                <>
                  <select aria-label="Filter reports by team" value={team} onChange={(event) => { setTeam(event.target.value); setOwner(""); }}>
                    <option value="">All teams</option>
                    {data?.filters.teams.map((item) => <option key={item} value={item}>{item}</option>)}
                  </select>
                  <select aria-label="Filter reports by campaign owner" value={owner} onChange={(event) => setOwner(event.target.value)}>
                    <option value="">All campaign owners</option>
                    {data?.filters.owners.filter((item) => !team || item.team === team).map((item) => <option key={item.id} value={item.id}>{item.name} · {item.team}</option>)}
                  </select>
                </>
              )}
              <select aria-label="Report date range" value={range} onChange={(event) => setRange(event.target.value as RangeKey)}>
                <option value="all">All time</option>
                <option value="7d">Last 7 days</option>
                <option value="30d">Last 30 days</option>
                <option value="90d">Last 90 days</option>
              </select>
              <button className="secondary-button" type="button" onClick={() => void loadReport()} disabled={loading}>
                <RefreshCw size={14} className={loading ? "spin" : ""} /> Refresh
              </button>
              <button className="secondary-button" type="button" onClick={() => window.print()} disabled={!data || loading}>
                <Printer size={14} /> Print / PDF
              </button>
              <button className="primary-button" type="button" onClick={exportCsv} disabled={!data || loading}>
                <Download size={14} /> Export CSV
              </button>
            </div>
          </div>

          <div className="reports-context-strip">
            <div><ShieldCheck size={15} /><span>{data ? "Report scope: " + data.scope.label : "Resolving Salesforce reporting access..."}</span></div>
            <small>{data ? "Generated " + dateTime(data.generatedAt) : "Loading report data..."}</small>
          </div>

          {data?.scope.warning && <div className="alert warning"><ShieldCheck size={16} />{data.scope.warning}</div>}
          {data?.sources.warning && <div className="alert warning"><AlertTriangle size={16} />Salesforce Campaign records could not be loaded: {data.sources.warning}. Check Campaign object Read access and, for organisation-wide administrator reporting, View All Records.</div>}
          {data?.sources.accountRollupWarning && <div className="alert warning"><AlertTriangle size={16} />Some Salesforce-native campaign Account counts may be incomplete: {data.sources.accountRollupWarning}</div>}
          {data?.sources.opportunityWarning && <div className="alert warning"><AlertTriangle size={16} />Opportunity data may be incomplete: {data.sources.opportunityWarning}. Check Opportunity object Read access, field-level access and Salesforce record sharing.</div>}
          {data?.sources.userMetadataWarning && <div className="alert warning"><AlertTriangle size={16} />Some Salesforce team and owner metadata could not be loaded: {data.sources.userMetadataWarning}. Check User visibility and View All Users.</div>}
          {data?.actions.warning && <div className="alert warning"><AlertTriangle size={16} />{data.actions.warning}</div>}
          {error && <div className="alert error"><XCircle size={16} />{error}</div>}
          {notice && <div className="alert success" role="status"><ShieldCheck size={16} />{notice}</div>}

          {loading && !data ? (
            <div className="reports-loading"><RefreshCw size={18} className="spin" /> Building your campaign report...</div>
          ) : data && summary ? (
            <>
              <div className="reports-kpi-grid">
                <button type="button" className={"reports-kpi-card" + (activeKpi === "campaigns" ? " is-selected" : "")} aria-pressed={activeKpi === "campaigns"} aria-label="Show all campaigns in the campaign register" onClick={() => selectKpi("campaigns")}>
                  <span className="reports-kpi-icon blue"><BarChart3 size={17} /></span>
                  <small>Campaigns created</small>
                  <strong>{number(summary.campaignCount)}</strong>
                  <em>{number(summary.campaignManagerCampaignCount)} Campaign Manager · {number(summary.salesforceOnlyCampaignCount)} Salesforce-native</em>
                </button>
                <button type="button" className={"reports-kpi-card" + (activeKpi === "recipients" ? " is-selected" : "")} aria-pressed={activeKpi === "recipients"} aria-label="Show campaigns with recipients" onClick={() => selectKpi("recipients")}>
                  <span className="reports-kpi-icon violet"><Users size={17} /></span>
                  <small>Campaign recipients</small>
                  <strong>{number(summary.totalContacts)}</strong>
                  <em>Salesforce Campaign Contact + Lead members; not unique people</em>
                </button>
                <button type="button" className={"reports-kpi-card" + (activeKpi === "emails" ? " is-selected" : "")} aria-pressed={activeKpi === "emails"} aria-label="Show campaigns with accepted emails" onClick={() => selectKpi("emails")}>
                  <span className="reports-kpi-icon green"><Mail size={17} /></span>
                  <small>Emails accepted</small>
                  <strong>{number(data.email.accepted)}</strong>
                  <em>{number(data.email.failed)} failed · {number(data.email.uncertain)} uncertain</em>
                </button>
                <button type="button" className={"reports-kpi-card" + (activeKpi === "calls" ? " is-selected" : "")} aria-pressed={activeKpi === "calls"} aria-label="Show campaigns with completed calls" onClick={() => selectKpi("calls")}>
                  <span className="reports-kpi-icon amber"><Phone size={17} /></span>
                  <small>Calls completed</small>
                  <strong>{number(data.calling.completed)}</strong>
                  <em>{number(data.calling.failed)} failed · {number(data.calling.queued)} queued</em>
                </button>
                <button type="button" className={"reports-kpi-card" + (activeKpi === "opportunities" ? " is-selected" : "")} aria-pressed={activeKpi === "opportunities"} aria-label="Show campaigns with linked opportunities" onClick={() => selectKpi("opportunities")}>
                  <span className="reports-kpi-icon violet"><BriefcaseBusiness size={17} /></span>
                  <small>Linked opportunities</small>
                  <strong>{number(summary.totalOpportunities)}</strong>
                  <em>{number(summary.closedWonOpportunities)} Closed Won · {number(summary.openOpportunities)} Open · {number(summary.closedLostOpportunities)} Closed Lost</em>
                </button>
                <button type="button" className={"reports-kpi-card" + (activeKpi === "accounts" ? " is-selected" : "")} aria-pressed={activeKpi === "accounts"} aria-label="Show campaigns with associated Accounts" onClick={() => selectKpi("accounts")}>
                  <span className="reports-kpi-icon green"><Building2 size={17} /></span>
                  <small>Accounts reached out</small>
                  <strong>{number(summary.accountsReachedOut)}</strong>
                  <em>Unique Accounts across the selected campaign scope</em>
                </button>
              </div>

              <div className="reports-section-grid">
                <section className="reports-card">
                  <div className="reports-card-heading">
                    <div><span className="section-kicker">EMAIL PERFORMANCE</span><h2>Recipient status</h2></div>
                    <span className="reports-card-total">{number(emailTotal)} recipients</span>
                  </div>
                  {[
                    { label: "Accepted by Outlook", value: data.email.accepted, tone: "green" },
                    { label: "Failed", value: data.email.failed, tone: "red" },
                    { label: "Skipped by eligibility", value: data.email.skipped, tone: "amber" },
                    { label: "Uncertain · review required", value: data.email.uncertain, tone: "violet" },
                    { label: "Sending", value: data.email.sending, tone: "blue" },
                    { label: "Not sent yet", value: data.email.notSent, tone: "slate" },
                  ].map((item) => (
                    <div className="reports-bar-row" key={item.label}>
                      <div><span>{item.label}</span><strong>{number(item.value)}</strong></div>
                      <div className="reports-bar-track"><span className={"reports-bar-fill " + item.tone} style={{ width: (emailTotal ? item.value / emailTotal * 100 : 0) + "%" }} /></div>
                    </div>
                  ))}
                  <p className="reports-footnote">Accepted / failed statuses are tracked for sends run through Campaign Manager. Salesforce-native campaigns are shown in the campaign register using Salesforce sent and response totals.</p>
                </section>

                <section className="reports-card">
                  <div className="reports-card-heading">
                    <div><span className="section-kicker">CALLING PERFORMANCE</span><h2>Call queue status</h2></div>
                    <span className="reports-card-total">{number(callTotal)} recipients</span>
                  </div>
                  {[
                    { label: "Completed", value: data.calling.completed, tone: "green" },
                    { label: "Failed", value: data.calling.failed, tone: "red" },
                    { label: "Skipped", value: data.calling.skipped, tone: "amber" },
                    { label: "Queued", value: data.calling.queued, tone: "blue" },
                    { label: "In progress", value: data.calling.inProgress, tone: "violet" },
                    { label: "Not started", value: data.calling.notStarted, tone: "slate" },
                  ].map((item) => (
                    <div className="reports-bar-row" key={item.label}>
                      <div><span>{item.label}</span><strong>{number(item.value)}</strong></div>
                      <div className="reports-bar-track"><span className={"reports-bar-fill " + item.tone} style={{ width: (callTotal ? item.value / callTotal * 100 : 0) + "%" }} /></div>
                    </div>
                  ))}
                  <p className="reports-footnote">Call outcomes are tracked for campaigns run through Campaign Manager. Salesforce-native campaign membership and response totals are shown separately in the register.</p>
                </section>
              </div>

              <div className="reports-section-grid reports-lower-grid">
                <section className="reports-card">
                  <div className="reports-card-heading">
                    <div><span className="section-kicker">SALESFORCE ROLE BREAKDOWN</span><h2>Campaigns by team</h2></div>
                    <span className="reports-card-total">{number(data.teams.length)} teams</span>
                  </div>
                  {data.teams.length ? (
                    <div className="reports-team-list">
                      {data.teams.map((team) => (
                        <div className="reports-team-row" key={team.team}>
                          <div className="reports-team-heading"><strong>{team.team}</strong><span>{number(team.campaigns)} campaigns · {number(team.contacts)} members</span></div>
                          <div className="reports-bar-track"><span className="reports-bar-fill blue" style={{ width: (team.contacts / maxTeamContacts * 100) + "%" }} /></div>
                          <small>{number(team.emailCampaigns)} email · {number(team.callingCampaigns)} calling · {number(team.opportunities)} opportunities · {number(team.closedWonOpportunities)} won</small>
                        </div>
                      ))}
                    </div>
                  ) : <div className="reports-empty-small">No team data in this period.</div>}
                </section>

                <section className="reports-card">
                  <div className="reports-card-heading">
                    <div><span className="section-kicker">OPERATIONAL HEALTH</span><h2>Salesforce & cadence</h2></div>
                    <span className="reports-card-total"><Target size={13} /> Live summary</span>
                  </div>
                  <div className="reports-health-grid">
                    <div><small>Synced to Salesforce</small><strong className="green-text">{number(summary.salesforceSyncedCampaigns)}</strong></div>
                    <div><small>Pending sync</small><strong>{number(summary.salesforcePendingCampaigns)}</strong></div>
                    <div><small>Partial sync</small><strong className="amber-text">{number(summary.salesforcePartialCampaigns)}</strong></div>
                    <div><small>Failed sync</small><strong className="red-text">{number(summary.salesforceFailedCampaigns)}</strong></div>
                    <div><small>Active cadences</small><strong className="green-text">{number(summary.activeCadences)}</strong></div>
                    <div><small>Paused cadences</small><strong>{number(summary.pausedCadences)}</strong></div>
                    <div><small>Completed cadences</small><strong>{number(summary.completedCadences)}</strong></div>
                  </div>
                </section>
              </div>

              <section id="campaign-register" className="reports-card reports-campaign-table-card">
                <div className="reports-card-heading reports-table-heading">
                  <div>
                    <span className="section-kicker">CAMPAIGN REGISTER</span>
                    <h2>Campaign performance</h2>
                    <p>{number(visibleCampaigns.length)} of {number(data.campaigns.length)} campaigns{activeKpi ? " · " + KPI_LABELS[activeKpi] : ""}</p>
                  </div>
                  <div className="reports-table-tools">
                    {activeKpi && <button type="button" className="reports-filter-clear" onClick={() => setActiveKpi(null)}>Clear KPI filter <XCircle size={12} /></button>}
                    <label className="reports-search"><Search size={14} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search campaign, team or channel" /></label>
                  </div>
                </div>
                <div className="reports-table-wrap">
                  <table className="reports-table">
                    <thead><tr><th>CAMPAIGN</th><th>SOURCE</th><th>TEAM</th><th>OWNER / CREATED BY</th><th>MEMBERS</th><th>ACCOUNTS</th><th>OPPORTUNITIES</th><th>EMAIL / CALL OUTCOME</th><th>CAMPAIGN STATUS</th><th>SALESFORCE SYNC</th><th>CADENCE</th><th>CREATED</th><th>ACTIONS</th></tr></thead>
                    <tbody>
                      {visibleCampaigns.map((campaign) => (
                        <tr key={campaign.id}>
                          <td>{campaign.source === "SALESFORCE" && campaign.salesforceUrl
                            ? <a href={campaign.salesforceUrl} target="_blank" rel="noreferrer" className="reports-campaign-link"><strong>{campaign.name}</strong><small>{campaign.salesforceMetrics.type ?? "Salesforce campaign"} · Open in Salesforce ↗</small></a>
                            : <Link href={"/campaigns/" + encodeURIComponent(campaign.id)} className="reports-campaign-link"><strong>{campaign.name}</strong><small>{campaign.channel === "EMAIL" ? "Email campaign" : "Calling campaign"}</small></Link>}</td>
                          <td><span className={"reports-status " + (campaign.source === "SALESFORCE" ? "completed" : "pending")}>{campaign.source === "SALESFORCE" ? "Salesforce" : "Campaign Manager"}</span></td>
                          <td>{campaign.team}</td>
                          <td><strong>{campaign.ownerName}</strong>{campaign.createdBy !== campaign.ownerName && <small>Created by {campaign.createdBy}</small>}{campaign.createdByUsername && campaign.createdByUsername !== campaign.createdBy && <small>{campaign.createdByUsername}</small>}</td>
                          <td><strong>{number(campaign.contactCount)}</strong><small>{number(campaign.salesforceMetrics.contacts)} contacts · {number(campaign.salesforceMetrics.leads)} leads</small></td>
                          <td><strong>{number(campaign.accountCount)}</strong><small>Unique parent Accounts</small></td>
                          <td>
                            {data.sources.opportunityWarning ? (
                              <span className="reports-muted">Unavailable</span>
                            ) : (
                              <>
                                <strong>{number(campaign.opportunitySummary.total)} total</strong>
                                <small>{number(campaign.opportunitySummary.closedWon)} Closed Won · {number(campaign.opportunitySummary.open)} Open · {number(campaign.opportunitySummary.closedLost)} Closed Lost</small>
                                {campaign.opportunities.length > 0 && (
                                  <details className="reports-opportunity-details" open={activeKpi === "opportunities"}>
                                    <summary>View opportunities</summary>
                                    <div className="reports-opportunity-list">
                                      {campaign.opportunities.map((opportunity) => (
                                        <a key={opportunity.id} href={opportunity.salesforceUrl} target="_blank" rel="noreferrer" className="reports-opportunity-item">
                                          <span className="reports-opportunity-item-main">
                                            <strong>{opportunity.name}</strong>
                                            <small>{opportunity.stageName}{opportunity.closeDate ? " · Close " + new Date(opportunity.closeDate + "T00:00:00").toLocaleDateString() : ""}</small>
                                            <small>{opportunity.association === "PRIMARY_CAMPAIGN" ? "Primary Campaign Source" : "Associated Account"}</small>
                                          </span>
                                          <span className={"reports-opportunity-outcome " + opportunity.outcome.toLowerCase().replaceAll("_", "-")}>
                                            {opportunity.outcome === "CLOSED_WON" ? "Closed Won" : opportunity.outcome === "CLOSED_LOST" ? "Closed Lost" : "Open"}
                                          </span>
                                        </a>
                                      ))}
                                    </div>
                                  </details>
                                )}
                              </>
                            )}
                          </td>
                          <td>{campaign.source === "SALESFORCE"
                            ? <><strong>{number(campaign.salesforceMetrics.responses)} responses</strong><small>{number(campaign.salesforceMetrics.numberSent)} sent · {campaign.salesforceMetrics.status ?? "Status not set"}</small></>
                            : campaign.channel === "EMAIL"
                              ? <><strong>{number(campaign.email.accepted)} accepted</strong><small>{number(campaign.email.failed)} failed · {number(campaign.email.skipped)} skipped</small></>
                              : <><strong>{number(campaign.calling.completed)} completed</strong><small>{number(campaign.calling.failed)} failed · {number(campaign.calling.queued)} queued</small></>}</td>
                          <td>
                            {(campaign.source === "CAMPAIGN_MANAGER" && !campaign.salesforceCampaignId
                              ? data.actions.canCreateStatus
                              : data.actions.canUpdateStatus) ? (
                              <select
                                className="reports-status-select"
                                aria-label={"Change status for " + campaign.name}
                                value={campaign.salesforceMetrics.status ?? ""}
                                disabled={busyCampaignId === campaign.id}
                                onChange={(event) => {
                                  const next = event.target.value;
                                  const normalized = next.toLowerCase();
                                  if (normalized === "planned" || normalized === "pending" || normalized === "completed") {
                                    const canonical = normalized === "planned" ? "Planned" : normalized === "pending" ? "Pending" : "Completed";
                                    void changeCampaignStatus(campaign, canonical);
                                  }
                                }}
                                title={campaign.salesforceMetrics.endDate ? "End date: " + campaign.salesforceMetrics.endDate : "Select a Salesforce campaign status"}
                              >
                                {!campaign.salesforceMetrics.status && <option value="">Select status</option>}
                                {campaign.salesforceMetrics.status && !data.actions.statusOptions.includes(campaign.salesforceMetrics.status) && (
                                  <option value={campaign.salesforceMetrics.status}>{campaign.salesforceMetrics.status}</option>
                                )}
                                {data.actions.statusOptions.map((status) => (
                                  <option key={status} value={status} disabled={status === "Completed" && !(campaign.source === "CAMPAIGN_MANAGER" && !campaign.salesforceCampaignId ? data.actions.canCreateEndDate : data.actions.canSetEndDate)}>{status}</option>
                                ))}
                              </select>
                            ) : (
                              <span className="reports-status">{campaign.salesforceMetrics.status ?? campaign.salesforceSyncStatus}</span>
                            )}
                            {campaign.salesforceMetrics.endDate && <small className="reports-end-date">End date · {campaign.salesforceMetrics.endDate}</small>}
                            {busyCampaignId === campaign.id && <small className="reports-action-progress">Saving…</small>}
                          </td>
                          <td>{campaign.source === "SALESFORCE"
                            ? <span className="reports-status completed">In Salesforce</span>
                            : <span className={"reports-status " + campaign.salesforceSyncStatus.toLowerCase()}>{statusText(campaign.salesforceSyncStatus)}</span>}</td>
                          <td>{campaign.cadence ? <span className={"reports-status " + campaign.cadence.status.toLowerCase()}>{statusText(campaign.cadence.status)}</span> : <span className="reports-muted">—</span>}</td>
                          <td>{new Date(campaign.createdAt).toLocaleDateString()}</td>
                          <td>
                            {data.actions.isCampaignManagerAdmin ? (
                              <button
                                type="button"
                                className="reports-delete-button"
                                disabled={busyCampaignId === campaign.id || ((campaign.source === "SALESFORCE" || Boolean(campaign.salesforceCampaignId)) && !data.actions.canDeleteFromSalesforce)}
                                title={(campaign.source === "SALESFORCE" || Boolean(campaign.salesforceCampaignId)) && !data.actions.canDeleteFromSalesforce ? "Salesforce Campaign Delete permission and Marketing User access are required." : "Delete campaign"}
                                onClick={() => void deleteCampaign(campaign)}
                              >
                                <Trash2 size={13} /> Delete
                              </button>
                            ) : <span className="reports-muted">—</span>}
                          </td>
                        </tr>
                      ))}
                      {!visibleCampaigns.length && <tr><td colSpan={13} className="reports-no-results">No campaigns match this search.</td></tr>}
                    </tbody>
                  </table>
                </div>
              </section>

              <section className="reports-notes">
                <div><AlertTriangle size={16} /><strong>How to interpret this report</strong></div>
                <ul>
                  <li>Period filtering is based on campaign creation date, not email send date or call date.</li>
                  <li>Campaign recipient totals count memberships. A Contact in two campaigns is counted twice.</li>
                  <li>Opportunity counts include records whose Primary Campaign Source is this Campaign or whose Account belongs to the Campaign audience. The same Opportunity can appear against more than one Campaign when Accounts are shared.</li>
                  <li>Closed Won / Closed Lost are classified using Salesforce Opportunity IsWon and IsClosed values, so custom Stage labels are handled correctly. These are linked-opportunity counts, not Salesforce Campaign Influence attribution.</li>
                  <li>“Accepted by Outlook” confirms the connector action was accepted; it does not prove inbox delivery.</li>
                  <li>Campaign status changes update Salesforce. Selecting Completed records the local completion date as Salesforce Campaign End Date.</li><li>Only Campaign Manager administrators can delete campaigns; synced records are deleted in Salesforce and the local campaign register.</li><li>The campaign register combines Campaign Manager batches with Salesforce Campaign records. Linked records are de-duplicated by Salesforce Campaign ID.</li><li>Salesforce-native campaign members, sent and response totals come from Salesforce Campaign summary fields; email acceptance and calling outcomes are only tracked for actions executed through Campaign Manager.</li>
                </ul>
              </section>
            </>
          ) : (
            <div className="reports-empty"><FileSpreadsheet size={24} /><strong>No report data available</strong><span>Create or save a campaign to start building manager reports.</span></div>
          )}
        </div>
      </section>
    </main>
  );
}
