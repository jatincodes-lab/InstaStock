import { guides } from "./search-pages";

export default function GuidePage({guide}: {guide: typeof guides[number]}) {
  return <main className="search-guide"><header><a href="/">StockSpace.</a></header>
    <article><h1>{guide.title}</h1><p>{guide.description}</p>
    {guide.sections.map(([heading, body]) => <section key={heading}><h2>{heading}</h2><p>{body}</p></section>)}
    <p><a href="/signup">Start free</a> · <a href="/demo">Explore the demo</a></p>
    {guide.image && <img src={"/" + guide.image} alt={guide.image === "dashboard-preview.png" ? "StockSpace inventory overview" : guide.image === "sales-detail.png" ? "Sales invoice details" : "Stock on hand by product"} />}
    </article><nav aria-label="Related guides">{guides.filter(g => g !== guide).map(g => <a key={g.slug} href={"/" + g.slug}>{g.label}</a>)}</nav></main>;
}
