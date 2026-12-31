import { guides } from "./search-pages";

const actions = <p><a className="guide-signup" href="https://app.stockspace.in/signup">Start free</a> <a href="/demo">Explore the demo</a></p>;

export default function GuidePage({guide}: {guide: typeof guides[number]}) {
  return <main className="search-guide"><header><a href="/">StockSpace</a> / {guide.label}</header>
    <article><h1>{"heading" in guide ? guide.heading : guide.title}</h1><p>{guide.description}</p>
    {"planLimits" in guide && <table>
      <caption>StockSpace Free plan limits</caption>
      <thead><tr><th scope="col">Plan detail</th><th scope="col">What you get</th></tr></thead>
      <tbody>{guide.planLimits.map(([label, value]) => <tr key={label}><th scope="row">{label}</th><td>{value}</td></tr>)}</tbody>
    </table>}
    {guide.slug === "inventory-and-invoicing" && <section>
      <h2>From purchase to customer payment</h2>
      <p>A distributor starts with 20 boxes. Watch how a sale of 12 boxes changes the stock count and the amount due.</p>
      <table>
        <thead><tr><th scope="col">Action</th><th scope="col">On hand</th><th scope="col">Available</th></tr></thead>
        <tbody>
          <tr><th scope="row">Post a purchase receipt for 10 boxes</th><td>30</td><td>30</td></tr>
          <tr><th scope="row">Confirm the order and reserve 12</th><td>30</td><td>18</td></tr>
          <tr><th scope="row">Post the dispatch of 12</th><td>18</td><td>18</td></tr>
          <tr><th scope="row">Issue a ₹6,000 GST invoice for the dispatch</th><td>18</td><td>18</td></tr>
          <tr><th scope="row">Record a ₹2,500 payment</th><td>18</td><td>18</td></tr>
        </tbody>
      </table>
      <p>Posting the dispatch reduces stock on hand. The invoice and payment leave stock unchanged. Open the invoice or customer analysis to see the ₹3,500 still due.</p>
    </section>}
    {["inventory-and-invoicing", "retail-inventory-software"].includes(guide.slug) && <>
      <p>Start at ₹0 with 500 active products and 200 invoices per month. <a href="/free-inventory-software">See all free plan limits</a>.</p>
      {actions}
    </>}
    {guide.slug === "free-inventory-software" && actions}
    {guide.slug === "free-inventory-software"
      ? <p><a href="#spreadsheet-walkthrough">See how a shop moves from a spreadsheet to its first invoice</a></p>
      : guide.image && <img src={"/" + guide.image} alt={guide.imageAlt} />}
    {guide.sections.map(([heading, body]) => <section key={heading}><h2>{heading}</h2><p>{body}</p></section>)}
    {guide.slug === "free-inventory-software" && <section id="spreadsheet-walkthrough">
      <h2>Demo walkthrough: From a stock spreadsheet to your first invoice</h2>
      <p>In this example, a stationery shop tracks one warehouse. It starts with 20 notebooks, receives 10 more from a supplier, and sells 8 to a customer. The screenshots show the StockSpace screens using separate sample data.</p>
      <ol className="guide-steps">
        <li>
          <h3>Import the product catalog</h3>
          <p>Open <strong>Import products</strong> in the product catalog and download the CSV template. Copy the product details from Excel or Google Sheets, give each item a unique SKU such as NOTE-A5, and upload the file. Review the preview and fix any flagged rows before importing. Each upload accepts up to 250 new products.</p>
        </li>
        <li>
          <h3>Enter the opening count</h3>
          <p>Choose <strong>Fill opening stock</strong> and record the 20 notebooks you counted in the warehouse. The CSV import creates catalog records only, so set the opening quantity separately. Check <strong>Stock on hand</strong> before recording new purchases or sales.</p>
        </li>
        <li>
          <h3>Receive your first purchase</h3>
          <p>When the supplier delivers 10 notebooks, open the purchase order, enter the quantity that arrived, and select <strong>Post receipt</strong>. Stock on hand should now show 30 notebooks if no other movements were posted.</p>
          <figure>
            <img src={"/" + guide.image} alt={guide.imageAlt} loading="lazy" />
            <figcaption>Stock on hand shows the selected warehouse and its movement history.</figcaption>
          </figure>
        </li>
        <li>
          <h3>Dispatch the sale and issue the invoice</h3>
          <p>Open the sales order for eight notebooks and select <strong>Confirm and reserve</strong>. When the goods leave, select <strong>Record dispatch</strong> and post all eight units. The warehouse should now have 22 notebooks. In <strong>Dispatches and invoices</strong>, select <strong>Issue invoice</strong>, then record the payment when it arrives.</p>
          <figure>
            <img src="/sales-detail.png" alt="StockSpace sales order with a posted dispatch and a linked invoice." loading="lazy" />
            <figcaption>The sales order keeps the dispatch and its invoice together.</figcaption>
          </figure>
        </li>
      </ol>
    </section>}
    {guide.slug !== "free-inventory-software" && <p><a href="/free-inventory-software#spreadsheet-walkthrough">See how to import products and issue your first invoice on the free plan</a></p>}
    {guide.slug === "free-inventory-software" && <section>
      <h2>Free plan FAQs</h2>
      <h3>How long can I use StockSpace Free?</h3>
      <p>The ₹0 plan has no expiry. <a href="/pricing">Compare plans</a> if you need more users, invoices or locations.</p>
      <h3>Can I start with my Excel product list?</h3>
      <p>Yes. Copy your products into the CSV template and upload up to 250 new products at a time. <a href="#spreadsheet-walkthrough">Follow the import steps</a>.</p>
      <h3>Will a GST invoice deduct stock twice?</h3>
      <p>No. Posting the dispatch reduces stock. Issuing the invoice for that dispatch leaves the count unchanged. <a href="/inventory-and-invoicing">See the quantities at each step</a>.</p>
    </section>}
    {actions}
    </article><nav aria-label="Related guides">{guide.related.map((slug) => { const related = guides.find((item) => item.slug === slug); return related && <a key={related.slug} href={"/" + related.slug}>{related.label}</a>; })}</nav></main>;
}
