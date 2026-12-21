import { SpeedInsights } from "@vercel/speed-insights/react";
import { Button } from "./components/ui/button";
import { useRef, useState } from "react";
import { ArrowRight, ArrowUpRight, Boxes, ClipboardList, Menu, Package, Receipt, ShoppingCart, TrendingUp, X } from "lucide-react";
import Lenis from "lenis";
import "lenis/dist/lenis.css";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { useGSAP } from "@gsap/react";
import "@fontsource-variable/caveat";
import { animate, stagger, svg } from "animejs";
import FooterWordmark from "./FooterWordmark";
import "./marketing.css";
import { useEffect } from "react";
import { recordAcquisition } from "./acquisition";
import { guides } from "./search-pages";

gsap.registerPlugin(ScrollTrigger, useGSAP);

const appOrigin = "https://app.stockspace.in";
const signupHref = `${appOrigin}/signup`;
const signinHref = `${appOrigin}/login`;
const footerLinkGroups = [
  { title: "Product", links: [["Inventory", "#workflows"], ["Sales and invoices", "#sales-report"], ["Purchases", "#how-it-works"], ["Stock transfers", "#snapshot"], ["Reports", "#sales-report"]] },
  { title: "Company", links: [["How it works", "#how-it-works"], ["Pricing", "#pricing"], ["FAQs", "#faq"]] },
  { title: "Resources", links: [...guides.map(guide => [guide.label, "/" + guide.slug]), ["Import from Excel", "#faq-import"], ["Export your data", "#faq-export"], ["Help and FAQs", "#faq"]] },
  { title: "Account", links: [["Sign in", signinHref], ["Create an account", signupHref]] },
] as const;
const inventoryWallpaper = [
  [Package, 4, 18], [Receipt, 16, 76], [TrendingUp, 25, 13], [Boxes, 28, 84],
  [ShoppingCart, 38, 22], [ClipboardList, 43, 78], [Receipt, 57, 14], [Package, 62, 84],
  [TrendingUp, 73, 24], [Boxes, 77, 73], [ClipboardList, 88, 15], [ShoppingCart, 95, 65],
] as const;

