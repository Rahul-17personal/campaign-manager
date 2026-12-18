"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, Clock3, Download, ExternalLink, Phone, RefreshCw, Users, X } from "lucide-react";

type CallContact = {
  id: string;
  name: string;
  accountName: string | null;
  email: string;
  mobilePhone: string;
  status: "NOT_STARTED" | "QUEUED" | "IN_PROGRESS" | "COMPLETED" | "FAILED" | "SKIPPED";
  result: string | null;
};
type CallHistory = {
  eventKey: string;
  contactId: string;
  contactName: string;
  occurredAt: string;
  disposition: string;
  durationSeconds: number | null;
  salesforceTaskId: string | null;
  status: "COMPLETED" | "FAILED";
  error: string | null;
};
type OrumSettings = {
  enabled: boolean;
  signingKeyConfigured: boolean;
  webhookUrl: string;
  webhookRequiresPublicHttps: boolean;
  event: string;
};
type QueueData = {
  campaign: { id: string; name: string; salesforceCampaignId: string; lookbackDays: number };
  totalCount: number;
  readyCount: number;
  completedCount: number;
  failedCount: number;
  excluded: Array<{ id: string; name: string; reasons: string[] }>;
  contacts: CallContact[];
  callHistory: CallHistory[];
  message: string;
};

