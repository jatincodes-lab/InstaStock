import { readFile, writeFile, mkdir } from "node:fs/promises";
import { createServer } from "vite";

const origin = "https://www.stockspace.in";
const template = await readFile("dist/index.html", "utf8");
const shell = template.replace("<head>", '<head><meta name="robots" content="noindex">');
await writeFile("dist/app.html", shell);
const server = await createServer({
  server: { middlewareMode: true, hmr: false },
  optimizeDeps: { noDiscovery: true, include: [] },
  appType: "custom",
  ssr: { noExternal: ["gsap", "@gsap/react", "react-helmet-async"] }
});
try {
  const { renderPage, guides } = await server.ssrLoadModule("/src/seo-render.tsx");
  const manifest = JSON.parse(await readFile("dist/.vite/manifest.json", "utf8"));
  const css = manifest["src/LandingPage.tsx"]?.css ?? [];
  for (const guide of [undefined, ...guides]) {
    const {head, body} = renderPage(origin, guide);
    if (!head.includes('rel="canonical"') || !body.includes("<h1")) throw new Error("Incomplete public HTML");
    let html = template.replace(/<title>.*?<\/title>/s, "").replace(/<meta name="description"[^>]*>/, "")
      .replace("</head>", () => head + "</head>").replace(/<!-- app-shell -->[\s\S]*?<!-- \/app-shell -->/, () => body);
    if (guide) {
      const breadcrumbs = {
        "@context": "https://schema.org",
        "@type": "BreadcrumbList",
        itemListElement: [
          { "@type": "ListItem", position: 1, name: "StockSpace", item: origin + "/" },
          { "@type": "ListItem", position: 2, name: guide.label, item: origin + "/" + guide.slug },
        ],
      };
      html = html.replace("</head>", () => '<script type="application/ld+json">' + JSON.stringify(breadcrumbs) + '</script></head>');
      html = html.replace(/<script type="module"[^>]*src="[^"]+"[^>]*><\/script>/g, "")
        .replace("</head>", '<script type="module" src="/' + manifest["src/guide-analytics.ts"].file + '"></script><link rel="stylesheet" href="/guide.css"></head>');
    } else {
      const schema = {
        "@context": "https://schema.org",
        "@type": "SoftwareApplication",
        name: "StockSpace",
        url: origin + "/",
        description: "Inventory management and GST invoicing software for small businesses in India.",
        applicationCategory: "BusinessApplication",
        operatingSystem: "Web",
        screenshot: origin + "/dashboard-preview.png",
        publisher: { "@type": "Organization", name: "StockSpace", url: origin + "/", logo: origin + "/favicon-192.png" },
        offers: { "@type": "Offer", name: "Free", price: "0", priceCurrency: "INR", url: origin + "/pricing" },
      };
      html = html.replace("</head>", css.map(path => '<link rel="stylesheet" href="/' + path + '">').join("") + '<script type="application/ld+json">' + JSON.stringify(schema) + '</script></head>');
    }
    const json = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)?.[1];
    if (!json || JSON.parse(json)["@type"] !== (guide ? "BreadcrumbList" : "SoftwareApplication"))
      throw new Error("Missing structured data for " + (guide?.slug ?? "/"));
    const dir = guide ? "dist/" + guide.slug : "dist";
    await mkdir(dir, {recursive:true});
    await writeFile(dir + "/index.html", html);
  }
  const urls = ["/", ...guides.map(g => "/" + g.slug)];
  await writeFile("dist/sitemap.xml", '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' + urls.map(path => "<url><loc>" + origin + path + "</loc></url>").join("") + "</urlset>");
  await writeFile("dist/robots.txt", "User-agent: *\nAllow: /\n\nSitemap: " + origin + "/sitemap.xml\n");
} finally {
  await server.close();
}
