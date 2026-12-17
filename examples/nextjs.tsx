/**
 * Seyona server-side FAQ delivery — Next.js (App Router).
 *
 * Call this from a server component or page loader and render the result
 * inline. The same function works in any server-rendered React setup,
 * including Shopify Hydrogen, which runs a real server.
 *
 * Three things here are not optional, and each exists so that a problem on our
 * side stays a problem on our side:
 *
 *   - An AbortController timeout. Your page must never wait on us.
 *   - Fail open. Any error returns '' and the page renders without the section.
 *   - Cache. `next.revalidate` handles it here; anywhere else, cache for an
 *     hour or a day. Refresh cadence is weekly at its fastest, so caching
 *     costs nothing in freshness.
 */

const SEYONA_TIMEOUT_MS = 3000;
const SEYONA_REVALIDATE_SECONDS = 3600;

export async function fetchSeyonaFaq(accountId: string, pageUrl: string): Promise<string> {
  if (!accountId || !pageUrl) return '';

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), SEYONA_TIMEOUT_MS);

  try {
    const url =
      `https://app.seyona.ai/v1/sites/${encodeURIComponent(accountId)}` +
      `/faq-html?url=${encodeURIComponent(pageUrl)}`;

    const response = await fetch(url, {
      signal: controller.signal,
      next: { revalidate: SEYONA_REVALIDATE_SECONDS },
    });

    if (!response.ok) return '';

    // An empty body is a valid answer meaning "no FAQ on this page".
    return await response.text();
  } catch {
    // Timeout, network failure, anything. The page renders without the section.
    return '';
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * dangerouslySetInnerHTML is correct here and is the only way to render
 * returned markup. The content is escaped before it leaves Seyona — which is
 * exactly why it must be rendered as received, with nothing concatenated onto
 * it first.
 */
export default async function Page({ params }: { params: { slug: string } }) {
  const faqHtml = await fetchSeyonaFaq(
    process.env.SEYONA_ACCOUNT_ID!,
    `https://example.com/${params.slug}`,
  );

  return (
    <main>
      {/* page content */}
      {faqHtml && <div dangerouslySetInnerHTML={{ __html: faqHtml }} />}
    </main>
  );
}
