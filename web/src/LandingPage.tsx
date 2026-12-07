import { useRef, useState } from "react";
import { ArrowRight, ArrowUpRight, Boxes, Check, ClipboardList, Menu, Package, Receipt, ShoppingCart, TrendingUp, X } from "lucide-react";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { useGSAP } from "@gsap/react";
import "@fontsource-variable/caveat";
import "./marketing.css";

gsap.registerPlugin(ScrollTrigger, useGSAP);

const signupHref = "/?screen=signup";
const signinHref = "/?screen=signin";
const inventoryWallpaper = [
  [Package, 4, 18], [Receipt, 16, 76], [TrendingUp, 25, 13], [Boxes, 28, 84],
  [ShoppingCart, 38, 22], [ClipboardList, 43, 78], [Receipt, 57, 14], [Package, 62, 84],
  [TrendingUp, 73, 24], [Boxes, 77, 73], [ClipboardList, 88, 15], [ShoppingCart, 95, 65],
] as const;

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
      const heroStage = page.querySelector<HTMLElement>(".marketing-hero-stage-track");
      const heroVisual = page.querySelector<HTMLElement>(".marketing-hero-visual");

      if (heroStage && heroVisual) {
        gsap.fromTo(heroVisual, { y: 220, scale: 0.9, autoAlpha: 0.7 }, {
          y: 0,
          scale: 1,
          autoAlpha: 1,
          ease: "none",
          scrollTrigger: { trigger: heroStage, start: "top bottom", end: "top top", scrub: 0.25 },
        });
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
        <a href="#workflows" onClick={() => setMenuOpen(false)}>Products</a>
        <a href="#how-it-works" onClick={() => setMenuOpen(false)}>How it works</a>
        <a href="#sales-report" onClick={() => setMenuOpen(false)}>Reports</a>
        <a href="#faq" onClick={() => setMenuOpen(false)}>Resources</a>
        <a href="#pricing" onClick={() => setMenuOpen(false)}>Pricing</a>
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
      </div>

      <div className="marketing-hero-stage-track"><div className="marketing-hero-stage"><div className="marketing-hero-stack"><div className="marketing-hero-visual"><img className="marketing-dashboard-image" src="/dashboard-preview.png" alt="Stockroom business dashboard with sales, stock, and recent activity" /></div></div></div></div>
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
        <img className="marketing-workflows-image marketing-reveal" src="/stockroom-workflow-illustration.png" alt="Illustration of inventory moving through dispatch, invoicing, payment, and a linked return" />
    </section>

    <section className="dashboard-story" id="sales-report">
      <div className="dashboard-story-heading marketing-reveal"><h2>See what sold.<br /><em>See what’s owed.</em></h2></div>
      <div className="product-tour" data-marketing-stagger>
        <article className="product-tour-row" id="sales-orders" data-marketing-stagger-item>
          <div className="product-tour-copy"><h3>Keep every <em>order</em> moving.</h3><p>Review customer orders, check dispatch status, and open a sale to see every detail.</p></div>
          <div className="product-tour-visual product-tour-visual--orders"><img src="/sales-orders.png" alt="Stockroom sales orders showing customer orders and dispatch status" /><span className="product-tour-callout"><TrendingUp size={17} /><span><strong>27 orders</strong><small>in this view</small></span></span></div>
        </article>
        <article className="product-tour-row product-tour-row--reverse" id="stock-on-hand" data-marketing-stagger-item>
          <div className="product-tour-visual product-tour-visual--stock"><img src="/stock-on-hand.png" alt="Stockroom on hand inventory with a table of posted stock movements" /><span className="product-tour-callout"><Package size={17} /><span><strong>1,324 units</strong><small>tracked on hand</small></span></span></div>
          <div className="product-tour-copy"><h3>Know where <em>stock</em> moved.</h3><p>Check current quantities and trace posted stock movements across your locations.</p></div>
        </article>
        <article className="product-tour-row" id="customer-analysis" data-marketing-stagger-item>
          <div className="product-tour-copy"><h3>Understand each <em>account</em>.</h3><p>Compare invoiced sales, payments received, and outstanding balances by customer.</p></div>
          <div className="product-tour-visual product-tour-visual--accounts"><img src="/customer-analysis.png" alt="Stockroom customer analysis report showing sales, payments, and outstanding balances" /><span className="product-tour-callout"><Receipt size={17} /><span><strong>₹4,926.96</strong><small>outstanding</small></span></span></div>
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

    <section className="snapshot-section" id="snapshot" aria-labelledby="snapshot-title">
      <div className="snapshot-heading marketing-reveal"><h2 id="snapshot-title">Every part of the day,<br /><em>in one clear view.</em></h2><span>Inventory, orders, invoices, and payments work together in one place.</span></div>
      <div className="snapshot-rows" data-marketing-stagger>
        <article data-marketing-stagger-item><span className="snapshot-icon"><Package size={26} /></span><div><h3>Know what’s available</h3><p>Check stock by branch and warehouse, then trace each movement.</p></div></article>
        <article data-marketing-stagger-item><span className="snapshot-icon"><TrendingUp size={26} /></span><div><h3>Keep every sale moving</h3><p>Follow orders from confirmation through dispatch and invoicing.</p></div></article>
        <article data-marketing-stagger-item><span className="snapshot-icon"><Receipt size={26} /></span><div><h3>See what’s still owed</h3><p>Review payments and customer balances without chasing records.</p></div></article>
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
      <div className="marketing-close-art" aria-hidden="true">{inventoryWallpaper.map(([Icon, left, top], index) => <Icon key={index} size={26} strokeWidth={1.25} style={{ left: `${left}%`, top: `${top}%`, animationDelay: `${-(index % 5) * 1.3}s` }} />)}</div>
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
