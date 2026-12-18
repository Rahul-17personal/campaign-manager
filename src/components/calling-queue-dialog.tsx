"use client";

import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, Download, Phone, RefreshCw, Users, X, AlertTriangle } from "lucide-react";

type CallContact = {
  id: string;
  name: string;
  accountName: string | null;
  email: string;
  mobilePhone: string;
  status: "NOT_STARTED" | "QUEUED" | "IN_PROGRESS" | "COMPLETED" | "FAILED" | "SKIPPED";
  result: string | null;
};
type QueueData = {
  campaign: { id: string; name: string; salesforceCampaignId: string; lookbackDays: number };
  totalCount: number;
  readyCount: number;
  completedCount: number;
  excluded: Array<{ id: string; name: string; reasons: string[] }>;
  contacts: CallContact[];
  message: string;
};

function csvCell(value: string) {
  return '"' + value.replace(/"/g, '""') + '"';
}

export function CallingQueueDialog({
  campaignId,
  onClose,
}: {
  campaignId: string;
  onClose: () => void;
}) {
  const [data, setData] = useState<QueueData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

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

  function exportCsv() {
    if (!data?.contacts.length) return;
    const rows = [
      ["Salesforce Contact ID", "Contact Name", "Account Name", "Mobile Phone", "Email"],
      ...data.contacts.map((contact) => [
        contact.id,
        contact.name,
        contact.accountName || "",
        contact.mobilePhone,
        contact.email,
      ]),
    ];
    const csv = rows.map((row) => row.map(csvCell).join(",")).join("\r\n");
    const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = (data.campaign.name || "calling-campaign").replace(/[^a-z0-9-_]+/gi, "-") + "-call-list.csv";
    link.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="calling-queue-overlay" role="presentation" onMouseDown={(event) => {
      if (event.target === event.currentTarget) onClose();
    }}>
      <section className="calling-queue-dialog" role="dialog" aria-modal="true" aria-labelledby="calling-queue-title">
        <header className="calling-queue-header">
          <div>
            <div className="section-kicker"><Phone size={14} /> CALLING CAMPAIGN · MOBILE NUMBER QUEUE</div>
            <h2 id="calling-queue-title">{data?.campaign.name || "Calling campaign"}</h2>
            <p>Only currently callable Salesforce Contacts are included. MobilePhone is the dialed number.</p>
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
              <div><small>Callable now</small><strong>{data.readyCount}</strong></div>
              <div><small>Completed</small><strong>{data.completedCount}</strong></div>
              <div><small>Excluded on refresh</small><strong>{data.excluded.length}</strong></div>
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
              <div><Users size={14} /> <strong>Callable Contacts</strong><span>{data.contacts.length} currently eligible</span></div>
              <div>
                <button className="secondary-button" type="button" onClick={() => void loadQueue()} disabled={loading}>
                  <RefreshCw size={13} /> Refresh eligibility
                </button>
                <button className="primary-button" type="button" onClick={exportCsv} disabled={!data.contacts.length}>
                  <Download size={13} /> Export call list
                </button>
              </div>
            </div>

            <div className="calling-queue-table-wrap">
              <table className="calling-queue-table">
                <thead><tr><th>CONTACT</th><th>ACCOUNT</th><th>MOBILE PHONE</th><th>STATUS</th><th>ACTION</th></tr></thead>
                <tbody>
                  {data.contacts.map((contact) => (
                    <tr key={contact.id}>
                      <td><strong>{contact.name}</strong><small>{contact.email || "No email address"}</small></td>
                      <td>{contact.accountName || "—"}</td>
                      <td><strong className="calling-mobile-number">{contact.mobilePhone}</strong></td>
                      <td><span className={"calling-queue-status " + contact.status.toLowerCase()}>{contact.status.replaceAll("_", " ")}</span></td>
                      <td><a className="primary-button calling-dial-button" href={"tel:" + contact.mobilePhone.replace(/[^0-9+]/g, "")}><Phone size={13} /> Call</a></td>
                    </tr>
                  ))}
                  {!data.contacts.length && <tr><td colSpan={5} className="empty-state">No Contacts are currently callable. Refresh after updating Salesforce MobilePhone or Do Not Call values.</td></tr>}
                </tbody>
              </table>
            </div>
          </>
        ) : null}

        <footer className="calling-queue-footer">
          <span>Opening Call uses your device's or computer's default tel: handler. It does not confirm call completion.</span>
          <button className="secondary-button" type="button" onClick={onClose}>Close</button>
        </footer>
      </section>
    </div>
  );
}
