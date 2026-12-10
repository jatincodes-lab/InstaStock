# Stockroom search publishing workflow

1. Maintain public copy in `web/src/search-pages.ts`. Check limits, availability and prices against the product before publishing. Use permissioned screenshots and genuine customer evidence.
2. Run `npm run build --prefix web`. The build renders the homepage and guides, generates metadata, and writes the sitemap and crawler policy. Check the built HTML for the heading, description and canonical link before pushing.
3. After deployment, open the public URLs directly and inspect page source. Check that the sitemap returns XML, missing URLs return HTTP 404, and login and demo responses carry a noindex directive. Use the production hostname for canonicals.
4. Verify the production property in Google Search Console and Bing Webmaster Tools using the owner's account. Submit `https://instastock.vercel.app/sitemap.xml` to both and use URL Inspection on the homepage and one guide. If an ownership verification token is required, use the exact value supplied by the console.
5. Each month, compare non-brand impressions and clicks by page and query in Search Console, referrals in Vercel Analytics, and citations in Bing Webmaster Tools where available. Record a baseline before judging growth. Review the free-plan and pricing pages whenever entitlements change.
