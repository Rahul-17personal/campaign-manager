export default function Home() {
  // Keep the public landing page independent of server secrets and database access.
  // Salesforce login and authenticated routes validate their configuration when used.
  return <main className="login-page">
    <section className="login-panel">
      <div className="login-card">
        <header className="login-brand">
          <span className="brand-mark">CM</span>
          <span className="login-wordmark">campaign<span>manager</span></span>
          <span className="login-brand-label">SALESFORCE WORKSPACE</span>
        </header>

        <div className="login-intro">
          <p className="eyebrow">YOUR SALESFORCE CAMPAIGN WORKSPACE</p>
          <h1>Find the right people.<br /><span>Start meaningful conversations.</span></h1>
          <p className="muted">Discover target accounts and contacts, understand engagement, and coordinate outreach from one focused workspace.</p>
        </div>

        <a className="primary-button login-button" href="/api/auth/salesforce/login">
          <span className="sf-cloud" aria-hidden="true">☁</span>
          <span>Continue with Salesforce</span>
          <span className="login-cta-arrow" aria-hidden="true">→</span>
        </a>

        <div className="login-assurance">
          <span className="assurance-dot" />
          <span>Secure sign-in with your own Salesforce account</span>
          <span className="assurance-separator">·</span>
          <span>Access follows your Salesforce permissions</span>
        </div>

        <div className="login-capabilities" aria-label="Workspace capabilities">
          <div><span>01</span><strong>Discover</strong><small>Target accounts</small></div>
          <div><span>02</span><strong>Understand</strong><small>Engagement signals</small></div>
          <div><span>03</span><strong>Engage</strong><small>Coordinated outreach</small></div>
        </div>
      </div>
    </section>

    <aside className="login-aside">
      <div className="login-aside-glow" />
      <div className="login-aside-content">
        <div className="aside-kicker"><span className="aside-kicker-dot" /> CAMPAIGN INTELLIGENCE</div>
        <div className="aside-content">
          <h2>Less list building.<br />More conversations.</h2>
          <p>Your Salesforce data, your mailbox, your relationships — brought together in one connected workflow.</p>
        </div>

        <section className="workflow-preview" aria-label="Campaign workflow preview">
          <div className="workflow-preview-heading">
            <span>ONE CONNECTED WORKFLOW</span>
            <span className="workflow-status"><i /> READY WHEN YOU ARE</span>
          </div>
          <div className="workflow-steps">
            <div className="workflow-step">
              <span className="workflow-step-number">01</span>
              <div><strong>Discover</strong><small>Find the right audience</small></div>
              <span className="workflow-step-check">✓</span>
            </div>
            <div className="workflow-step">
              <span className="workflow-step-number">02</span>
              <div><strong>Understand</strong><small>See real engagement</small></div>
              <span className="workflow-step-check">✓</span>
            </div>
            <div className="workflow-step">
              <span className="workflow-step-number">03</span>
              <div><strong>Engage</strong><small>Coordinate outreach</small></div>
              <span className="workflow-step-arrow">↗</span>
            </div>
          </div>
          <div className="workflow-preview-footer">
            <span>SALESFORCE</span><i /><span>CAMPAIGN MANAGER</span><i /><span>OUTREACH</span>
          </div>
        </section>

        <div className="login-aside-footer">
          <span>BUILT FOR MORE MEANINGFUL CUSTOMER CONVERSATIONS</span>
          <span>CAMPAIGN MANAGER <b>·</b> 01</span>
        </div>
      </div>
      <div className="orbit orbit-one" /><div className="orbit orbit-two" />
    </aside>
  </main>;
}
