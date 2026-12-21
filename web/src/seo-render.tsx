import { renderToStaticMarkup } from "react-dom/server";
import { Helmet, HelmetProvider } from "react-helmet-async";
import LandingPage from "./LandingPage";
import { guides } from "./search-pages";
import GuidePage from "./GuidePage";

export { guides };
export function renderPage(origin: string, guide?: typeof guides[number]) {
  const url = origin + "/" + (guide?.slug ?? "");
  const title = guide ? guide.title + " | StockSpace" : "Inventory Management Software for Small Businesses in India | StockSpace";
  const description = guide?.description ?? "Track stock, manage purchases and create GST invoices with StockSpace for Indian shops and distributors. Start free with 500 active products and 200 invoices a month.";
  const head = renderToStaticMarkup(<HelmetProvider><Helmet>
    <title>{title}</title><meta name="description" content={description}/><link rel="canonical" href={url}/>
    <meta property="og:type" content="website"/><meta property="og:title" content={title}/><meta property="og:description" content={description}/>
    <meta property="og:url" content={url}/><meta property="og:image" content={origin + "/" + (guide?.image || "dashboard-preview.png")}/>
    <meta name="twitter:card" content="summary_large_image"/>
  </Helmet></HelmetProvider>);
  return {head, body: renderToStaticMarkup(guide ? <GuidePage guide={guide}/> : <LandingPage/>)};
}
