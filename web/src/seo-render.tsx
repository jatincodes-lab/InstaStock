import { renderToStaticMarkup } from "react-dom/server";
import { Helmet, HelmetProvider } from "react-helmet-async";
import LandingPage from "./LandingPage";
import { guides } from "./search-pages";
import GuidePage from "./GuidePage";

export { guides };
export function renderPage(origin: string, guide?: typeof guides[number]) {
  const url = origin + "/" + (guide?.slug ?? "");
  const title = guide ? guide.title + " | StockSpace" : "Inventory Software for Small Businesses | StockSpace";
  const description = guide?.description ?? "Manage stock, purchases and GST invoices with StockSpace. Free forever includes 500 products, 200 invoices a month, 2 users, 1 branch and warehouse.";
  const head = renderToStaticMarkup(<HelmetProvider><Helmet>
    <title>{title}</title><meta name="description" content={description}/><link rel="canonical" href={url}/>
    <meta property="og:type" content="website"/><meta property="og:title" content={title}/><meta property="og:description" content={description}/>
    <meta property="og:url" content={url}/><meta property="og:image" content={origin + "/" + (guide ? guide.image || "stock-on-hand.webp" : "dashboard-overview.webp")}/>
    <meta name="twitter:card" content="summary_large_image"/><meta name="twitter:title" content={title}/><meta name="twitter:description" content={description}/><meta name="twitter:image" content={origin + "/" + (guide ? guide.image || "stock-on-hand.webp" : "dashboard-overview.webp")}/>
  </Helmet></HelmetProvider>);
  return {head, body: renderToStaticMarkup(guide ? <GuidePage guide={guide}/> : <LandingPage/>)};
}