export function CallingQueueDialog({
  campaignId,
  onClose,
}: {
  campaignId: string;
  onClose: () => void;
}) {
  const [data, setData] = useState<QueueData | null>(null);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [orumSettings, setOrumSettings] = useState<OrumSettings | null>(null);

  const loadQueue = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const response = await fetch("/api/campaigns/" + encodeURIComponent(campaignId) + "/call-queue", {
        cache: "no-store",
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Calling queue could not be loaded.");
      setData(result as QueueData);
      setNotice(result.message || "");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Calling queue could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, [campaignId]);

  useEffect(() => { void loadQueue(); }, [loadQueue]);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/integrations/orum/status", { cache: "no-store" })
      .then(async (response) => {
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || "Orum setup status could not be loaded.");
        if (!cancelled) setOrumSettings(result as OrumSettings);
      })
      .catch(() => {
        if (!cancelled) setOrumSettings(null);
      });
    return () => { cancelled = true; };
  }, []);

  async function copyWebhookUrl() {
    if (!orumSettings?.webhookUrl) return;
    try {
      await navigator.clipboard.writeText(orumSettings.webhookUrl);
      setNotice("Orum webhook URL copied.");
    } catch {
      setError("Could not copy the webhook URL. Select and copy it manually.");
    }
  }



  async function exportForOrum() {
    if (exporting) return;
    setExporting(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch("/api/campaigns/" + encodeURIComponent(campaignId) + "/orum-export", {
        cache: "no-store",
      });
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.error || "Orum CSV export failed.");
      }
      const blob = await response.blob();
      const disposition = response.headers.get("content-disposition") || "";
      const filename = disposition.match(/filename="([^"]+)"/i)?.[1] || "campaign-manager-orum.csv";
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = filename;
      link.click();
      URL.revokeObjectURL(url);
      const count = response.headers.get("x-orum-export-count") || "eligible";
      const excluded = response.headers.get("x-orum-excluded-count") || "0";
      setNotice("Exported " + count + " uncalled Contacts for Orum. " + excluded + " Contact(s) were excluded by the latest Salesforce check.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Orum CSV export failed.");
    } finally {
      setExporting(false);
    }
  }

  return (
    <div className="calling-queue-overlay" role="presentation" onMouseDown={(event) => {
      if (event.target === event.currentTarget) onClose();
    }}>
      <section className="calling-queue-dialog" role="dialog" aria-modal="true" aria-labelledby="calling-queue-title">
        <header className="calling-queue-header">
          <div>
            <div className="section-kicker"><Phone size={14} /> ORUM · CALLING CAMPAIGN</div>
            <h2 id="calling-queue-title">{data?.campaign.name || "Calling campaign"}</h2>
            <p>Live Salesforce eligibility is checked before exporting contacts to your Orum dialer.</p>
          </div>
          <button className="icon-button" type="button" onClick={onClose} aria-label="Close call queue"><X size={18} /></button>
        </header>

        {error && <div className="calling-queue-alert error"><AlertTriangle size={15} /> {error}</div>}
        {notice && !error && <div className="calling-queue-alert success"><CheckCircle2 size={15} /> {notice}</div>}

        {loading ? (
          <div className="calling-queue-loading"><RefreshCw size={18} className="spin" /> Rechecking Salesforce MobilePhone and Do Not Call status...</div>
        ) : data ? (
          <>
            <div className="calling-queue-stats">
              <div><small>Total saved</small><strong>{data.totalCount}</strong></div>
              <div><small>Ready for Orum</small><strong>{data.readyCount}</strong></div>
              <div><small>Calls completed</small><strong>{data.completedCount}</strong></div>
              <div><small>Call logging errors</small><strong>{data.failedCount}</strong></div>
            </div>

            <div className="calling-queue-orum-guide">
              <div><Phone size={15} /><strong>Connect this list to Orum</strong></div>
              <p>Export the CSV, then in Orum open <b>Search Lists → Google CSV</b> and upload it. Keep the <code>SalesforceContactId</code> and <code>CampaignManagerCampaignId</code> columns: Orum returns these columns in its webhook so Campaign Manager can match every call to the correct Salesforce Contact and campaign.</p>
              <small>Orum receives and places the calls in its own dialer. Campaign Manager receives the call disposition afterward and logs it to Salesforce.</small>
              {orumSettings && (
                <div className="calling-queue-webhook-config">
                  <div><strong>Disposition webhook</strong><span className={orumSettings.enabled && orumSettings.signingKeyConfigured ? "ready" : "pending"}>{orumSettings.enabled && orumSettings.signingKeyConfigured ? "Server configured" : "Needs server configuration"}</span></div>
                  <code>{orumSettings.webhookUrl}</code>
                  <button className="secondary-button" type="button" onClick={copyWebhookUrl}>Copy webhook URL</button>
                  {orumSettings.webhookRequiresPublicHttps && <small className="webhook-warning">This address is local or HTTP. Orum cannot reach localhost. Use a public HTTPS tunnel for local testing or your public HTTPS AWS application URL.</small>}
                </div>
              )}
            </div>

            {data.excluded.length > 0 && (
              <div className="calling-queue-excluded">
                <strong><AlertTriangle size={14} /> {data.excluded.length} Contact(s) excluded after the latest Salesforce check</strong>
                {data.excluded.slice(0, 6).map((contact) => (
                  <span key={contact.id}><b>{contact.name}</b>: {contact.reasons.join(" ")}</span>
                ))}
                {data.excluded.length > 6 && <small>And {data.excluded.length - 6} more excluded.</small>}
              </div>
            )}

            <div className="calling-queue-toolbar">
              <div><Users size={14} /> <strong>Ready Contacts</strong><span>{data.contacts.length} currently eligible and not yet completed</span></div>
              <div>
                <button className="secondary-button" type="button" onClick={() => void loadQueue()} disabled={loading || exporting}>
                  <RefreshCw size={13} /> Refresh eligibility
                </button>
                <button className="primary-button" type="button" onClick={exportForOrum} disabled={!data.readyCount || exporting}>
                  {exporting ? <RefreshCw size={13} className="spin" /> : <Download size={13} />}
                  {exporting ? "Preparing CSV..." : "Export for Orum"}
                </button>
              </div>
            </div>

            <div className="calling-queue-table-wrap">
              <table className="calling-queue-table">
                <thead><tr><th>CONTACT</th><th>ACCOUNT</th><th>MOBILE PHONE</th><th>STATUS</th></tr></thead>
                <tbody>
                  {data.contacts.map((contact) => (
                    <tr key={contact.id}>
                      <td><strong>{contact.name}</strong><small>{contact.email || "No email address"}</small></td>
                      <td>{contact.accountName || "—"}</td>
                      <td><strong className="calling-mobile-number">{contact.mobilePhone}</strong></td>
                      <td><span className={"calling-queue-status " + contact.status.toLowerCase()}>{contact.status.replaceAll("_", " ")}</span></td>
                    </tr>
                  ))}
                  {!data.contacts.length && <tr><td colSpan={4} className="empty-state">No Contacts are currently ready for Orum. Refresh eligibility or check the call history below.</td></tr>}
                </tbody>
              </table>
            </div>

            <div className="calling-queue-history">
              <div className="calling-queue-history-heading"><div><Clock3 size={14} /><strong>Recent Orum call outcomes</strong></div><span>{data.callHistory.length} recorded</span></div>
              {data.callHistory.length ? (
                <div className="calling-queue-history-list">
                  {data.callHistory.map((call) => (
                    <article key={call.eventKey}>
                      <div className="calling-queue-history-main">
                        <strong>{call.contactName}</strong>
                        <span>{call.disposition}</span>
                        <small>{new Date(call.occurredAt).toLocaleString()} · {call.durationSeconds === null ? "Duration unavailable" : call.durationSeconds + " sec"}</small>
                        {call.error && <small className="calling-history-error">{call.error}</small>}
                      </div>
                      <div className="calling-history-meta">
                        <span className={"calling-queue-status " + call.status.toLowerCase()}>{call.status}</span>
                        {call.salesforceTaskId && <small>Task {call.salesforceTaskId}</small>}
                      </div>
                    </article>
                  ))}
                </div>
              ) : (
                <p className="calling-queue-history-empty">No Orum disposition events have been received for this campaign yet.</p>
              )}
            </div>
          </>
        ) : null}

        <footer className="calling-queue-footer">
          <span>Call outcomes arrive through the signed Orum webhook and are written to Salesforce as completed Tasks. Exporting the CSV does not start dialing.</span>
          <button className="secondary-button" type="button" onClick={onClose}>Close</button>
        </footer>
      </section>
    </div>
  );
}
