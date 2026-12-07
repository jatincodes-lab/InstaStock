import { useRef, useState } from "react";
import { ArrowDown, ArrowRight, ArrowUpRight, Check, Menu, Package, Receipt, TrendingUp, X } from "lucide-react";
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
          story.fromTo(heroVisual, { y: 90, scale: 0.88, autoAlpha: 0.8 }, { y: -12, scale: 1, autoAlpha: 1, borderRadius: 22, ease: "none" }, 0)
            .to(heroCopy, { y: -28, autoAlpha: 1, ease: "none" }, 0);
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
        <a href="#pricing" onClick={() => setMenuOpen(false)}>Pricing</a>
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
        <h1 id="marketing-title">Manage stock, orders, and <em>payments in one place.</em></h1>
        <p className="hero-description">See what’s available at each warehouse, what’s waiting to ship, and which invoices are still unpaid.</p>
        <div className="hero-actions"><a className="marketing-button" href={signupHref}>Start free <ArrowRight size={16} /></a><a className="hero-secondary" href="#sales-report">Preview the dashboard <ArrowDown size={15} /></a></div>
        <p className="hero-plan-note">Free forever · 2 users · 500 products · 200 invoices per month</p>
      </div>

      <div className="marketing-hero-stack"><div className="marketing-hero-visual"><img className="marketing-dashboard-image" src="/dashboard-preview.png" alt="Stockroom business dashboard with sales, stock, and recent activity" /></div></div>
    </section>

    <section className="marketing-intro" id="how-it-works">
      <div className="marketing-intro-copy marketing-reveal">
        <h2>From purchase<br />to <em>payment.</em></h2>
        <p>Receive stock, dispatch an order, issue its invoice, and record payment with the related records connected.</p>
      </div>
    </section>

    <section className="marketing-workflows" id="workflows">
      <div className="marketing-workflows-copy marketing-reveal">
        <h2>Less chasing details.<br /><em>More clarity.</em></h2>
        <p>Follow a product from stock receipt to dispatch, invoice, and payment. Stockroom keeps those records together.</p>
        <a className="marketing-inline-link" href="#sales-report">Explore the dashboard <ArrowRight size={16} /></a>
      </div>
      <img className="marketing-workflows-image marketing-reveal" src="/stockroom-records-linked.svg" alt="Stockroom links a product, stock dispatch, unpaid invoice, and return" />
    </section>

    <section className="dashboard-story" id="sales-report">
      <div className="dashboard-story-heading marketing-reveal"><h2>See what sold.<br /><em>See what’s owed.</em></h2></div>
      <div className="product-tour" data-marketing-stagger>
        <article className="product-tour-row" id="sales-orders" data-marketing-stagger-item>
          <div className="product-tour-copy"><h3>Keep every order moving.</h3><p>Review customer orders, check dispatch status, and open a sale to see every detail.</p></div>
          <img src="/sales-orders.png" alt="Stockroom sales orders showing customer orders and dispatch status" />
        </article>
        <article className="product-tour-row product-tour-row--reverse" id="stock-on-hand" data-marketing-stagger-item>
          <img src="/stock-on-hand.png" alt="Stockroom on hand inventory with a table of posted stock movements" />
          <div className="product-tour-copy"><h3>Know where stock moved.</h3><p>Check current quantities and trace posted stock movements across your locations.</p></div>
        </article>
        <article className="product-tour-row" id="customer-analysis" data-marketing-stagger-item>
          <div className="product-tour-copy"><h3>Understand each account.</h3><p>Compare invoiced sales, payments received, and outstanding balances by customer.</p></div>
          <img src="/customer-analysis.png" alt="Stockroom customer analysis report showing sales, payments, and outstanding balances" />
        </article>
      </div>
    </section>

    <section className="marketing-report">
      <div className="marketing-report-copy marketing-reveal">
        <h2>Find a sale.<br /><em>See the details.</em></h2>
        <p>Filter your sales, find the invoice number, and open a sale to see its items. Clear when you need it, out of the way when you don’t.</p>
        <ul className="marketing-report-points">
          <li><Check size={16} /> Filter sales to the period you need</li>
          <li><Check size={16} /> Find each sale by its invoice number</li>
          <li><Check size={16} /> Open a sale to view its items</li>
        </ul>
      </div>
      <img className="marketing-report-image marketing-reveal" src="/sales-detail.png" alt="Stockroom sales order details with dispatched items, totals, invoice, and print controls" />
    </section>

    <section className="snapshot-section" aria-labelledby="snapshot-title">
      <div className="snapshot-heading marketing-reveal"><p>A DASHBOARD SNAPSHOT</p><h2 id="snapshot-title">Your workspace,<br /><em>at a glance.</em></h2><span>Example figures from the dashboard shown above.</span></div>
      <div className="snapshot-rows" data-marketing-stagger>
        <article data-marketing-stagger-item><span className="snapshot-icon"><TrendingUp size={26} /></span><strong>₹5.2K</strong><div><h3>Sales invoiced</h3><p>See the value of sales invoiced this month.</p></div></article>
        <article data-marketing-stagger-item><span className="snapshot-icon"><Receipt size={26} /></span><strong>₹4.9K</strong><div><h3>Unpaid balance</h3><p>Keep outstanding invoices in sight.</p></div></article>
        <article data-marketing-stagger-item><span className="snapshot-icon"><Package size={26} /></span><strong>₹9.7K</strong><div><h3>Stock value</h3><p>Understand the value of inventory on hand.</p></div></article>
      </div>
    </section>

    <section className="marketing-pricing" id="pricing">
      <div className="marketing-pricing-heading marketing-reveal"><h2>A plan for<br /><em>every stage.</em></h2><p>Start free, then add capacity as your business grows. Prices exclude GST.</p></div>
      <div className="marketing-pricing-grid" data-marketing-stagger>
        <article className="marketing-plan" data-marketing-stagger-item><p className="marketing-plan-name">Free</p><h3>₹0 <span>forever</span></h3><p className="marketing-plan-for">For small shops getting started</p><ul><li>2 team members</li><li>500 active products</li><li>200 invoices per month</li><li>1 branch · 1 warehouse</li></ul><a className="marketing-button" href={signupHref}>Start free <ArrowRight size={15} /></a></article>
        <article className="marketing-plan" data-marketing-stagger-item><p className="marketing-plan-name">Starter</p><h3>₹499 <span>/ month</span></h3><p className="marketing-plan-for">₹4,999 per year · save ₹989</p><ul><li>5 team members</li><li>5,000 active products</li><li>3,000 invoices per month</li><li>1 branch · 3 warehouses</li></ul><p className="marketing-plan-coming">Paid plans coming soon</p></article>
        <article className="marketing-plan marketing-plan--featured" data-marketing-stagger-item><p className="marketing-plan-name">Business <span>POPULAR</span></p><h3>₹1,499 <span>/ month</span></h3><p className="marketing-plan-for">₹14,999 per year · save ₹2,989</p><ul><li>20 team members</li><li>Unlimited active products</li><li>Unlimited invoices*</li><li>5 branches · 10 warehouses</li></ul><p className="marketing-plan-coming">Paid plans coming soon</p></article>
      </div>
      <p className="marketing-pricing-footnote">*Unlimited invoices are subject to fair use. Prices are shown before GST.</p>
    </section>

    <section className="marketing-close">
      <div className="marketing-close-art" aria-hidden="true"><span /><span /><span /><Package size={39} strokeWidth={1.2} /></div>
      <h2>Make room for<br /><em>the work that matters.</em></h2>
      <p>Start with the essentials. Keep the day moving.</p>
      <a className="marketing-button marketing-button--light" href={signupHref}>Start free <ArrowRight size={17} /></a>
    </section>

    <section className="marketing-faq" id="faq">
      <div className="marketing-faq-intro marketing-reveal"><h2>Questions,<br /><em>answered.</em></h2></div>
      <div className="marketing-faq-list marketing-reveal">
        <details><summary>What can I manage in Stockroom?<span>+</span></summary><p>Products and stock, purchases, sales, invoices, payments, returns, and sales reports.</p></details>
        <details><summary>Can I bring products from Excel?<span>+</span></summary><p>Yes. Save your product sheet as CSV and import it. You can import up to 250 products at a time. Opening stock is entered separately.</p></details>
        <details><summary>How many branches and warehouses can I have?<span>+</span></summary><p>Free includes 1 branch and 1 warehouse. Starter includes 1 branch and 3 warehouses. Business includes 5 branches and 10 warehouses.</p></details>
        <details><summary>Can I export my data?<span>+</span></summary><p>Yes. You can export supported Stockroom records as CSV files.</p></details>
        <details><summary>What is included in Free?<span>+</span></summary><p>Free is ₹0 forever and includes 2 users, 500 active products, 200 invoices per month, 1 branch, and 1 warehouse.</p></details>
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
