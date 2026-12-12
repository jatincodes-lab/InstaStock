import { guides } from "./search-pages";

export default function GuidePage({guide}: {guide: typeof guides[number]}) {
  return <main className="search-guide"><header><a href="/">StockSpace.</a></header>
    <article><h1>{guide.title}</h1><p>{guide.description}</p>
    {"planLimits" in guide && <table>
      <caption>StockSpace Free plan limits</caption>
      <thead><tr><th scope="col">Plan detail</th><th scope="col">What you get</th></tr></thead>
      <tbody>{guide.planLimits.map(([label, value]) => <tr key={label}><th scope="row">{label}</th><td>{value}</td></tr>)}</tbody>
    </table>}
    {guide.image && <img src={"/" + guide.image} alt={guide.imageAlt} />}
    {guide.sections.map(([heading, body]) => <section key={heading}><h2>{heading}</h2><p>{body}</p></section>)}
    <p><a href="/signup">Start free</a> · <a href="/demo">Explore the demo</a></p>
    </article><nav aria-label="Related guides">{guide.related.map((slug) => { const related = guides.find((item) => item.slug === slug); return related && <a key={related.slug} href={"/" + related.slug}>{related.label}</a>; })}</nav></main>;
}
