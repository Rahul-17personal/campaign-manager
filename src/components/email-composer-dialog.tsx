"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Bold, CheckCircle2, Eye, Image as ImageIcon, Italic, Link2, List, ListOrdered,
  CalendarClock, Clock3, Mail, Paperclip, RefreshCw, Repeat2, Send, Sparkles, Underline as UnderlineIcon, UserRound, X,
} from "lucide-react";
import { personalizeEmailText, sanitizeEmailHtml } from "@/lib/email/content";

type Recipient = {
  id: string;
  name: string;
  email: string;
  accountName: string | null;
  industry: string | null;
  status: "NOT_SENT" | "SENDING" | "ACCEPTED" | "FAILED" | "UNKNOWN" | "SKIPPED";
  sentAt: string | null;
  sendError: string | null;
};
type CampaignEmailData = {
  campaign: {
    id: string;
    name: string;
    description: string;
    contactCount: number;
    lookbackDays: number;
    contacts: Recipient[];
  };
  sender: { connected: boolean; configured: boolean; email: string | null; displayName: string | null; provider: "Power Automate"; error?: string | null };
  batchLimit: number;
};
type Draft = { subject: string; html: string; plainText: string; source: "claude" | "industry-template"; industries: string[] };
type Attachment = {
  name: string;
  contentType: string;
  contentBytes: string;
  size: number;
};
type SendResult = {
  senderEmail: string;
  attemptedCount: number;
  acceptedCount: number;
  failedCount: number;
  skippedCount: number;
  unknownCount: number;
  remainingCount: number;
  message: string;
  results: Array<{ contactId: string; name: string; email: string; status: string; message?: string }>;
};

function statusLabel(status: Recipient["status"]) {
  if (status === "ACCEPTED") return "Accepted by Outlook via Power Automate";
  if (status === "FAILED") return "Failed";
  if (status === "UNKNOWN") return "Check Sent Items";
  if (status === "SKIPPED") return "Skipped";
  if (status === "SENDING") return "Sending";
  return "Not sent";
}

function renderPreview(html: string, subject: string, recipient: Recipient, campaignName: string, senderName: string) {
  const contact = {
    firstName: recipient.name.split(" ")[0] || null,
    lastName: recipient.name.split(" ").slice(1).join(" ") || null,
    email: recipient.email,
    accountName: recipient.accountName,
    accountIndustry: recipient.industry,
  };
  return {
    subject: personalizeEmailText(subject, contact, campaignName, senderName),
    html: sanitizeEmailHtml(personalizeEmailText(html, contact, campaignName, senderName)),
  };
}

