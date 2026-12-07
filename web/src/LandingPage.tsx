import { useRef, useState } from "react";
import { ArrowDown, ArrowRight, ArrowUpRight, Check, Menu, Package, Receipt, RotateCcw, ShoppingBag, TrendingUp, Warehouse, X } from "lucide-react";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { useGSAP } from "@gsap/react";
import "@fontsource-variable/caveat";
import "./marketing.css";

gsap.registerPlugin(ScrollTrigger, useGSAP);

const signupHref = "/?screen=signup";
const signinHref = "/?screen=signin";

export default function LandingPage() {
  const pageRef = useRef<HTMLElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);

  useGSAP(() => {
    const page = pageRef.current;
    if (!page) return;

    const query = gsap.matchMedia();
    const header = page.querySelector<HTMLElement>(".marketing-header");
    const updateHeader = () => header?.classList.toggle("is-scrolled", window.scrollY > 24);
    updateHeader();
    window.addEventListener("scroll", updateHeader, { passive: true });

    query.add("(prefers-reduced-motion: no-preference)", () => {
      const hero = page.querySelector<HTMLElement>(".marketing-hero");
      const heroCopy = page.querySelector<HTMLElement>(".marketing-hero-copy");
      const heroVisual = page.querySelector<HTMLElement>(".marketing-hero-visual");

      if (hero && heroCopy && heroVisual) {
        if (window.matchMedia("(min-width: 850px)").matches) {
          const story = gsap.timeline({
            scrollTrigger: {
              trigger: hero,
              start: "top top",
              end: "+=420",
              scrub: 0.2,
              pin: true,
              anticipatePin: 1,
            },
          });
          story.fromTo(heroVisual, { y: 130, scale: 0.76, autoAlpha: 0.45 }, { y: -16, scale: 1.04, autoAlpha: 1, borderRadius: 22, ease: "none" }, 0)
            .to(heroCopy, { y: -54, autoAlpha: 0.18, ease: "none" }, 0);
        } else {
          gsap.fromTo(heroVisual, { y: 90, autoAlpha: 0.3 }, {
            y: 0,
            autoAlpha: 1,
            duration: 0.8,
            ease: "power3.out",
            scrollTrigger: { trigger: heroVisual, start: "top 88%", once: true },
          });
        }
      }

      page.querySelectorAll<HTMLElement>(".marketing-reveal").forEach((element) => {
        gsap.fromTo(element, { y: 18, autoAlpha: 0 }, {
          y: 0,
          autoAlpha: 1,
          duration: 0.5,
          ease: "power2.out",
          scrollTrigger: { trigger: element, start: "top 86%", once: true },
        });
      });

      page.querySelectorAll<HTMLElement>("[data-marketing-stagger]").forEach((group) => {
        const items = group.querySelectorAll<HTMLElement>("[data-marketing-stagger-item]");
        gsap.fromTo(items, { y: 18, autoAlpha: 0 }, {
          y: 0,
          autoAlpha: 1,
          duration: 0.5,
          stagger: 0.08,
          ease: "power2.out",
          scrollTrigger: { trigger: group, start: "top 82%", once: true },
        });
      });
    });

    return () => {
      window.removeEventListener("scroll", updateHeader);
      query.revert();
    };
  }, { scope: pageRef });

  return <main className="marketing-page" ref={pageRef}>
    <header className="marketing-header">
      <a className="marketing-brand" href="/" aria-label="Stockroom home">
        <span className="marketing-brand-mark"><Package size={17} strokeWidth={2.1} /></span>
        <span>stockroom<span className="marketing-brand-dot">.</span></span>
      </a>
      <button className="marketing-menu-toggle" type="button" aria-label={menuOpen ? "Close navigation" : "Open navigation"} aria-expanded={menuOpen} onClick={() => setMenuOpen((open) => !open)}>
        {menuOpen ? <X size={20} /> : <Menu size={20} />}
      </button>
      <nav className={`marketing-nav${menuOpen ? " is-open" : ""}`} aria-label="Main navigation">
        <a href="#how-it-works" onClick={() => setMenuOpen(false)}>How it works</a>
        <a href="#workflows" onClick={() => setMenuOpen(false)}>What you can manage</a>
        <a href="#sales-report" onClick={() => setMenuOpen(false)}>Sales reports</a>
        <a href="#faq" onClick={() => setMenuOpen(false)}>FAQs</a>
        <a className="marketing-mobile-signin" href={signinHref}>Sign in</a>
      </nav>
      <div className="marketing-nav-actions">
        <a className="marketing-login-link" href={signinHref}>Sign in</a>
        <a className="marketing-button marketing-button--small" href={signupHref}>Start free <ArrowUpRight size={15} /></a>
      </div>
    </header>

    <section className="marketing-hero" aria-labelledby="marketing-title">
      <div className="marketing-hero-copy">
        <h1 id="marketing-title">Know what’s in stock.<br /><em>Get on with business.</em></h1>
        <p className="hero-description">Your products, orders and sales, together in one clear view.</p>
        <div className="hero-actions"><a className="marketing-button" href={signupHref}>Start free <ArrowRight size={16} /></a><a className="hero-secondary" href="#sales-report">See the dashboard <ArrowDown size={15} /></a></div>
      </div>

      <div className="marketing-hero-stack"><div className="marketing-hero-visual"><img className="marketing-dashboard-image" src="/dashboard-preview.png" alt="Stockroom business dashboard with sales, stock, and recent activity" /></div></div>
    </section>

    <section className="dashboard-story" id="sales-report">
      <div className="dashboard-story-heading marketing-reveal"><h2>See what sold.<br /><em>See what’s owed.</em></h2></div>
      <div className="dashboard-details" data-marketing-stagger>
        <article data-marketing-stagger-item><div><h3>Sales and collections</h3><p>Follow invoices and payments over time.</p></div><div className="dashboard-crop dashboard-crop--sales" role="img" aria-label="Sales and collections chart from the Stockroom dashboard" /></article>
        <article data-marketing-stagger-item><div><h3>Recent stock activity</h3><p>See the latest stock movements across locations.</p></div><div className="dashboard-crop dashboard-crop--activity" role="img" aria-label="Recent stock activity in the Stockroom dashboard" /></article>
      </div>
    </section>

    <section className="marketing-intro" id="how-it-works">
      <div className="marketing-section-label marketing-reveal"><span>01</span> A CLEARER WAY TO WORK</div>
      <div className="marketing-intro-copy marketing-reveal">
        <h2>From purchase<br />to <em>payment.</em></h2>
        <p>Stockroom brings the everyday steps into one simple flow, so you can spend less time piecing things together.</p>
      </div>
    </section>

    <section className="marketing-steps" data-marketing-stagger>
      <article className="marketing-step-card marketing-step-card--receive" data-marketing-stagger-item>
        <div className="marketing-step-top"><span>01 / SALES</span><ShoppingBag size={19} /></div>
        <div className="marketing-step-art"><img className="marketing-step-image" src="/sales-orders.png" alt="Stockroom sales orders showing customer orders and dispatch status" /></div>
        <h3>Keep every order moving.</h3>
        <p>Review orders, track dispatch status, and open a sale for its details.</p>
      </article>
      <article className="marketing-step-card marketing-step-card--sell" data-marketing-stagger-item>
        <div className="marketing-step-top"><span>02 / INVENTORY</span><Warehouse size={19} /></div>
        <div className="marketing-step-art"><img className="marketing-step-image" src="/stock-on-hand.png" alt="Stockroom on hand inventory with a table of posted stock movements" /></div>
        <h3>Know where stock moved.</h3>
        <p>Check current quantities and trace each posted stock movement.</p>
      </article>
      <article className="marketing-step-card marketing-step-card--know" data-marketing-stagger-item>
        <div className="marketing-step-top"><span>03 / REPORTS</span><TrendingUp size={19} /></div>
        <div className="marketing-step-art"><img className="marketing-step-image" src="/customer-analysis.png" alt="Stockroom customer analysis report showing sales, payments, and outstanding balances" /></div>
        <h3>Understand each account.</h3>
        <p>Compare invoiced sales, collections, and balances by customer.</p>
      </article>
    </section>

    <section className="marketing-workflows" id="workflows">
      <div className="marketing-workflows-copy marketing-reveal">
        <div className="marketing-section-label"><span>02</span> YOUR DAILY WORK, CONNECTED</div>
        <h2>Less chasing details.<br /><em>More clarity.</em></h2>
        <p>Products, purchases, sales, invoices, payments and returns belong to the same business. Stockroom keeps those records close together.</p>
        <a className="marketing-inline-link" href={signupHref}>Explore Stockroom <ArrowRight size={16} /></a>
      </div>
      <div className="marketing-flow-board marketing-reveal" aria-label="Inventory workflow illustration">
        <div className="marketing-flow-line"><span /><span /><span /></div>
        <div className="marketing-flow-node marketing-flow-node--one"><span><Package size={20} /></span><small>PRODUCTS</small></div>
        <div className="marketing-flow-node marketing-flow-node--two"><span><Warehouse size={20} /></span><small>STOCK</small></div>
        <div className="marketing-flow-node marketing-flow-node--three"><span><ShoppingBag size={20} /></span><small>SALES</small></div>
        <div className="marketing-flow-doc"><Receipt size={17} /><span>INVOICE</span><i /><i /></div>
        <div className="marketing-flow-return"><RotateCcw size={15} /><span>RETURNS STAY LINKED</span></div>
      </div>
    </section>

    <section className="marketing-report">
      <div className="marketing-report-copy marketing-reveal">
        <div className="marketing-section-label"><span>03</span> THE SALES REPORT</div>
        <h2>Find a sale.<br /><em>See the details.</em></h2>
        <p>Filter your sales, find the invoice number, and open a sale to see its items. Clear when you need it, out of the way when you don’t.</p>
        <ul className="marketing-report-points">
          <li><Check size={16} /> Filter sales to the period you need</li>
          <li><Check size={16} /> Find each sale by its invoice number</li>
          <li><Check size={16} /> Open a sale to view its items</li>
        </ul>
      </div>
      <div className="marketing-report-preview marketing-reveal" aria-label="Illustrative sales report preview">
        <div className="marketing-report-windowbar"><span /><span /><span /><small>SALES / REPORT</small></div>
        <div className="marketing-report-heading"><div><small>SALES OVERVIEW</small><strong>Recent sales</strong></div><span className="marketing-report-filter">This month <ArrowDown size={12} /></span></div>
        <div className="marketing-report-table-head"><span>INVOICE</span><span>ITEMS</span><span>STATUS</span></div>
        <div className="marketing-report-row"><strong>INV-1048</strong><span>4 items</span><i>Paid</i></div>
        <div className="marketing-report-row"><strong>INV-1047</strong><span>2 items</span><i>Paid</i></div>
        <div className="marketing-report-row"><strong>INV-1046</strong><span>7 items</span><i>Partial</i></div>
        <div className="marketing-report-detail"><span className="marketing-report-detail-icon"><Package size={16} /></span><div><small>SALE DETAILS</small><strong>Items in this sale</strong></div><ArrowUpRight size={16} /></div>
        <p className="marketing-report-caption">Illustrative preview</p>
      </div>
    </section>

    <section className="snapshot-section" aria-labelledby="snapshot-title">
      <div className="snapshot-heading marketing-reveal"><p>A DASHBOARD SNAPSHOT</p><h2 id="snapshot-title">Your workspace,<br /><em>at a glance.</em></h2><span>Example figures from the dashboard shown above.</span></div>
      <div className="snapshot-rows" data-marketing-stagger>
        <article data-marketing-stagger-item><span className="snapshot-icon"><TrendingUp size={26} /></span><strong>₹5.2K</strong><div><h3>Sales invoiced</h3><p>See the value of sales invoiced this month.</p></div></article>
        <article data-marketing-stagger-item><span className="snapshot-icon"><Receipt size={26} /></span><strong>₹4.9K</strong><div><h3>Unpaid balance</h3><p>Keep outstanding invoices in sight.</p></div></article>
        <article data-marketing-stagger-item><span className="snapshot-icon"><Package size={26} /></span><strong>₹9.7K</strong><div><h3>Stock value</h3><p>Understand the value of inventory on hand.</p></div></article>
      </div>
    </section>

    <section className="marketing-close">
      <div className="marketing-close-art" aria-hidden="true"><span /><span /><span /><Package size={39} strokeWidth={1.2} /></div>
      <p className="marketing-section-label"><span>04</span> READY WHEN YOU ARE</p>
      <h2>Make room for<br /><em>the work that matters.</em></h2>
      <p>Start with the essentials. Keep the day moving.</p>
      <a className="marketing-button marketing-button--light" href={signupHref}>Start free <ArrowRight size={17} /></a>
    </section>

    <section className="marketing-faq" id="faq">
      <div className="marketing-faq-intro marketing-reveal"><div className="marketing-section-label"><span>05</span> GOOD TO KNOW</div><h2>Questions,<br /><em>answered.</em></h2></div>
      <div className="marketing-faq-list marketing-reveal">
        <details><summary>What can I manage in Stockroom?<span>+</span></summary><p>Products and stock, purchases, sales, invoices, payments, returns, and sales reports.</p></details>
        <details><summary>Do I need special software to get started?<span>+</span></summary><p>No. Stockroom runs in your browser. Create a workspace and start setting up your products.</p></details>
        <details><summary>Can I review the items on a sale?<span>+</span></summary><p>Yes. Open a sale from the sales report to view the items recorded on it.</p></details>
      </div>
    </section>

    <footer className="marketing-footer">
      <a className="marketing-brand" href="/" aria-label="Stockroom home"><span className="marketing-brand-mark"><Package size={17} strokeWidth={2.1} /></span><span>stockroom<span className="marketing-brand-dot">.</span></span></a>
      <span>Inventory that keeps the day in view.</span>
      <div><a href={signinHref}>Sign in</a><a href={signupHref}>Create an account</a></div>
    </footer>
  </main>;
}
