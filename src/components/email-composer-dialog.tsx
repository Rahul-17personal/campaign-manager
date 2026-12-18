"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Bold, CheckCircle2, Eye, Image as ImageIcon, Italic, Link2, List, ListOrdered,
  Mail, Paperclip, RefreshCw, Send, Sparkles, Underline as UnderlineIcon, UserRound, X,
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
  sender: { connected: boolean; email: string | null; displayName: string | null; provider: "Power Automate"; connectedAt: string | null };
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
  const [flowUrl, setFlowUrl] = useState("");
  const [flowSharedSecret, setFlowSharedSecret] = useState("");
  const [showFlowSetup, setShowFlowSetup] = useState(false);
  const [connectingFlow, setConnectingFlow] = useState(false);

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
        if (!cancelled) {
          setShowFlowSetup(!details.sender.connected);
          await generateDraft("");
        }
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

  async function connectPowerAutomate() {
    if (!flowUrl.trim() || !flowSharedSecret.trim()) {
      setError("Paste your Power Automate HTTP trigger URL and shared secret.");
      return;
    }
    setConnectingFlow(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch("/api/power-automate/connection", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ flowUrl: flowUrl.trim(), sharedSecret: flowSharedSecret }),
        cache: "no-store",
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Power Automate flow verification failed.");
      setFlowUrl("");
      setFlowSharedSecret("");
      setShowFlowSetup(false);
      await refreshData();
      setNotice("Power Automate is connected. Emails will be sent from " + (result.connection?.senderEmail || "your Outlook connection") + ".");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Power Automate flow verification failed.");
    } finally {
      setConnectingFlow(false);
    }
  }

  async function disconnectPowerAutomate() {
    setConnectingFlow(true);
    setError("");
    try {
      const response = await fetch("/api/power-automate/connection", {
        method: "DELETE",
        cache: "no-store",
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Power Automate could not be disconnected.");
      await refreshData();
      setShowFlowSetup(true);
      setNotice("Power Automate connection removed for this Salesforce user.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Power Automate could not be disconnected.");
    } finally {
      setConnectingFlow(false);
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

  const hasPowerAutomate = Boolean(data?.sender.connected);
  const ccInvalid = parseAddressList(ccText).some((address) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address));
  const bccInvalid = parseAddressList(bccText).some((address) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address));
  const totalBytes = attachments.reduce((sum, attachment) => sum + attachment.size, 0);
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
                <strong>{data?.sender.email || "Power Automate flow not connected"}</strong>
                {data?.sender.connected && <small><CheckCircle2 size={12} /> Verified flow · uses this user's Outlook connection</small>}
              </div>
              {data?.sender.connected && !showFlowSetup && (
                <div className="email-flow-actions">
                  <button className="secondary-button" type="button" onClick={() => setShowFlowSetup(true)} disabled={connectingFlow || sending}>Change flow</button>
                  <button className="secondary-button" type="button" onClick={() => void disconnectPowerAutomate()} disabled={connectingFlow || sending}>Disconnect</button>
                </div>
              )}
            </div>
            {showFlowSetup && (
              <section className="email-power-automate-panel">
                <div className="email-power-automate-heading">
                  <div><strong><Send size={14} /> Connect your Power Automate flow</strong><small>Create this flow while signed into the Microsoft 365 mailbox you want to send from.</small><small className="email-power-automate-license-note">The HTTP Request trigger may require Power Automate Premium licensing. Check your organization's plan before creating the flow.</small></div>
                  <span>One setup per Salesforce user</span>
                </div>
                <label className="email-power-automate-field">
                  <span>Power Automate HTTP trigger URL</span>
                  <textarea value={flowUrl} onChange={(event) => setFlowUrl(event.target.value)} rows={2} placeholder="Paste the URL from 'When an HTTP request is received'..." autoCapitalize="off" autoCorrect="off" spellCheck={false} />
                </label>
                <label className="email-power-automate-field">
                  <span>Shared secret</span>
                  <input type="password" value={flowSharedSecret} onChange={(event) => setFlowSharedSecret(event.target.value)} placeholder="The same secret configured in your flow condition" autoComplete="new-password" />
                </label>
                <div className="email-power-automate-footer">
                  <small>The URL and secret are encrypted in your local .local-data folder. Do not share either value or commit them to GitHub. <a href="https://github.com/Rahul-17personal/campaign-manager/blob/main/docs/POWER_AUTOMATE.md" target="_blank" rel="noreferrer">Open the Power Automate setup guide</a>.</small>
                  <div>
                    {data?.sender.connected && <button className="secondary-button" type="button" onClick={() => setShowFlowSetup(false)} disabled={connectingFlow}>Cancel</button>}
                    <button className="primary-button" type="button" onClick={() => void connectPowerAutomate()} disabled={connectingFlow || !flowUrl.trim() || flowSharedSecret.trim().length < 24}>
                      {connectingFlow ? <RefreshCw size={14} className="spin" /> : <CheckCircle2 size={14} />}
                      {connectingFlow ? "Verifying flow..." : "Verify & connect"}
                    </button>
                  </div>
                </div>
              </section>
            )}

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

        <footer className="email-composer-footer">
          <div className="email-composer-footnote">
            <span>{sendableRecipients.length} individual email(s) ready · {acceptedCount} already accepted</span>
            {unknownCount > 0 && <small>Uncertain messages are never auto-retried. Check Sent Items first to avoid duplicates.</small>}
          </div>
          <div className="email-composer-footer-actions">
            <button className="secondary-button" type="button" onClick={onClose} disabled={sending}>Close</button>
            {!confirmSend ? (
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
