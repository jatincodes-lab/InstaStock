import { guides } from "./search-pages";

export default function GuidePage({guide}: {guide: typeof guides[number]}) {
  return <main className="search-guide"><header><a href="/">StockSpace</a> / {guide.label}</header>
    <article><h1>{guide.title}</h1><p>{guide.description}</p>
    {"planLimits" in guide && <table>
      <caption>StockSpace Free plan limits</caption>
      <thead><tr><th scope="col">Plan detail</th><th scope="col">What you get</th></tr></thead>
      <tbody>{guide.planLimits.map(([label, value]) => <tr key={label}><th scope="row">{label}</th><td>{value}</td></tr>)}</tbody>
    </table>}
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
    <p><a href="https://app.stockspace.in/signup">Start free</a> · <a href="/demo">Explore the demo</a></p>
    </article><nav aria-label="Related guides">{guide.related.map((slug) => { const related = guides.find((item) => item.slug === slug); return related && <a key={related.slug} href={"/" + related.slug}>{related.label}</a>; })}</nav></main>;
}
