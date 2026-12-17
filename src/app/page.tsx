export default function Home() {
  // Keep the public landing page independent of server secrets and database access.
  // Salesforce login and authenticated routes validate their configuration when used.
  return <main className="login-page">
    <section className="login-card">
      <div className="brand-mark">CM</div>
      <p className="eyebrow">SALESFORCE CAMPAIGN WORKSPACE</p>
      <h1>Find the right people.<br /><span>Start meaningful conversations.</span></h1>
      <p className="muted">Discover target accounts and contacts, understand engagement, and coordinate outreach from one focused workspace.</p>
      <a className="primary-button login-button" href="/api/auth/salesforce/login"><span className="sf-cloud">☁</span> Continue with Salesforce</a>
      <p className="footnote">Sign in with your own Salesforce account. Access follows your Salesforce permissions.</p>
    </section>
    <aside className="login-aside"><div className="orbit orbit-one" /><div className="orbit orbit-two" />
      <div className="aside-content"><span className="pill">CAMPAIGN INTELLIGENCE</span>
        <h2>Less list building.<br />More conversations.</h2><p>Your Salesforce data, your mailbox, your relationships.</p>
        <div className="mini-stats"><div><strong>01</strong><small>Discover</small></div><div><strong>02</strong><small>Understand</small></div><div><strong>03</strong><small>Engage</small></div></div>
      </div>
    </aside>
  </main>;
}
