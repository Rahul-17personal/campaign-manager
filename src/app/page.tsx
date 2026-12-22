import { Activity, ArrowRight, BarChart3, Building2, CheckCircle2, Mail, Phone, Sparkles, Users } from "lucide-react";

export default function Home() {
  // Public entry screen stays independent of server secrets and database access.
  return (
    <main className="login-page">
      <section className="login-panel">
        <div className="login-card">
          <header className="login-brand">
            <span className="brand-mark">CM</span>
            <span className="login-wordmark">campaign<span>manager</span></span>
            <span className="login-brand-label">SALESFORCE WORKSPACE</span>
          </header>

          <div className="login-intro">
            <p className="eyebrow">YOUR OUTREACH WORKSPACE</p>
            <h1>Find the <span className="login-highlight">right people.</span><br />Create more opportunities.</h1>
            <p className="muted">Discover target accounts, understand engagement, and coordinate personalised outreach from one connected Salesforce workspace.</p>
          </div>

          <a className="primary-button login-button" href="/api/auth/salesforce/login">
            <span className="sf-cloud" aria-hidden="true">☁</span>
            <span>Continue with Salesforce</span>
            <ArrowRight className="login-cta-arrow" size={18} aria-hidden="true" />
          </a>

          <div className="login-assurance">
            <span className="assurance-dot" />
            <span>Secure sign-in with your own Salesforce account</span>
            <span className="assurance-separator">·</span>
            <span>Access follows your Salesforce permissions</span>
          </div>

          <div className="login-feature-row">
            <div><span className="login-feature-number">01</span><strong>Discover</strong><small>Build your audience</small></div>
            <div><span className="login-feature-number">02</span><strong>Understand</strong><small>See engagement</small></div>
            <div><span className="login-feature-number">03</span><strong>Engage</strong><small>Grow pipeline</small></div>
          </div>
        </div>
      </section>

      <aside className="login-aside">
        <div className="login-aside-orb login-orb-one" />
        <div className="login-aside-orb login-orb-two" />
        <div className="login-aside-content">
          <div className="aside-kicker"><span className="aside-kicker-dot" /> CAMPAIGN INTELLIGENCE</div>
          <div className="aside-content">
            <h2>Less list building.<br /><span>More conversations.</span></h2>
            <p>Bring Salesforce accounts, contacts, email, calling and opportunities into one clear workflow.</p>
          </div>

          <section className="login-flow-board" aria-label="Campaign workflow preview">
            <div className="login-flow-board-heading"><span>ONE CONNECTED WORKFLOW</span><span className="login-flow-live"><i /> LIVE SALESFORCE DATA</span></div>
            <div className="login-flow-card">
              <span className="login-flow-icon purple"><Building2 size={18} /></span>
              <span className="login-flow-copy"><strong>Account discovery</strong><small>Find target companies and the right contacts</small></span>
              <span className="login-flow-check"><CheckCircle2 size={17} /></span>
            </div>
            <div className="login-flow-connector" />
            <div className="login-flow-card">
              <span className="login-flow-icon blue"><Users size={18} /></span>
              <span className="login-flow-copy"><strong>Audience intelligence</strong><small>Understand engagement and eligibility</small></span>
              <span className="login-flow-check"><CheckCircle2 size={17} /></span>
            </div>
            <div className="login-flow-connector" />
            <div className="login-flow-card">
              <span className="login-flow-icon green"><Mail size={18} /></span>
              <span className="login-flow-copy"><strong>Coordinated outreach</strong><small>Email and calling campaigns in one place</small></span>
              <span className="login-flow-arrow"><ArrowRight size={16} /></span>
            </div>
            <div className="login-flow-channels">
              <span><Mail size={14} /></span><span><Phone size={14} /></span><span><BarChart3 size={14} /></span><span><Activity size={14} /></span><span><Sparkles size={14} /></span>
            </div>
          </section>
          <div className="login-aside-footer"><span>BUILT FOR MORE MEANINGFUL CUSTOMER CONVERSATIONS</span><span>CAMPAIGN MANAGER <b>·</b> 01</span></div>
        </div>
      </aside>
    </main>
  );
}
