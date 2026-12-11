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
      <a className="marketing-brand" href="/" aria-label="StockSpace home">
        <span className="marketing-brand-mark"><Package size={17} strokeWidth={2.1} /></span>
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
        <h1 id="marketing-title">Manage stock, orders, and <em>payments in one place.</em></h1>
        <p className="hero-description">See what’s available at each warehouse, what’s waiting to ship, and which invoices are still unpaid.</p>
      </div>

      <div className="marketing-hero-stage-track"><div className="marketing-hero-stage"><div className="marketing-hero-stack"><div className="marketing-hero-visual"><img className="marketing-dashboard-image" src="/dashboard-preview.png" alt="StockSpace business dashboard with sales, stock, and recent activity" /></div></div></div></div>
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
        <details><summary>What can I manage in StockSpace?<span>+</span></summary><p>Products and stock, purchases, sales, invoices, payments, returns, and sales reports.</p></details>
        <details id="faq-import"><summary>Can I bring products from Excel?<span>+</span></summary><p>Yes. Save your product sheet as CSV and import it. You can import up to 250 products at a time. Opening stock is entered separately.</p></details>
        <details><summary>How many branches and warehouses can I have?<span>+</span></summary><p>Free includes 1 branch and 1 warehouse. Starter includes 1 branch and 3 warehouses. Business includes 5 branches and 10 warehouses.</p></details>
        <details id="faq-export"><summary>Can I export my data?<span>+</span></summary><p>Yes. You can export supported StockSpace records as CSV files.</p></details>
        <details><summary>What is included in Free?<span>+</span></summary><p>Free is ₹0 forever and includes 2 users, 500 active products, 200 invoices per month, 1 branch, and 1 warehouse.</p></details>
        <details><summary>Can I review the items on a sale?<span>+</span></summary><p>Yes. Open a sale from the sales report to view the items recorded on it.</p></details>
      </div>
    </section>

    <footer className="marketing-footer">
      <div className="marketing-footer-main">
        <div className="marketing-footer-brand">
          <a className="marketing-footer-brand-link" href="/" aria-label="StockSpace home"><span className="marketing-footer-brand-mark"><Package size={18} strokeWidth={2} /></span><span>StockSpace<span className="marketing-brand-dot">.</span></span></a>
          <p>Inventory that keeps the day in view. Stock, sales, invoices, and payments, all connected.</p>
        </div>
        <nav className="marketing-footer-desktop-links" aria-label="Footer navigation">
          {footerLinkGroups.map((group) => <section className="marketing-footer-link-group" key={group.title}><h2>{group.title}</h2><ul>{group.links.map(([label, href]) => <li key={label}><a href={href}>{label}</a></li>)}</ul></section>)}
        </nav>
        <nav className="marketing-footer-mobile-links" aria-label="Footer navigation">
          {footerLinkGroups.map((group, index) => <details key={group.title} open={index === 0}><summary>{group.title}</summary><ul>{group.links.map(([label, href]) => <li key={label}><a href={href}>{label}</a></li>)}</ul></details>)}
        </nav>
      </div>
      <div className="marketing-footer-bottom"><span>© {new Date().getFullYear()} StockSpace. All rights reserved.</span><span>Prices shown before GST.</span></div>
      <div className="marketing-footer-wordmark-wrap">
      <svg className="marketing-footer-wordmark" viewBox="0 0 732 140" aria-hidden="true" focusable="false">
          <path className="marketing-footer-wordmark-path" transform="translate(4 107)" d="M4.625,-29.8125L22.625,-31.5625C23.7083320617676,-25.5208320617676 25.90625,-21.0833320617676 29.21875,-18.25 32.53125,-15.4166660308838 37,-14 42.625,-14 48.5833282470703,-14 53.0729141235352,-15.2604160308838 56.09375,-17.78125 59.1145820617676,-20.3020820617676 60.625,-23.25 60.625,-26.625 60.625,-28.7916660308838 59.9895820617676,-30.6354160308838 58.71875,-32.15625 57.4479141235352,-33.6770820617676 55.2291641235352,-35 52.0625,-36.125 49.8958320617676,-36.875 44.9583320617676,-38.2083320617676 37.25,-40.125 27.3333320617676,-42.5833320617676 20.375,-45.6041641235352 16.375,-49.1875 10.75,-54.2291641235352 7.9375,-60.375 7.9375,-67.625 7.9375,-72.2916641235352 9.26041603088379,-76.65625 11.90625,-80.71875 14.5520830154419,-84.78125 18.3645820617676,-87.875 23.34375,-90 28.3229160308838,-92.125 34.3333320617676,-93.1875 41.375,-93.1875 52.875,-93.1875 61.53125,-90.6666641235352 67.34375,-85.625 73.15625,-80.5833282470703 76.2083282470703,-73.8541641235352 76.5,-65.4375L58,-64.625C57.2083282470703,-69.3333282470703 55.5104141235352,-72.71875 52.90625,-74.78125 50.3020820617676,-76.84375 46.3958320617676,-77.875 41.1875,-77.875 35.8125,-77.875 31.6041660308838,-76.7708282470703 28.5625,-74.5625 26.6041660308838,-73.1458282470703 25.625,-71.25 25.625,-68.875 25.625,-66.7083282470703 26.5416660308838,-64.8541641235352 28.375,-63.3125 30.7083320617676,-61.3541641235352 36.375,-59.3124961853027 45.375,-57.1875 54.3749961853027,-55.0624961853027 61.0312461853027,-52.8645782470703 65.34375,-50.59375 69.65625,-48.3229141235352 73.03125,-45.21875 75.46875,-41.28125 77.90625,-37.34375 79.125,-32.4791641235352 79.125,-26.6875 79.125,-21.4375 77.6666641235352,-16.5208320617676 74.75,-11.9375 71.8333282470703,-7.35416650772095 67.7083282470703,-3.94791650772095 62.375,-1.71875 57.0416641235352,0.510416567325592 50.3958282470703,1.625 42.4375,1.625 30.8541660308838,1.625 21.9583320617676,-1.05208349227905 15.75,-6.40625 9.54166603088379,-11.7604160308838 5.83333301544189,-19.5625 4.625,-29.8125z" />
          <path className="marketing-footer-wordmark-path" transform="translate(89 107)" d="M39.625,-66.375L39.625,-52.375 27.625,-52.375 27.625,-25.625C27.625,-20.2083320617676 27.7395820617676,-17.0520820617676 27.96875,-16.15625 28.1979141235352,-15.2604160308838 28.7187480926514,-14.5208320617676 29.53125,-13.9375 30.3437480926514,-13.3541660308838 31.3333320617676,-13.0625 32.5,-13.0625 34.125,-13.0625 36.4791641235352,-13.625 39.5625,-14.75L41.0625,-1.125C36.9791641235352,0.624999940395355 32.3541641235352,1.5 27.1875,1.5 24.0208320617676,1.5 21.1666660308838,0.968749940395355 18.625,-0.09375 16.0833320617676,-1.15624988079071 14.2187490463257,-2.53125 13.03125,-4.21875 11.84375,-5.90624952316284 11.0208330154419,-8.1875 10.5625,-11.0625 10.1875,-13.1041660308838 10,-17.2291660308838 10,-23.4375L10,-52.375 1.9375,-52.375 1.9375,-66.375 10,-66.375 10,-79.5625 27.625,-89.8125 27.625,-66.375z" />
          <path className="marketing-footer-wordmark-path" transform="translate(132 107)" d="M5.125,-34.125C5.125,-39.9583320617676 6.5625,-45.6041641235352 9.4375,-51.0625 12.3125,-56.5208282470703 16.3854160308838,-60.6874961853027 21.65625,-63.5625 26.9270820617676,-66.4375 32.8125,-67.875 39.3125,-67.875 49.3541641235352,-67.875 57.5833282470703,-64.6145782470703 64,-58.09375 70.4166641235352,-51.5729141235352 73.625,-43.3333320617676 73.625,-33.375 73.625,-23.3333320617676 70.3854141235352,-15.0104160308838 63.90625,-8.40625 57.4270782470703,-1.80208349227905 49.2708282470703,1.5 39.4375,1.5 33.3541641235352,1.5 27.5520820617676,0.124999940395355 22.03125,-2.625 16.5104160308838,-5.37499952316284 12.3125,-9.40625 9.4375,-14.71875 6.5625,-20.03125 5.125,-26.5 5.125,-34.125z M23.125,-33.1875C23.125,-26.6041660308838 24.6875,-21.5625 27.8125,-18.0625 30.9375,-14.5625 34.7916641235352,-12.8125 39.375,-12.8125 43.9583320617676,-12.8125 47.8020820617676,-14.5625 50.90625,-18.0625 54.0104141235352,-21.5625 55.5625,-26.6458320617676 55.5625,-33.3125 55.5625,-39.8125 54.0104141235352,-44.8125 50.90625,-48.3125 47.8020820617676,-51.8125 43.9583320617676,-53.5625 39.375,-53.5625 34.7916641235352,-53.5625 30.9375,-51.8125 27.8125,-48.3125 24.6875,-44.8125 23.125,-39.7708320617676 23.125,-33.1875z" />
          <path className="marketing-footer-wordmark-path" transform="translate(210 107)" d="M67.0625,-46.75L49.75,-43.625C49.1666641235352,-47.0833320617676 47.84375,-49.6875 45.78125,-51.4375 43.71875,-53.1875 41.0416641235352,-54.0625 37.75,-54.0625 33.375,-54.0625 29.8854160308838,-52.5520820617676 27.28125,-49.53125 24.6770820617676,-46.5104141235352 23.375,-41.4583320617676 23.375,-34.375 23.375,-26.5 24.6979160308838,-20.9375 27.34375,-17.6875 29.9895820617676,-14.4375 33.5416641235352,-12.8125 38,-12.8125 41.3333320617676,-12.8125 44.0625,-13.7604160308838 46.1875,-15.65625 48.3125,-17.5520820617676 49.8125,-20.8125 50.6875,-25.4375L67.9375,-22.5C66.1458282470703,-14.5833330154419 62.7083282470703,-8.60416603088379 57.625,-4.5625 52.5416641235352,-0.520833432674408 45.7291641235352,1.5 37.1875,1.5 27.4791660308838,1.5 19.7395820617676,-1.5625 13.96875,-7.6875 8.19791603088379,-13.8124990463257 5.3125,-22.2916660308838 5.3125,-33.125 5.3125,-44.0833320617676 8.20833396911621,-52.6145820617676 14,-58.71875 19.7916660308838,-64.8229141235352 27.625,-67.875 37.5,-67.875 45.5833320617676,-67.875 52.0104141235352,-66.1354141235352 56.78125,-62.65625 61.5520782470703,-59.1770820617676 64.9791641235352,-53.875 67.0625,-46.75z" />
          <path className="marketing-footer-wordmark-path" transform="translate(281 107)" d="M8.5625,0L8.5625,-91.625 26.125,-91.625 26.125,-43 46.6875,-66.375 68.3125,-66.375 45.625,-42.125 69.9375,0 51,0 34.3125,-29.8125 26.125,-21.25 26.125,0z" />
          <path className="marketing-footer-wordmark-path" transform="translate(352 107)" d="M4.625,-29.8125L22.625,-31.5625C23.7083320617676,-25.5208320617676 25.90625,-21.0833320617676 29.21875,-18.25 32.53125,-15.4166660308838 37,-14 42.625,-14 48.5833282470703,-14 53.0729141235352,-15.2604160308838 56.09375,-17.78125 59.1145820617676,-20.3020820617676 60.625,-23.25 60.625,-26.625 60.625,-28.7916660308838 59.9895820617676,-30.6354160308838 58.71875,-32.15625 57.4479141235352,-33.6770820617676 55.2291641235352,-35 52.0625,-36.125 49.8958320617676,-36.875 44.9583320617676,-38.2083320617676 37.25,-40.125 27.3333320617676,-42.5833320617676 20.375,-45.6041641235352 16.375,-49.1875 10.75,-54.2291641235352 7.9375,-60.375 7.9375,-67.625 7.9375,-72.2916641235352 9.26041603088379,-76.65625 11.90625,-80.71875 14.5520830154419,-84.78125 18.3645820617676,-87.875 23.34375,-90 28.3229160308838,-92.125 34.3333320617676,-93.1875 41.375,-93.1875 52.875,-93.1875 61.53125,-90.6666641235352 67.34375,-85.625 73.15625,-80.5833282470703 76.2083282470703,-73.8541641235352 76.5,-65.4375L58,-64.625C57.2083282470703,-69.3333282470703 55.5104141235352,-72.71875 52.90625,-74.78125 50.3020820617676,-76.84375 46.3958320617676,-77.875 41.1875,-77.875 35.8125,-77.875 31.6041660308838,-76.7708282470703 28.5625,-74.5625 26.6041660308838,-73.1458282470703 25.625,-71.25 25.625,-68.875 25.625,-66.7083282470703 26.5416660308838,-64.8541641235352 28.375,-63.3125 30.7083320617676,-61.3541641235352 36.375,-59.3124961853027 45.375,-57.1875 54.3749961853027,-55.0624961853027 61.0312461853027,-52.8645782470703 65.34375,-50.59375 69.65625,-48.3229141235352 73.03125,-45.21875 75.46875,-41.28125 77.90625,-37.34375 79.125,-32.4791641235352 79.125,-26.6875 79.125,-21.4375 77.6666641235352,-16.5208320617676 74.75,-11.9375 71.8333282470703,-7.35416650772095 67.7083282470703,-3.94791650772095 62.375,-1.71875 57.0416641235352,0.510416567325592 50.3958282470703,1.625 42.4375,1.625 30.8541660308838,1.625 21.9583320617676,-1.05208349227905 15.75,-6.40625 9.54166603088379,-11.7604160308838 5.83333301544189,-19.5625 4.625,-29.8125z" />
          <path className="marketing-footer-wordmark-path" transform="translate(437 107)" d="M8.6875,-66.375L25.0625,-66.375 25.0625,-56.625C27.1875,-59.9583320617676 30.0625,-62.6666641235352 33.6875,-64.75 37.3125,-66.8333282470703 41.3333320617676,-67.875 45.75,-67.875 53.4583320617676,-67.875 60,-64.8541641235352 65.375,-58.8125 70.75,-52.7708320617676 73.4375,-44.3541641235352 73.4375,-33.5625 73.4375,-22.4791660308838 70.7291641235352,-13.8645830154419 65.3125,-7.71875 59.8958282470703,-1.57291674613953 53.3333282470703,1.5 45.625,1.5 41.9583320617676,1.5 38.6354141235352,0.770833253860474 35.65625,-0.6875 32.6770820617676,-2.14583325386047 29.5416660308838,-4.64583301544189 26.25,-8.1875L26.25,25.25 8.6875,25.25z M26.0625,-34.3125C26.0624980926514,-26.8541660308838 27.5416641235352,-21.34375 30.5,-17.78125 33.4583320617676,-14.21875 37.0625,-12.4375 41.3125,-12.4375 45.3958320617676,-12.4375 48.7916641235352,-14.0729160308838 51.5,-17.34375 54.2083320617676,-20.6145820617676 55.5625,-25.9791660308838 55.5625,-33.4375 55.5625,-40.3958320617676 54.1666641235352,-45.5625 51.375,-48.9375 48.5833320617676,-52.3124961853027 45.125,-53.9999961853027 41,-54 36.7083320617676,-53.9999961853027 33.1458320617676,-52.3437461853027 30.3125,-49.03125 27.4791641235352,-45.71875 26.0624980926514,-40.8125 26.0625,-34.3125z" />
          <path className="marketing-footer-wordmark-path" transform="translate(515 107)" d="M22.3125,-46.125L6.375,-49C8.16666603088379,-55.4166641235352 11.25,-60.1666641235352 15.625,-63.25 20,-66.3333282470703 26.5,-67.875 35.125,-67.875 42.9583320617676,-67.875 48.7916641235352,-66.9479141235352 52.625,-65.09375 56.4583320617676,-63.2395820617676 59.15625,-60.8854141235352 60.71875,-58.03125 62.28125,-55.1770820617676 63.0625,-49.9375 63.0625,-42.3125L62.875,-21.8125C62.875,-15.9791660308838 63.15625,-11.6770830154419 63.71875,-8.90625 64.28125,-6.13541650772095 65.3333282470703,-3.16666650772095 66.875,0L49.5,0C49.0416641235352,-1.16666662693024 48.4791641235352,-2.89583349227905 47.8125,-5.1875 47.5208320617676,-6.22916603088379 47.3125,-6.91666603088379 47.1875,-7.25 44.1875,-4.33333301544189 40.9791641235352,-2.14583325386047 37.5625,-0.6875 34.1458320617676,0.770833253860474 30.4999980926514,1.5 26.625,1.5 19.7916660308838,1.5 14.40625,-0.354166805744171 10.46875,-4.0625 6.53125,-7.77083301544189 4.5625,-12.4583339691162 4.5625,-18.125 4.5625,-21.875 5.45833301544189,-25.21875 7.25,-28.15625 9.04166603088379,-31.09375 11.5520830154419,-33.34375 14.78125,-34.90625 18.0104160308838,-36.46875 22.6666679382324,-37.8333320617676 28.75,-39 36.9583320617676,-40.5416641235352 42.6458320617676,-41.9791641235352 45.8125,-43.3125L45.8125,-45.0625C45.8125,-48.4375 44.9791641235352,-50.84375 43.3125,-52.28125 41.6458320617676,-53.71875 38.5,-54.4375 33.875,-54.4375 30.75,-54.4375 28.3125,-53.8229141235352 26.5625,-52.59375 24.8125,-51.3645820617676 23.3958320617676,-49.2083320617676 22.3125,-46.125z M45.8125,-31.875C43.5625,-31.1249980926514 40,-30.2291641235352 35.125,-29.1875 30.25,-28.1458320617676 27.0625,-27.125 25.5625,-26.125 23.2708320617676,-24.5 22.125,-22.4375 22.125,-19.9375 22.125,-17.4791660308838 23.0416660308838,-15.3541660308838 24.875,-13.5625 26.7083320617676,-11.7708330154419 29.0416660308838,-10.875 31.875,-10.875 35.0416641235352,-10.875 38.0625,-11.9166660308838 40.9375,-14 43.0625,-15.5833330154419 44.4583320617676,-17.5208320617676 45.125,-19.8125 45.5833320617676,-21.3125 45.8125,-24.1666660308838 45.8125,-28.375z" />
          <path className="marketing-footer-wordmark-path" transform="translate(586 107)" d="M67.0625,-46.75L49.75,-43.625C49.1666641235352,-47.0833320617676 47.84375,-49.6875 45.78125,-51.4375 43.71875,-53.1875 41.0416641235352,-54.0625 37.75,-54.0625 33.375,-54.0625 29.8854160308838,-52.5520820617676 27.28125,-49.53125 24.6770820617676,-46.5104141235352 23.375,-41.4583320617676 23.375,-34.375 23.375,-26.5 24.6979160308838,-20.9375 27.34375,-17.6875 29.9895820617676,-14.4375 33.5416641235352,-12.8125 38,-12.8125 41.3333320617676,-12.8125 44.0625,-13.7604160308838 46.1875,-15.65625 48.3125,-17.5520820617676 49.8125,-20.8125 50.6875,-25.4375L67.9375,-22.5C66.1458282470703,-14.5833330154419 62.7083282470703,-8.60416603088379 57.625,-4.5625 52.5416641235352,-0.520833432674408 45.7291641235352,1.5 37.1875,1.5 27.4791660308838,1.5 19.7395820617676,-1.5625 13.96875,-7.6875 8.19791603088379,-13.8124990463257 5.3125,-22.2916660308838 5.3125,-33.125 5.3125,-44.0833320617676 8.20833396911621,-52.6145820617676 14,-58.71875 19.7916660308838,-64.8229141235352 27.625,-67.875 37.5,-67.875 45.5833320617676,-67.875 52.0104141235352,-66.1354141235352 56.78125,-62.65625 61.5520782470703,-59.1770820617676 64.9791641235352,-53.875 67.0625,-46.75z" />
          <path className="marketing-footer-wordmark-path" transform="translate(657 107)" d="M47.625,-21.125L65.125,-18.1875C62.875,-11.7708330154419 59.3229141235352,-6.88541650772095 54.46875,-3.53125 49.6145820617676,-0.177083432674408 43.5416641235352,1.5 36.25,1.5 24.7083320617676,1.5 16.1666660308838,-2.27083349227905 10.625,-9.8125 6.25,-15.8541660308838 4.0625,-23.4791679382324 4.0625,-32.6875 4.0625,-43.6875 6.9375,-52.3020820617676 12.6875,-58.53125 18.4375,-64.7604141235352 25.7083320617676,-67.875 34.5,-67.875 44.3749961853027,-67.875 52.1666641235352,-64.6145782470703 57.875,-58.09375 63.5833320617676,-51.5729141235352 66.3125,-41.5833320617676 66.0625,-28.125L22.0625,-28.125C22.1875,-22.9166660308838 23.6041660308838,-18.8645820617676 26.3125,-15.96875 29.0208320617676,-13.0729160308838 32.3958320617676,-11.625 36.4375,-11.625 39.1875,-11.625 41.5,-12.375 43.375,-13.875 45.25,-15.3749990463257 46.6666641235352,-17.7916660308838 47.625,-21.125z M48.625,-38.875C48.5,-43.9583320617676 47.1875,-47.8229141235352 44.6875,-50.46875 42.1875,-53.1145820617676 39.1458320617676,-54.4375 35.5625,-54.4375 31.7291641235352,-54.4375 28.5624980926514,-53.0416641235352 26.0625,-50.25 23.5625,-47.4583320617676 22.3333320617676,-43.6666641235352 22.375,-38.875z" />
      </svg>
      </div>
    </footer>
  </main>;
}
