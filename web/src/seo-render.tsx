import { renderToStaticMarkup } from "react-dom/server";
import { Helmet, HelmetProvider } from "react-helmet-async";
import LandingPage from "./LandingPage";
import { guides } from "./search-pages";
import GuidePage from "./GuidePage";

export { guides };
export function renderPage(origin: string, guide?: typeof guides[number]) {
  const url = origin + "/" + (guide?.slug ?? "");
  const title = guide ? guide.title + " | StockSpace" : "StockSpace | Inventory software for small businesses";
  const description = guide?.description ?? "Track products, purchases, sales, invoices, and payments with StockSpace inventory software. Start free with 500 active products, 200 invoices a month, and one warehouse.";
  const head = renderToStaticMarkup(<HelmetProvider><Helmet>
    <title>{title}</title><meta name="description" content={description}/><link rel="canonical" href={url}/>
    <meta property="og:type" content="website"/><meta property="og:title" content={title}/><meta property="og:description" content={description}/>
    <meta property="og:url" content={url}/><meta property="og:image" content={origin + "/" + (guide?.image || "dashboard-preview.png")}/>
    <meta name="twitter:card" content="summary_large_image"/>
  </Helmet></HelmetProvider>);
  return {head, body: renderToStaticMarkup(guide ? <GuidePage guide={guide}/> : <LandingPage/>)};
}