export default function LandingPage() {
  const pageRef = useRef<HTMLElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(recordAcquisition, []);
  useGSAP(() => {
    const page = pageRef.current;
    if (!page) return;

    const query = gsap.matchMedia();
    const header = page.querySelector<HTMLElement>(".marketing-header");
    const updateHeader = () => header?.classList.toggle("is-scrolled", window.scrollY > 24);
    updateHeader();
    window.addEventListener("scroll", updateHeader, { passive: true });

    query.add("(prefers-reduced-motion: no-preference)", () => {
      const lenis = new Lenis({ anchors: true });
      const syncScrollTrigger = () => ScrollTrigger.update();
      const updateLenis = (time: number) => lenis.raf(time * 1000);

      lenis.on("scroll", syncScrollTrigger);
      gsap.ticker.add(updateLenis);
      ScrollTrigger.refresh();

      return () => {
        gsap.ticker.remove(updateLenis);
        lenis.destroy();
      };
    });

    query.add("(prefers-reduced-motion: no-preference)", () => {
      let revertTrace: (() => void) | undefined;
      const receipt = page.querySelector<HTMLElement>(".dispatch-sheet");
      if (receipt) {
        gsap.fromTo(receipt, { yPercent: -18, rotation: -2 }, {
          yPercent: 18,
          rotation: 2,
          ease: "none",
          scrollTrigger: { trigger: receipt.parentElement, start: "top bottom", end: "bottom top", scrub: true },
        });
      }

      const wordmark = page.querySelector<HTMLElement>(".marketing-footer-wordmark");
      const wordmarkWrap = wordmark?.parentElement;
      if (wordmark && wordmarkWrap) {
        const entrance = gsap.fromTo(wordmark, { y: 28, autoAlpha: 0.35, filter: "blur(5px)" }, {
          y: 0,
          autoAlpha: 1,
          filter: "blur(0px)",
          duration: 1,
          ease: "power2.out",
          paused: true,
        });
        const paths = wordmark.querySelectorAll<SVGPathElement>(".marketing-footer-wordmark-outline path");
        const trace = animate(svg.createDrawable(paths), {
          draw: ["0 0", "0 1", "1 1"],
          delay: stagger(90),
          duration: 1800,
          ease: "inOutQuad",
          loop: true,
          autoplay: false,
        });
        ScrollTrigger.create({
          trigger: wordmarkWrap,
          start: "top bottom",
          end: "bottom top",
          onToggle: ({ isActive }) => {
            if (isActive) {
              entrance.play();
              trace.play();
            } else {
              trace.pause();
            }
          },
        });
        revertTrace = () => { trace.revert(); };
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
      return revertTrace;
    });

    query.add("(prefers-reduced-motion: no-preference)", () => {
      const heroStage = page.querySelector<HTMLElement>(".marketing-hero-stage-track");
      const heroVisual = page.querySelector<HTMLElement>(".marketing-hero-visual");
      if (!heroStage || !heroVisual) return;

      gsap.fromTo(heroVisual, { y: 260 }, {
        y: 0,
        ease: "none",
        scrollTrigger: {
          trigger: heroStage,
          start: () => Math.max(48, heroStage.getBoundingClientRect().top + window.scrollY - window.innerHeight * 0.75),
          end: () => "+=" + Math.round(window.innerHeight * 0.28),
          scrub: true,
        },
      });
    });

    return () => {
      window.removeEventListener("scroll", updateHeader);
      query.revert();
    };
  }, { scope: pageRef });

  return <main className="marketing-page" ref={pageRef}>
    <SpeedInsights route="/" softNavs={false} />
    <header className="marketing-header">
      <a className="marketing-brand" href="/" aria-label="StockSpace home">
        <span className="marketing-brand-mark"><img src="/favicon.svg" alt="" width="31" height="31" /></span>
        <span>StockSpace<span className="marketing-brand-dot">.</span></span>
      </a>
      <Button variant="unstyled" className="marketing-menu-toggle" type="button" aria-label={menuOpen ? "Close navigation" : "Open navigation"} aria-expanded={menuOpen} onClick={() => setMenuOpen((open) => !open)}>
        {menuOpen ? <X size={20} /> : <Menu size={20} />}
      </Button>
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
        <Button asChild variant="unstyled"><a className="marketing-button marketing-button--small" href={signupHref}>Start free <ArrowUpRight size={15} /></a></Button>
      </div>
    </header>

    <section className="marketing-hero" aria-labelledby="marketing-title">
      <div className="marketing-hero-copy">
        <h1 id="marketing-title">Inventory software <br />for <em>small businesses.</em></h1>
        <p className="hero-description">Manage stock, purchases and GST invoices for your shop or distribution business in India. Start free with up to 500 active products.</p>
      </div>

      <div className="marketing-hero-stage-track"><div className="marketing-hero-stage"><div className="marketing-hero-stack"><div className="marketing-hero-visual"><picture><source srcSet="/stock-on-hand.webp" type="image/webp" /><img className="marketing-dashboard-image" width="1541" height="801" fetchPriority="high" src="/stock-on-hand.png" alt="StockSpace stock-on-hand screen showing quantities and posted stock movements for the selected warehouse" /></picture></div></div></div></div>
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
        <p>Follow a product from stock receipt to dispatch, invoice, and payment. StockSpace keeps those records together.</p>
        <a className="marketing-inline-link" href="#sales-report">Explore the dashboard <ArrowRight size={16} /></a>
      </div>
        <img className="marketing-workflows-image marketing-reveal" width="1536" height="1024" loading="lazy" decoding="async" src="/stockroom-workflow-illustration.png" alt="Illustration showing inventory received, dispatched, invoiced, paid, and returned" />
    </section>

    <section className="dashboard-story" id="sales-report">
      <div className="dashboard-story-heading marketing-reveal"><h2>From order placed<br />to <em>balance paid.</em></h2><p>Orders, inventory, and customer balances stay connected as work moves through your business.</p></div>
      <div className="product-tour" data-marketing-stagger>
        <article className="product-tour-row" id="sales-orders" data-marketing-stagger-item>
          <span className="product-tour-number" aria-hidden="true">01</span>
          <h3>Keep every <em>order</em> moving.</h3>
          <p>Review customer orders, check dispatch status, and open a sale to see every detail.</p>
        </article>
        <article className="product-tour-row" id="stock-on-hand" data-marketing-stagger-item>
          <span className="product-tour-number" aria-hidden="true">02</span>
          <h3>Know where <em>stock</em> moved.</h3>
          <p>Check current quantities and trace posted stock movements across your locations.</p>
        </article>
        <article className="product-tour-row" id="customer-analysis" data-marketing-stagger-item>
          <span className="product-tour-number" aria-hidden="true">03</span>
          <h3>Understand each <em>account</em>.</h3>
          <p>Compare invoiced sales, payments received, and outstanding balances by customer.</p>
        </article>
      </div>
    </section>
    <section className="dispatch-story" aria-labelledby="dispatch-heading">
      <div className="dispatch-copy marketing-reveal">
        <span className="marketing-report-eyebrow">Sales reports</span>
        <h2 id="dispatch-heading">See what <em>shipped.</em></h2>
        <p>Find a sale by date or invoice number. Open its dispatch details to see which products left the warehouse and how many went to your customer.</p>
        <a className="marketing-inline-link" href="/inventory-tour#movement">Follow a stock movement <ArrowRight size={16} /></a>
      </div>
      <div className="dispatch-feed">
      <figure className="dispatch-sheet">
        <figcaption><Package size={20} /> Sample dispatch note <code>SO-000018</code></figcaption>
        <h3>Northside Market</h3>
        <p>Main Warehouse <span>→</span> Customer dispatch</p>
        <table><thead><tr><th>Product</th><th>Packs sent</th></tr></thead>
          <tbody><tr><td>Masala Banana Chips</td><td>12</td></tr><tr><td>Sea Salt Banana Chips</td><td>8</td></tr></tbody>
          <tfoot><tr><th>Total dispatched</th><td>20 packs</td></tr></tfoot>
        </table>
      </figure>
      </div>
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
      <div className="marketing-pricing-heading marketing-reveal"><h2>A plan for<br /><em>every stage.</em></h2><p>Start free, then upgrade when your workspace needs more capacity.</p></div>
      <div className="marketing-pricing-grid" data-marketing-stagger>
        <article className="marketing-plan" data-marketing-stagger-item><p className="marketing-plan-name">Free</p><h3>₹0 <span>forever</span></h3><p className="marketing-plan-for">For small shops getting started</p><ul><li>2 team members</li><li>500 active products</li><li>200 invoices per month</li><li>1 branch · 1 warehouse</li></ul><Button asChild variant="unstyled"><a className="marketing-button" href={signupHref}>Start free <ArrowRight size={15} /></a></Button></article>
        <article className="marketing-plan" data-marketing-stagger-item><p className="marketing-plan-name">Starter</p><h3>₹499 <span>per month</span></h3><p className="marketing-plan-for">For shops adding products and staff</p><ul><li>5 team members</li><li>5,000 active products</li><li>3,000 invoices per month</li><li>1 branch · 3 warehouses</li></ul><Button asChild variant="unstyled"><a className="marketing-button" href={`${signupHref}?plan=starter`}>Get Starter <ArrowRight size={15} /></a></Button></article>
        <article className="marketing-plan marketing-plan--featured" data-marketing-stagger-item><p className="marketing-plan-name">Business <span>POPULAR</span></p><h3>₹1,499 <span>per month</span></h3><p className="marketing-plan-for">For teams working across multiple branches</p><ul><li>20 team members</li><li>Unlimited active products</li><li>Unlimited invoices*</li><li>5 branches · 10 warehouses</li></ul><Button asChild variant="unstyled"><a className="marketing-button" href={`${signupHref}?plan=business`}>Get Business <ArrowRight size={15} /></a></Button></article>
      </div>
      <p className="marketing-pricing-footnote"><a href="/free-inventory-software">See what StockSpace Free includes</a>. *Unlimited invoices are subject to fair use.</p>
    </section>

    <section className="marketing-close">
      <div className="marketing-close-art" aria-hidden="true">{inventoryWallpaper.map(([Icon, left, top], index) => <Icon key={index} size={26} strokeWidth={1.25} style={{ left: `${left}%`, top: `${top}%`, animationDelay: `${-(index % 5) * 1.3}s` }} />)}</div>
      <h2>Make room for<br /><em>the work that matters.</em></h2>
      <p>Start with the essentials. Keep the day moving.</p>
      <Button asChild variant="unstyled"><a className="marketing-button marketing-button--light" href={signupHref}>Start free <ArrowRight size={17} /></a></Button>
    </section>

    <section className="marketing-faq" id="faq">
      <div className="marketing-faq-intro marketing-reveal"><h2>Questions,<br /><em>answered.</em></h2></div>
      <div className="marketing-faq-list marketing-reveal">
        <details><summary>What can I manage in StockSpace?<span>+</span></summary><p>Products and stock, purchases, sales, invoices, payments, returns, and sales reports.</p></details>
        <details><summary>When does a sale reduce my stock?<span>+</span></summary><p>Posting a dispatch reduces stock on hand. For example, if you have 50 boxes and dispatch 12, you have 38 left. You can still track payment separately. <a href="/inventory-and-invoicing">Follow an order from dispatch to payment</a>.</p></details>
        <details><summary>Why is available stock lower than stock on hand?<span>+</span></summary><p>Confirmed orders can reserve items before they leave your shop. Check open orders before adjusting your stock count. <a href="/inventory-software-small-business">See an example of reserved stock</a>.</p></details>
        <details><summary>Can I set up invoices for my GST registration?<span>+</span></summary><p>Yes. In invoice settings, select regular GST registration, composition scheme or unregistered. Enter your GSTIN if registered.</p></details>
        <details id="faq-import"><summary>Can I bring products from Excel?<span>+</span></summary><p>Yes. Save your product sheet as CSV and import it. You can import up to 250 products at a time. Enter opening stock separately. <a href="/free-inventory-software#spreadsheet-walkthrough">Follow a shop from spreadsheet to first invoice</a>.</p></details>
        <details><summary>How many branches and warehouses can I have?<span>+</span></summary><p>Free includes 1 branch and 1 warehouse. Starter includes 1 branch and 3 warehouses. Business includes 5 branches and 10 warehouses. <a href="/multi-warehouse-inventory">See how warehouse transfers work</a>.</p></details>
        <details id="faq-export"><summary>Can I export my data?<span>+</span></summary><p>Yes. You can export supported StockSpace records as CSV files.</p></details>
        <details><summary>What is included in Free?<span>+</span></summary><p>Free is ₹0 forever and includes 2 users, 500 active products, 200 invoices per month, 1 branch, and 1 warehouse.</p></details>
        <details><summary>Can I review the items on a sale?<span>+</span></summary><p>Yes. Open a sale from the sales report to view the items recorded on it.</p></details>
      </div>
    </section>

    <footer className="marketing-footer">
      <div className="marketing-footer-main">
        <div className="marketing-footer-brand">
          <a className="marketing-footer-brand-link" href="/" aria-label="StockSpace home"><span className="marketing-footer-brand-mark"><img src="/favicon.svg" alt="" width="34" height="34" /></span><span>StockSpace<span className="marketing-brand-dot">.</span></span></a>
          <p>Inventory that keeps the day in view. Stock, sales, invoices, and payments, all connected.</p>
          <Button asChild variant="unstyled"><a className="marketing-button marketing-button--small" href={signupHref}>Start free</a></Button>
        </div>
        <nav className="marketing-footer-desktop-links" aria-label="Footer navigation">
          {footerLinkGroups.map((group) => <section className="marketing-footer-link-group" key={group.title}><h2>{group.title}</h2><ul>{group.links.map(([label, href]) => <li key={label}><a href={href}>{label}</a></li>)}</ul></section>)}
        </nav>
        <nav className="marketing-footer-mobile-links" aria-label="Footer navigation">
          {footerLinkGroups.map((group, index) => <details key={group.title} open={index === 0}><summary>{group.title}</summary><ul>{group.links.map(([label, href]) => <li key={label}><a href={href}>{label}</a></li>)}</ul></details>)}
        </nav>
      </div>
      <div className="marketing-footer-bottom"><span>© {new Date().getFullYear()} StockSpace. All rights reserved.</span><span>Prices shown before GST.</span></div>
      <div className="marketing-footer-wordmark-wrap" aria-hidden="true">
        <span className="marketing-footer-wordmark"><FooterWordmark /></span>
      </div>
    </footer>
  </main>;
}