export function EmailComposerDialog({
  campaignId,
  onClose,
  onSent,
}: {
  campaignId: string;
  onClose: () => void;
  onSent: () => void;
}) {
  const editorRef = useRef<HTMLDivElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const attachmentInputRef = useRef<HTMLInputElement>(null);
  const [data, setData] = useState<CampaignEmailData | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [subject, setSubject] = useState("");
  const [html, setHtml] = useState("");
  const [draftRevision, setDraftRevision] = useState(0);
  const [prompt, setPrompt] = useState("");
  const [ccText, setCcText] = useState("");
  const [bccText, setBccText] = useState("");
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [previewContactId, setPreviewContactId] = useState("");
  const [activeTab, setActiveTab] = useState<"compose" | "preview">("compose");
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [sending, setSending] = useState(false);
  const [confirmSend, setConfirmSend] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [sendResult, setSendResult] = useState<SendResult | null>(null);
  const [checkingSender, setCheckingSender] = useState(false);
  const [cadenceOpen, setCadenceOpen] = useState(false);
  const [savingCadence, setSavingCadence] = useState(false);
  const [cadenceFrequency, setCadenceFrequency] = useState<"DAILY" | "WEEKLY">("WEEKLY");
  const [cadenceInterval, setCadenceInterval] = useState(1);
  const [cadenceDays, setCadenceDays] = useState<number[]>([1, 2, 3, 4, 5]);
  const [cadenceTime, setCadenceTime] = useState("09:00");
  const [cadenceStartDate, setCadenceStartDate] = useState(() => {
    const now = new Date();
    return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
  });
  const [cadenceMaxRuns, setCadenceMaxRuns] = useState(3);
  const cadenceTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Kolkata";

  const refreshData = useCallback(async () => {
    const response = await fetch("/api/campaigns/" + encodeURIComponent(campaignId) + "/email", { cache: "no-store" });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Could not load campaign recipients.");
    setData(result as CampaignEmailData);
    return result as CampaignEmailData;
  }, [campaignId]);

  const generateDraft = useCallback(async (instructions: string) => {
    setGenerating(true);
    setError("");
    try {
      const response = await fetch("/api/campaigns/" + encodeURIComponent(campaignId) + "/draft", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ prompt: instructions }),
        cache: "no-store",
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "AI email drafting failed.");
      const nextDraft = result.draft as Draft;
      setDraft(nextDraft);
      setSubject(nextDraft.subject);
      setHtml(nextDraft.html);
      setDraftRevision((value) => value + 1);
      setNotice(nextDraft.source === "claude"
        ? "Draft generated with Claude using Salesforce Account industry context."
        : "Industry-aware starter draft loaded. Add ANTHROPIC_API_KEY to enable prompt-based Claude drafting.");
      return nextDraft;
    } catch (e) {
      setError(e instanceof Error ? e.message : "AI email drafting failed.");
      return null;
    } finally {
      setGenerating(false);
    }
  }, [campaignId]);

  useEffect(() => {
    let cancelled = false;
    async function initialise() {
      setLoading(true);
      setError("");
      try {
        const details = await refreshData();
        const first = details.campaign.contacts.find((contact) => contact.status === "NOT_SENT" || contact.status === "FAILED");
        if (first) setPreviewContactId(first.id);
        if (!cancelled) await generateDraft("");
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : "Could not open the email composer.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void initialise();
    return () => { cancelled = true; };
  }, [refreshData, generateDraft]);

  useEffect(() => {
    if (editorRef.current && activeTab === "compose" && editorRef.current.innerHTML !== html) {
      editorRef.current.innerHTML = html;
    }
  }, [draftRevision, activeTab]);

  const recipients = data?.campaign.contacts ?? [];
  const sendableRecipients = recipients.filter((recipient) => recipient.status === "NOT_SENT" || recipient.status === "FAILED");
  const acceptedCount = recipients.filter((recipient) => recipient.status === "ACCEPTED").length;
  const unknownCount = recipients.filter((recipient) => recipient.status === "UNKNOWN" || recipient.status === "SENDING").length;
  const previewContact = recipients.find((recipient) => recipient.id === previewContactId) ?? sendableRecipients[0] ?? recipients[0];
  const senderName = data?.sender.displayName || "Your account team";
  const preview = useMemo(() => previewContact
    ? renderPreview(html, subject, previewContact, data?.campaign.name ?? "", senderName)
    : { subject, html: sanitizeEmailHtml(html) },
  [html, subject, previewContact, data?.campaign.name, senderName]);

  function runEditorCommand(command: string, value?: string) {
    editorRef.current?.focus();
    document.execCommand(command, false, value);
    if (editorRef.current) setHtml(editorRef.current.innerHTML);
  }

  function insertMergeField(field: string) {
    runEditorCommand("insertText", "{{" + field + "}}");
  }

  async function addFiles(files: FileList | null) {
    if (!files?.length) return;
    setError("");
    let totalBytes = attachments.reduce((total, attachment) => total + attachment.size, 0);
    const additions: Attachment[] = [];
    for (const file of Array.from(files)) {
      if (attachments.length + additions.length >= 8) {
        setError("A message can contain at most 8 photos or attachments.");
        break;
      }
      if (file.size > 2_800_000 || totalBytes + file.size > 2_800_000) {
        setError("Keep the combined photo and attachment size under 2.8 MB.");
        break;
      }
      const contentBytes = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const result = String(reader.result || "");
          const base64 = result.split(",")[1];
          if (!base64) reject(new Error("Could not read the selected file."));
          else resolve(base64);
        };
        reader.onerror = () => reject(new Error("Could not read the selected file."));
        reader.readAsDataURL(file);
      });
      additions.push({
        name: file.name,
        contentType: file.type || "application/octet-stream",
        contentBytes,
        size: file.size,
      });
      totalBytes += file.size;
    }
    if (additions.length) setAttachments((previous) => [...previous, ...additions]);
  }

  function removeAttachment(index: number) {
    setAttachments((previous) => previous.filter((_item, itemIndex) => itemIndex !== index));
  }

  function parseAddressList(value: string) {
    return value.split(/[;,\n]/).map((item) => item.trim()).filter(Boolean);
  }

  async function refreshPowerAutomateSender() {
    setCheckingSender(true);
    setError("");
    try {
      const details = await refreshData();
      if (details.sender.connected) {
        setNotice("Power Automate detected the Outlook sender: " + details.sender.email + ".");
      } else if (details.sender.error) {
        setError(details.sender.error);
      } else {
        setError("Add POWER_AUTOMATE_FLOW_URL and POWER_AUTOMATE_SHARED_SECRET to .env, then restart npm run dev.");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Power Automate sender could not be detected.");
    } finally {
      setCheckingSender(false);
    }
  }

  async function sendCampaignEmails() {
    if (!data || !sendableRecipients.length) return;
    setSending(true);
    setError("");
    setNotice("");
    setConfirmSend(false);
    try {
      const response = await fetch("/api/campaigns/" + encodeURIComponent(campaignId) + "/send", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          subject,
          html,
          cc: parseAddressList(ccText),
          bcc: parseAddressList(bccText),
          attachments: attachments.map(({ size, ...attachment }) => attachment),
        }),
        cache: "no-store",
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Email batch could not be sent.");
      setSendResult(result as SendResult);
      setNotice(result.message || "Email batch processed.");
      await refreshData();
      onSent();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Email batch could not be sent.");
      await refreshData().catch(() => undefined);
    } finally {
      setSending(false);
    }
  }

  function toggleCadenceDay(day: number) {
    setCadenceDays((previous) => previous.includes(day)
      ? previous.filter((value) => value !== day)
      : [...previous, day].sort((a, b) => a - b));
  }

  async function scheduleCampaignCadence() {
    if (!data || !canSchedule) return;
    setSavingCadence(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch("/api/campaigns/" + encodeURIComponent(campaignId) + "/cadence", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          frequency: cadenceFrequency,
          interval: cadenceInterval,
          daysOfWeek: cadenceFrequency === "WEEKLY" ? cadenceDays : [],
          sendTime: cadenceTime,
          timeZone: cadenceTimeZone,
          startDate: cadenceStartDate,
          maxRuns: cadenceMaxRuns,
          subject,
          html,
          cc: parseAddressList(ccText),
          bcc: parseAddressList(bccText),
          attachments,
        }),
        cache: "no-store",
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Email cadence could not be saved.");
      setNotice(result.message || "Email cadence scheduled.");
      setCadenceOpen(false);
      onSent();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Email cadence could not be saved.");
    } finally {
      setSavingCadence(false);
    }
  }

  const hasPowerAutomate = Boolean(data?.sender.connected);
  const ccInvalid = parseAddressList(ccText).some((address) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address));
  const bccInvalid = parseAddressList(bccText).some((address) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address));
  const totalBytes = attachments.reduce((sum, attachment) => sum + attachment.size, 0);
  const canSchedule = Boolean(
    hasPowerAutomate && data && subject.trim() && sanitizeEmailHtml(html)
    && !ccInvalid && !bccInvalid && !savingCadence && !loading && totalBytes <= 2_800_000
    && (cadenceFrequency !== "WEEKLY" || cadenceDays.length > 0),
  );
  const canSend = Boolean(
    hasPowerAutomate && data && subject.trim() && sanitizeEmailHtml(html)
    && sendableRecipients.length > 0 && !ccInvalid && !bccInvalid && !sending && !loading
    && totalBytes <= 2_800_000,
  );

  return (
    <div className="email-composer-overlay" role="presentation" onMouseDown={(event) => {
      if (event.target === event.currentTarget && !sending) onClose();
    }}>
      <section className="email-composer-dialog" role="dialog" aria-modal="true" aria-labelledby="email-composer-title">
        <header className="email-composer-header">
          <div>
            <div className="section-kicker"><Mail size={14} /> PERSONALIZED EMAIL CAMPAIGN</div>
            <h2 id="email-composer-title">{data?.campaign.name || "Email campaign"}</h2>
            <p>One individual message per Contact · {recipients.length} saved recipients · maximum 50 per batch</p>
          </div>
          <button className="icon-button" type="button" onClick={onClose} disabled={sending} aria-label="Close email composer"><X size={18} /></button>
        </header>

        {error && <div className="email-composer-alert error">{error}</div>}
        {notice && <div className="email-composer-alert success">{notice}</div>}

        {loading ? (
          <div className="email-composer-loading"><RefreshCw className="spin" size={20} /> Loading recipients and drafting an industry-aware email...</div>
        ) : (
          <>
            <div className="email-composer-from-row">
              <div className="email-composer-from">
                <span>From · Power Automate / Outlook</span>
                <strong>{data?.sender.email || "Outlook sender not detected"}</strong>
                {data?.sender.connected ? (
                  <small><CheckCircle2 size={12} /> Automatically detected from the flow's Microsoft 365 Outlook connection</small>
                ) : (
                  <small>{data?.sender.error
                    ? "Flow verification failed: " + data.sender.error
                    : data?.sender.configured
                      ? "Flow settings are present, but the Outlook sender could not be detected."
                      : "Add POWER_AUTOMATE_FLOW_URL and POWER_AUTOMATE_SHARED_SECRET to .env, then restart the app."}</small>
                )}
              </div>
              <div className="email-flow-actions">
                <button className="secondary-button" type="button" onClick={() => void refreshPowerAutomateSender()} disabled={checkingSender || sending}>
                  {checkingSender ? <RefreshCw size={13} className="spin" /> : <RefreshCw size={13} />}
                  {checkingSender ? "Checking..." : "Refresh sender"}
                </button>
                <a className="secondary-button" href="https://github.com/Rahul-17personal/campaign-manager/blob/main/docs/POWER_AUTOMATE.md" target="_blank" rel="noreferrer">Setup guide</a>
              </div>
            </div>

            <div className="email-composer-layout">
              <div className="email-composer-main">
                <div className="email-composer-tabs">
                  <button type="button" className={activeTab === "compose" ? "active" : ""} onClick={() => setActiveTab("compose")}><span className="email-compose-edit-icon">✎</span> Compose</button>
                  <button type="button" className={activeTab === "preview" ? "active" : ""} onClick={() => setActiveTab("preview")}><Eye size={14} /> Preview</button>
                </div>

                {activeTab === "compose" ? (
                  <div className="email-composer-fields">
                    <div className="email-composer-field">
                      <label>To</label>
                      <div className="email-readonly-to">
                        <span>{sendableRecipients.length} individual recipients</span>
                        <small>Each person receives a separate personalized email.</small>
                      </div>
                    </div>
                    <div className="email-composer-field">
                      <label htmlFor="campaign-email-cc">Cc</label>
                      <input id="campaign-email-cc" value={ccText} onChange={(event) => setCcText(event.target.value)} placeholder="Add CC addresses, separated by commas" />
                    </div>
                    <div className="email-composer-field">
                      <label htmlFor="campaign-email-bcc">Bcc</label>
                      <input id="campaign-email-bcc" value={bccText} onChange={(event) => setBccText(event.target.value)} placeholder="Add BCC addresses, separated by commas" />
                    </div>
                    <div className="email-composer-field">
                      <label htmlFor="campaign-email-subject">Subject</label>
                      <input id="campaign-email-subject" value={subject} onChange={(event) => setSubject(event.target.value)} maxLength={255} placeholder="Email subject" />
                    </div>

                    <div className="email-ai-panel">
                      <div className="email-ai-heading"><Sparkles size={15} /><strong>AI email assistant</strong><span>{draft?.source === "claude" ? "Claude draft" : "Industry-aware starter"}</span></div>
                      <textarea value={prompt} onChange={(event) => setPrompt(event.target.value)} rows={2} maxLength={4000} placeholder="Tell AI what to write, e.g. Introduce our services to finance companies and request a 20-minute discovery call..." />
                      <button className="secondary-button" type="button" onClick={() => void generateDraft(prompt)} disabled={generating || sending}>
                        {generating ? <RefreshCw size={14} className="spin" /> : <Sparkles size={14} />}
                        {generating ? "Drafting..." : "Draft / rewrite with AI"}
                      </button>
                      <small>Default draft context: {draft?.industries.length ? draft.industries.join(", ") : "Salesforce Account industry values"}.</small>
                    </div>

                    <div className="email-editor-shell">
                      <div className="email-editor-toolbar">
                        <button type="button" title="Bold" onClick={() => runEditorCommand("bold")}><Bold size={14} /></button>
                        <button type="button" title="Italic" onClick={() => runEditorCommand("italic")}><Italic size={14} /></button>
                        <button type="button" title="Underline" onClick={() => runEditorCommand("underline")}><UnderlineIcon size={14} /></button>
                        <span />
                        <button type="button" title="Bulleted list" onClick={() => runEditorCommand("insertUnorderedList")}><List size={14} /></button>
                        <button type="button" title="Numbered list" onClick={() => runEditorCommand("insertOrderedList")}><ListOrdered size={14} /></button>
                        <button type="button" title="Insert link" onClick={() => {
                          const url = window.prompt("Enter the link URL (https://...)");
                          if (url && /^https?:\/\//i.test(url)) runEditorCommand("createLink", url);
                        }}><Link2 size={14} /></button>
                        <span />
                        <button type="button" title="Add photo attachment" onClick={() => imageInputRef.current?.click()}><ImageIcon size={14} /></button>
                        <button type="button" title="Attach a file" onClick={() => attachmentInputRef.current?.click()}><Paperclip size={14} /></button>
                        <input ref={imageInputRef} type="file" accept="image/*" multiple hidden onChange={(event) => { void addFiles(event.target.files); event.target.value = ""; }} />
                        <input ref={attachmentInputRef} type="file" multiple hidden onChange={(event) => { void addFiles(event.target.files); event.target.value = ""; }} />
                      </div>
                      <div
                        ref={editorRef}
                        className="email-rich-editor"
                        contentEditable
                        suppressContentEditableWarning
                        role="textbox"
                        aria-label="Email body"
                        aria-multiline="true"
                        data-placeholder="Write your personalized email..."
                        onInput={(event) => setHtml(event.currentTarget.innerHTML)}
                        onBlur={(event) => setHtml(event.currentTarget.innerHTML)}
                      />
                    </div>
                    <div className="email-merge-toolbar">
                      <span>Insert personalization:</span>
                      {["firstName", "accountName", "industry", "fullName"].map((field) => (
                        <button type="button" key={field} onClick={() => insertMergeField(field)}>{"{{" + field + "}}"}</button>
                      ))}
                    </div>
                    {attachments.length > 0 && (
                      <div className="email-attachments">
                        <strong><Paperclip size={13} /> Attachments ({attachments.length})</strong>
                        {attachments.map((attachment, index) => (
                          <div className="email-attachment" key={attachment.name + index}>
                            {attachment.contentType.startsWith("image/") ? <ImageIcon size={13} /> : <Paperclip size={13} />}
                            <span>{attachment.name}</span>
                            <small>{(attachment.size / 1024).toFixed(0)} KB{attachment.contentType.startsWith("image/") ? " · photo attachment" : ""}</small>
                            <button type="button" onClick={() => removeAttachment(index)} aria-label={"Remove " + attachment.name}><X size={13} /></button>
                          </div>
                        ))}
                        <small>{(totalBytes / 1024).toFixed(0)} KB of 2,800 KB used. Power Automate sends photos as attachments.</small>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="email-preview-panel">
                    <div className="email-preview-contact">
                      <label htmlFor="email-preview-contact">Preview as</label>
                      <select id="email-preview-contact" value={previewContact?.id ?? ""} onChange={(event) => setPreviewContactId(event.target.value)}>
                        {recipients.map((recipient) => <option key={recipient.id} value={recipient.id}>{recipient.name} · {recipient.email}</option>)}
                      </select>
                    </div>
                    {previewContact ? (
                      <article className="email-preview-card">
                        <div><span>To</span><strong>{previewContact.name} &lt;{previewContact.email}&gt;</strong></div>
                        <div><span>Subject</span><strong>{preview.subject}</strong></div>
                        <div className="email-preview-body" dangerouslySetInnerHTML={{ __html: preview.html }} />
                      </article>
                    ) : <p>No recipients are available to preview.</p>}
                  </div>
                )}
              </div>

              <aside className="email-composer-recipients">
                <div className="email-recipients-heading">
                  <strong><UserRound size={14} /> Recipients</strong>
                  <span>{recipients.length} / 50</span>
                </div>
                <div className="email-recipient-counts">
                  <span><b>{sendableRecipients.length}</b> ready</span>
                  <span><b>{acceptedCount}</b> accepted</span>
                  <span><b>{unknownCount}</b> uncertain</span>
                </div>
                <div className="email-recipient-list">
                  {recipients.map((recipient) => (
                    <button className="email-recipient-item" type="button" key={recipient.id} onClick={() => { setPreviewContactId(recipient.id); setActiveTab("preview"); }}>
                      <span className="email-recipient-avatar">{(recipient.name || "?").slice(0, 1).toUpperCase()}</span>
                      <span className="email-recipient-info">
                        <strong>{recipient.name}</strong>
                        <small>{recipient.email}</small>
                        <small>{recipient.accountName || "Account unavailable"}{recipient.industry ? " · " + recipient.industry : ""}</small>
                        <em className={"email-recipient-status " + recipient.status.toLowerCase()}>{statusLabel(recipient.status)}</em>
                      </span>
                    </button>
                  ))}
                </div>
                <div className="email-privacy-note">Sent individually through your personal Power Automate flow using its Outlook connection. No shared To list.</div>
              </aside>
            </div>
          </>
        )}

        {sendResult && (
          <div className="email-send-result">
            <strong>{sendResult.message}</strong>
            <div>
              <span><b>{sendResult.acceptedCount}</b> accepted</span>
              <span><b>{sendResult.failedCount}</b> failed</span>
              <span><b>{sendResult.skippedCount}</b> skipped</span>
              <span><b>{sendResult.unknownCount}</b> uncertain</span>
            </div>
          </div>
        )}

        {cadenceOpen && (
          <section className="email-cadence-setup">
            <div className="email-cadence-setup-heading">
              <div><CalendarClock size={16} /><strong>Schedule automatic follow-ups</strong></div>
              <button className="icon-button" type="button" onClick={() => setCadenceOpen(false)} disabled={savingCadence} aria-label="Close cadence settings"><X size={15} /></button>
            </div>
            <p className="email-cadence-explainer">Campaign Manager will resend this same subject and email body to every saved Contact who passes the live Salesforce email-eligibility check at each scheduled run. It does not currently detect replies or stop after a response.</p>
            <div className="email-cadence-fields">
              <label>Frequency
                <select value={cadenceFrequency} onChange={(event) => setCadenceFrequency(event.target.value as "DAILY" | "WEEKLY")}>
                  <option value="DAILY">Daily</option>
                  <option value="WEEKLY">Weekly</option>
                </select>
              </label>
              <label>Repeat every
                <span className="email-cadence-interval"><input type="number" min={1} max={30} value={cadenceInterval} onChange={(event) => setCadenceInterval(Math.min(30, Math.max(1, Number(event.target.value) || 1)))} /><span>{cadenceFrequency === "DAILY" ? "day(s)" : "week(s)"}</span></span>
              </label>
              <label>Start date
                <input type="date" value={cadenceStartDate} onChange={(event) => setCadenceStartDate(event.target.value)} />
              </label>
              <label>Send time
                <input type="time" value={cadenceTime} onChange={(event) => setCadenceTime(event.target.value)} />
              </label>
              <label>Number of sends
                <input type="number" min={1} max={30} value={cadenceMaxRuns} onChange={(event) => setCadenceMaxRuns(Math.min(30, Math.max(1, Number(event.target.value) || 1)))} />
              </label>
            </div>
            {cadenceFrequency === "WEEKLY" && (
              <div className="email-cadence-weekdays">
                <strong>Send on</strong>
                <div>{[{ label: "Mon", day: 1 }, { label: "Tue", day: 2 }, { label: "Wed", day: 3 }, { label: "Thu", day: 4 }, { label: "Fri", day: 5 }, { label: "Sat", day: 6 }, { label: "Sun", day: 0 }].map(({ label, day }) => (
                  <button key={day} type="button" className={cadenceDays.includes(day) ? "active" : ""} aria-pressed={cadenceDays.includes(day)} onClick={() => toggleCadenceDay(day)}>{label}</button>
                ))}</div>
              </div>
            )}
            <div className="email-cadence-timezone"><Clock3 size={13} /> Time zone: <strong>{cadenceTimeZone}</strong></div>
            <div className="email-cadence-setup-actions">
              <span>Maximum {cadenceMaxRuns} scheduled send(s) · Up to 50 saved Contacts per run</span>
              <button className="secondary-button" type="button" onClick={() => setCadenceOpen(false)} disabled={savingCadence}>Cancel</button>
              <button className="primary-button" type="button" onClick={() => void scheduleCampaignCadence()} disabled={!canSchedule}>
                {savingCadence ? <RefreshCw size={14} className="spin" /> : <Repeat2 size={14} />}
                {savingCadence ? "Saving cadence..." : "Save cadence"}
              </button>
            </div>
          </section>
        )}

        <footer className="email-composer-footer">
          <div className="email-composer-footnote">
            <span>{sendableRecipients.length} individual email(s) ready · {acceptedCount} already accepted</span>
            {unknownCount > 0 && <small>Uncertain messages are never auto-retried. Check Sent Items first to avoid duplicates.</small>}
          </div>
          <div className="email-composer-footer-actions">
            <button className="secondary-button" type="button" onClick={onClose} disabled={sending}>Close</button>
            {!confirmSend && !cadenceOpen && (
              <button className="secondary-button email-cadence-open" type="button" onClick={() => setCadenceOpen(true)} disabled={!hasPowerAutomate || sending || loading}>
                <CalendarClock size={14} /> Schedule cadence
              </button>
            )}
            {!confirmSend && !cadenceOpen ? (
              <button className="primary-button email-send-button" type="button" onClick={() => setConfirmSend(true)} disabled={!canSend}>
                <Send size={14} /> Send {sendableRecipients.length} personalized email(s)
              </button>
            ) : (
              <div className="email-send-confirmation">
                <span>Send {sendableRecipients.length} separate emails from {data?.sender.email}?</span>
                <button className="secondary-button" type="button" onClick={() => setConfirmSend(false)} disabled={sending}>Cancel</button>
                <button className="primary-button email-send-button" type="button" onClick={() => void sendCampaignEmails()} disabled={!canSend}>
                  {sending ? <RefreshCw size={14} className="spin" /> : <Send size={14} />}
                  {sending ? "Sending..." : "Confirm & send"}
                </button>
              </div>
            )}
          </div>
        </footer>
      </section>
    </div>
  );
}
