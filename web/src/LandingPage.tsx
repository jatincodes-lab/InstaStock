import { Button } from "./components/ui/button";
import { useRef, useState } from "react";
import { ArrowRight, ArrowUpRight, Boxes, ClipboardList, Menu, Package, Receipt, ShoppingCart, TrendingUp, X } from "lucide-react";
import { animate, stagger, svg } from "animejs";
import Lenis from "lenis";
import "lenis/dist/lenis.css";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { useGSAP } from "@gsap/react";
import "@fontsource-variable/caveat";
import "./marketing.css";
import { guides } from "./search-pages";

gsap.registerPlugin(ScrollTrigger, useGSAP);

const signupHref = "/?screen=signup";
const signinHref = "/?screen=signin";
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

  useGSAP(() => {
    const page = pageRef.current;
    if (!page) return;

    const footerAnimations: ReturnType<typeof animate>[] = [];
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
      const receipt = page.querySelector<HTMLElement>(".dispatch-sheet");
      if (receipt) {
        gsap.from(receipt, {
          yPercent: -105,
          duration: 1.35,
          ease: "power1.inOut",
          scrollTrigger: { trigger: receipt.parentElement, start: "top 88%", once: true },
        });
      }
      const footer = page.querySelector<HTMLElement>(".marketing-footer");
      const footerWordmarkWrap = footer?.querySelector<HTMLElement>(".marketing-footer-wordmark-wrap");
      const footerWordmark = footer?.querySelectorAll<SVGPathElement>(".marketing-footer-wordmark-path");

      if (footer && footerWordmarkWrap) {
        gsap.fromTo(footerWordmarkWrap, { y: 28, autoAlpha: 0.35, filter: "blur(5px)" }, {
          y: 0,
          autoAlpha: 1,
          filter: "blur(0px)",
          duration: 1,
          ease: "power2.out",
          scrollTrigger: { trigger: footer, start: "top 92%", once: true },
        });
      }
      if (footer && footerWordmark?.length) {
        let wordmarkAnimation: ReturnType<typeof animate> | undefined;
        const playWordmark = () => {
          if (!wordmarkAnimation) {
            const drawables = svg.createDrawable(footerWordmark);
            if (!drawables.length) return;
            wordmarkAnimation = animate(drawables, {
              draw: ["0 0", "0 1", "1 1"],
              delay: stagger(90),
              duration: 1800,
              ease: "inOutQuad",
              loop: true,
            });
            footerAnimations.push(wordmarkAnimation);
          } else {
            wordmarkAnimation.play();
          }
        };
        ScrollTrigger.create({
          trigger: footer,
          start: "top 92%",
          onEnter: playWordmark,
          onEnterBack: playWordmark,
          onLeave: () => wordmarkAnimation?.pause(),
          onLeaveBack: () => wordmarkAnimation?.pause(),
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

    query.add("(prefers-reduced-motion: no-preference)", () => {
      const heroStage = page.querySelector<HTMLElement>(".marketing-hero-stage-track");
      const heroVisual = page.querySelector<HTMLElement>(".marketing-hero-visual");
      if (!heroStage || !heroVisual) return;

      gsap.fromTo(heroVisual, { y: 96, autoAlpha: 0 }, {
        y: 0,
        autoAlpha: 1,
        ease: "none",
        scrollTrigger: {
          trigger: heroStage,
          start: () => Math.max(48, heroStage.getBoundingClientRect().top + window.scrollY - window.innerHeight * 0.75),
          end: () => "+=" + Math.round(window.innerHeight * 0.28),
          scrub: 0.25,
        },
      });
    });

    return () => {
      footerAnimations.forEach((animation) => animation.revert());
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
      <div className="marketing-pricing-heading marketing-reveal"><h2>A plan for<br /><em>every stage.</em></h2><p>Start free, then add capacity as your business grows. Prices exclude GST.</p></div>
      <div className="marketing-pricing-grid" data-marketing-stagger>
        <article className="marketing-plan" data-marketing-stagger-item><p className="marketing-plan-name">Free</p><h3>₹0 <span>forever</span></h3><p className="marketing-plan-for">For small shops getting started</p><ul><li>2 team members</li><li>500 active products</li><li>200 invoices per month</li><li>1 branch · 1 warehouse</li></ul><Button asChild variant="unstyled"><a className="marketing-button" href={signupHref}>Start free <ArrowRight size={15} /></a></Button></article>
        <article className="marketing-plan" data-marketing-stagger-item><p className="marketing-plan-name">Starter</p><h3>₹499 <span>/ month</span></h3><p className="marketing-plan-for">₹4,999 per year · save ₹989</p><ul><li>5 team members</li><li>5,000 active products</li><li>3,000 invoices per month</li><li>1 branch · 3 warehouses</li></ul><p className="marketing-plan-coming">Paid plans coming soon</p></article>
        <article className="marketing-plan marketing-plan--featured" data-marketing-stagger-item><p className="marketing-plan-name">Business <span>POPULAR</span></p><h3>₹1,499 <span>/ month</span></h3><p className="marketing-plan-for">₹14,999 per year · save ₹2,989</p><ul><li>20 team members</li><li>Unlimited active products</li><li>Unlimited invoices*</li><li>5 branches · 10 warehouses</li></ul><p className="marketing-plan-coming">Paid plans coming soon</p></article>
      </div>
      <p className="marketing-pricing-footnote">*Unlimited invoices are subject to fair use. Prices are shown before GST.</p>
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
        <details><summary>What can I manage in Stockroom?<span>+</span></summary><p>Products and stock, purchases, sales, invoices, payments, returns, and sales reports.</p></details>
        <details id="faq-import"><summary>Can I bring products from Excel?<span>+</span></summary><p>Yes. Save your product sheet as CSV and import it. You can import up to 250 products at a time. Opening stock is entered separately.</p></details>
        <details><summary>How many branches and warehouses can I have?<span>+</span></summary><p>Free includes 1 branch and 1 warehouse. Starter includes 1 branch and 3 warehouses. Business includes 5 branches and 10 warehouses.</p></details>
        <details id="faq-export"><summary>Can I export my data?<span>+</span></summary><p>Yes. You can export supported Stockroom records as CSV files.</p></details>
        <details><summary>What is included in Free?<span>+</span></summary><p>Free is ₹0 forever and includes 2 users, 500 active products, 200 invoices per month, 1 branch, and 1 warehouse.</p></details>
        <details><summary>Can I review the items on a sale?<span>+</span></summary><p>Yes. Open a sale from the sales report to view the items recorded on it.</p></details>
      </div>
    </section>

    <footer className="marketing-footer">
      <div className="marketing-footer-main">
        <div className="marketing-footer-brand">
          <a className="marketing-footer-brand-link" href="/" aria-label="Stockroom home"><span className="marketing-footer-brand-mark"><Package size={18} strokeWidth={2} /></span><span>stockroom<span className="marketing-brand-dot">.</span></span></a>
          <p>Inventory that keeps the day in view. Stock, sales, invoices, and payments, all connected.</p>
        </div>
        <nav className="marketing-footer-desktop-links" aria-label="Footer navigation">
          {footerLinkGroups.map((group) => <section className="marketing-footer-link-group" key={group.title}><h2>{group.title}</h2><ul>{group.links.map(([label, href]) => <li key={label}><a href={href}>{label}</a></li>)}</ul></section>)}
        </nav>
        <nav className="marketing-footer-mobile-links" aria-label="Footer navigation">
          {footerLinkGroups.map((group, index) => <details key={group.title} open={index === 0}><summary>{group.title}</summary><ul>{group.links.map(([label, href]) => <li key={label}><a href={href}>{label}</a></li>)}</ul></details>)}
        </nav>
      </div>
      <div className="marketing-footer-bottom"><span>© {new Date().getFullYear()} Stockroom. All rights reserved.</span><span>Prices shown before GST.</span></div>
      <div className="marketing-footer-wordmark-wrap">
      <svg className="marketing-footer-wordmark" viewBox="0 0 926 145" aria-hidden="true" focusable="false">
        <g>
          <path className="marketing-footer-wordmark-path" fillRule="evenodd" transform="translate(15.52 -67.1)" d="M4.48,172.18 L39.99,168.84 C41.46,173.06 43.51,176.07 46.14,177.89 C48.78,179.71 52.29,180.62 56.69,180.62 C61.49,180.62 65.21,179.59 67.85,177.54 C69.9,176.02 70.93,174.12 70.93,171.84 C70.93,169.27 69.58,167.28 66.88,165.87 C64.95,164.88 59.82,163.65 51.5,162.19 C39.08,160.02 30.45,158.02 25.62,156.17 C20.79,154.33 16.71,151.21 13.4,146.82 C10.09,142.43 8.44,137.43 8.44,131.81 C8.44,125.66 10.22,120.36 13.8,115.91 C17.37,111.47 22.29,108.14 28.56,105.95 C34.83,103.75 43.24,102.66 53.79,102.66 C64.92,102.66 73.14,103.51 78.44,105.21 C83.75,106.9 88.17,109.54 91.71,113.12 C95.26,116.69 98.2,121.52 100.55,127.62 L66.62,130.96 C65.74,127.97 64.28,125.77 62.23,124.37 C59.41,122.49 56.02,121.55 52.03,121.55 C47.99,121.55 45.04,122.27 43.2,123.7 C41.35,125.14 40.43,126.88 40.43,128.92 C40.43,131.21 41.6,132.93 43.95,134.1 C46.29,135.27 51.39,136.33 59.24,137.26 C71.13,138.61 79.98,140.48 85.78,142.88 C91.58,145.28 96.02,148.71 99.1,153.15 C102.17,157.6 103.71,162.49 103.71,167.82 C103.71,173.2 102.09,178.44 98.83,183.53 C95.58,188.63 90.45,192.68 83.45,195.69 C76.45,198.71 66.91,200.21 54.84,200.21 C37.79,200.21 25.65,197.78 18.41,192.92 C11.18,188.06 6.53,181.14 4.48,172.18 Z" />
          <path className="marketing-footer-wordmark-path" fillRule="evenodd" transform="translate(108.31 -67.1)" d="M53.96,69.26 L53.96,104.77 L73.65,104.77 L73.65,130.96 L53.96,130.96 L53.96,164.03 C53.96,168 54.35,170.63 55.11,171.92 C56.28,173.91 58.33,174.9 61.26,174.9 C63.9,174.9 67.59,174.14 72.33,172.62 L74.97,197.31 C66.12,199.25 57.86,200.21 50.19,200.21 C41.28,200.21 34.72,199.07 30.5,196.79 C26.28,194.51 23.16,191.04 21.14,186.39 C19.12,181.74 18.11,174.2 18.11,163.79 L18.11,130.96 L4.92,130.96 L4.92,104.77 L18.11,104.77 L18.11,87.63 Z" />
          <path className="marketing-footer-wordmark-path" fillRule="evenodd" transform="translate(170.86 -67.1)" d="M6.42,151.7 C6.42,137.46 11.22,125.73 20.83,116.5 C30.44,107.27 43.42,102.66 59.77,102.66 C78.46,102.66 92.58,108.08 102.13,118.92 C109.8,127.65 113.64,138.4 113.64,151.17 C113.64,165.53 108.88,177.29 99.36,186.46 C89.84,195.63 76.67,200.21 59.85,200.21 C44.85,200.21 32.72,196.41 23.47,188.79 C12.1,179.36 6.42,166.99 6.42,151.7 Z M42.28,151.61 C42.28,159.93 43.96,166.08 47.33,170.07 C50.7,174.05 54.93,176.04 60.03,176.04 C65.19,176.04 69.42,174.08 72.73,170.16 C76.04,166.23 77.7,159.93 77.7,151.26 C77.7,143.17 76.03,137.15 72.69,133.2 C69.35,129.24 65.21,127.27 60.29,127.27 C55.08,127.27 50.77,129.27 47.37,133.29 C43.97,137.3 42.28,143.41 42.28,151.61 Z" />
          <path className="marketing-footer-wordmark-path" fillRule="evenodd" transform="translate(272 -67.1)" d="M80.42,161.54 L114.43,165.41 C112.56,172.5 109.48,178.64 105.21,183.82 C100.93,189.01 95.46,193.04 88.81,195.91 C82.16,198.78 73.71,200.21 63.46,200.21 C53.55,200.21 45.31,199.29 38.72,197.45 C32.12,195.61 26.46,192.62 21.71,188.49 C16.96,184.37 13.24,179.52 10.55,173.96 C7.85,168.4 6.5,161.02 6.5,151.83 C6.5,142.23 8.14,134.24 11.43,127.86 C13.83,123.17 17.11,118.97 21.27,115.26 C25.43,111.54 29.71,108.77 34.1,106.96 C41.07,104.09 50.01,102.66 60.91,102.66 C76.14,102.66 87.76,105.38 95.76,110.83 C103.75,116.28 109.37,124.25 112.59,134.74 L78.93,139.22 C77.87,135.23 75.95,132.23 73.17,130.21 C70.39,128.19 66.65,127.18 61.96,127.18 C56.04,127.18 51.25,129.3 47.59,133.54 C43.93,137.78 42.1,144.2 42.1,152.8 C42.1,160.46 43.92,166.28 47.55,170.26 C51.18,174.23 55.81,176.22 61.44,176.22 C66.12,176.22 70.06,175.02 73.26,172.62 C76.45,170.21 78.84,166.52 80.42,161.54 Z" />
          <path className="marketing-footer-wordmark-path" fillRule="evenodd" transform="translate(369.62 -64.99)" d="M10.81,69.26 L47.37,69.26 L47.37,135.77 L74.09,104.77 L118.13,104.77 L84.64,137.46 L120.06,198.11 L79.75,198.11 L60.85,160.69 L47.37,173.85 L47.37,198.11 L10.81,198.11 Z" />
          <path className="marketing-footer-wordmark-path" fillRule="evenodd" transform="translate(472.52 -64.99)" d="M11.16,104.77 L44.65,104.77 L44.65,120.06 C47.87,113.44 51.2,108.88 54.62,106.39 C58.05,103.9 62.29,102.66 67.32,102.66 C72.6,102.66 78.37,104.3 84.64,107.58 L73.56,133.07 C69.35,131.31 66.01,130.43 63.54,130.43 C58.86,130.43 55.22,132.36 52.65,136.23 C48.96,141.68 47.11,151.88 47.11,166.82 L47.11,198.11 L11.16,198.11 Z" />
          <path className="marketing-footer-wordmark-path" fillRule="evenodd" transform="translate(544.74 -67.1)" d="M6.42,151.7 C6.42,137.46 11.22,125.73 20.83,116.5 C30.44,107.27 43.42,102.66 59.77,102.66 C78.46,102.66 92.58,108.08 102.13,118.92 C109.8,127.65 113.64,138.4 113.64,151.17 C113.64,165.53 108.88,177.29 99.36,186.46 C89.84,195.63 76.67,200.21 59.85,200.21 C44.85,200.21 32.72,196.41 23.47,188.79 C12.1,179.36 6.42,166.99 6.42,151.7 Z M42.28,151.61 C42.28,159.93 43.96,166.08 47.33,170.07 C50.7,174.05 54.93,176.04 60.03,176.04 C65.19,176.04 69.42,174.08 72.73,170.16 C76.04,166.23 77.7,159.93 77.7,151.26 C77.7,143.17 76.03,137.15 72.69,133.2 C69.35,129.24 65.21,127.27 60.29,127.27 C55.08,127.27 50.77,129.27 47.37,133.29 C43.97,137.3 42.28,143.41 42.28,151.61 Z" />
          <path className="marketing-footer-wordmark-path" fillRule="evenodd" transform="translate(645.97 -67.1)" d="M6.42,151.7 C6.42,137.46 11.22,125.73 20.83,116.5 C30.44,107.27 43.42,102.66 59.77,102.66 C78.46,102.66 92.58,108.08 102.13,118.92 C109.8,127.65 113.64,138.4 113.64,151.17 C113.64,165.53 108.88,177.29 99.36,186.46 C89.84,195.63 76.67,200.21 59.85,200.21 C44.85,200.21 32.72,196.41 23.47,188.79 C12.1,179.36 6.42,166.99 6.42,151.7 Z M42.28,151.61 C42.28,159.93 43.96,166.08 47.33,170.07 C50.7,174.05 54.93,176.04 60.03,176.04 C65.19,176.04 69.42,174.08 72.73,170.16 C76.04,166.23 77.7,159.93 77.7,151.26 C77.7,143.17 76.03,137.15 72.69,133.2 C69.35,129.24 65.21,127.27 60.29,127.27 C55.08,127.27 50.77,129.27 47.37,133.29 C43.97,137.3 42.28,143.41 42.28,151.61 Z" />
          <path className="marketing-footer-wordmark-path" fillRule="evenodd" transform="translate(742.54 -64.99)" d="M11.07,104.77 L44.47,104.77 L44.47,118.39 C49.28,112.71 54.14,108.66 59.04,106.26 C63.94,103.86 69.85,102.66 76.78,102.66 C84.23,102.66 90.12,103.97 94.47,106.61 C98.81,109.25 102.36,113.17 105.12,118.39 C110.73,112.29 115.85,108.15 120.48,105.95 C125.1,103.75 130.81,102.66 137.59,102.66 C147.6,102.66 155.41,105.63 161.03,111.58 C166.64,117.52 169.45,126.83 169.45,139.48 L169.45,198.11 L133.59,198.11 L133.59,144.93 C133.59,140.71 132.78,137.58 131.14,135.53 C128.75,132.3 125.77,130.69 122.21,130.69 C118,130.69 114.62,132.22 112.05,135.26 C109.48,138.31 108.19,143.2 108.19,149.94 L108.19,198.11 L72.33,198.11 L72.33,146.69 C72.33,142.59 72.1,139.8 71.63,138.34 C70.86,136 69.54,134.11 67.66,132.67 C65.78,131.24 63.57,130.52 61.05,130.52 C56.93,130.52 53.55,132.07 50.9,135.18 C48.26,138.28 46.93,143.38 46.93,150.47 L46.93,198.11 L11.07,198.11 Z" />
        </g>
      </svg>
      </div>
    </footer>
  </main>;
}
