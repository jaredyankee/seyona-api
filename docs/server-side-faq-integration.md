# Server-Side FAQ Integration

Render your Seyona FAQ content into the initial HTML response, so it appears in
the page source rather than being injected by JavaScript after load.

## Why you might want this

The Seyona script tag renders FAQ content into a shadow root on your page.
Google handles that: it executes JavaScript, flattens shadow DOM into the
rendered page, and indexes the result. We have confirmed this with Search
Console's Test Live URL, and a live result has carried its description straight
from FAQ copy.

Most other crawlers do not execute JavaScript at all. They read the HTML your
server sends and nothing else. We tested Perplexity against a page running the
widget and it saw only the server-rendered copy.

If Google is your traffic, the script tag is enough and this guide is optional.
If you want the content in the page source for everything else, this is how.

**You can run both.** The endpoint returns the same published content the widget
renders, so a page can serve it server-side and keep the script tag for styling
and refresh behaviour — or drop the tag entirely and render only this.

## The endpoint

```
GET https://app.seyona.ai/v1/sites/{accountId}/faq-html?url={pageUrl}
```

| Parameter | In | Description |
|---|---|---|
| `accountId` | path | Your account id — the same value as `data-id` on your script tag |
| `url` | query | The full URL of the page being rendered |

Returns `text/html`. On success:

```html
<div id="seyona-faq-data" class="seyona-faq">
  <div class="seyona-faq__item">
    <h3 class="seyona-faq__question">…</h3>
    <p class="seyona-faq__answer">…</p>
  </div>
  …
  <script type="application/ld+json">{"@context":"https://schema.org","@type":"FAQPage",…}</script>
</div>
```

**It returns an empty body, with status 200, whenever there is nothing to
render** — an unrecognised account, a URL that matches no site on the account, a
page that is inactive, or a page with no published content yet. It does not
return errors for these. Your template should treat an empty response as "no FAQ
on this page" and carry on.

## Prerequisites

- The page exists in your Seyona dashboard and is **active**
- It has **published** content. Content awaiting approval is never served here —
  nothing unapproved reaches a page by any route
- You know your account id (the `data-id` value on your script tag)

## Implementation

**1. Fetch server-side.** Call the endpoint from your page template or
server-rendering layer, with the account id and the URL of the page being
rendered.

**2. Set a short timeout and fail open.** Two or three seconds, and on any
failure render nothing. Your page must never wait on us, and it must never break
because of us. Every example below does this.

**3. Cache the response.** The endpoint sets an hour of cache and refresh
cadence is weekly at its fastest, so hourly or daily on your side costs you
nothing in freshness and saves a request per render.

**4. Render it as raw inline HTML** inside your page body. Wherever an FAQ
section belongs — the markup carries no styling of its own and inherits your
page's typography.

**5. Only render what comes back from this endpoint.** Do not concatenate the
response with anything else before rendering, and do not pass user input through
it. Everything we return is escaped on our side; that guarantee is void if the
string is combined with something else first.

---

## WordPress (PHP)

Add to your theme's `functions.php`, then call `seyona_faq_html()` in the
template where the FAQ should appear.

```php
function seyona_faq_html() {
    $account_id = 'YOUR_ACCOUNT_ID';
    $page_url   = home_url( add_query_arg( array(), $GLOBALS['wp']->request ) );

    $cache_key = 'seyona_faq_' . md5( $page_url );
    $cached    = get_transient( $cache_key );
    if ( false !== $cached ) {
        return $cached;
    }

    $endpoint = sprintf(
        'https://app.seyona.ai/v1/sites/%s/faq-html?url=%s',
        rawurlencode( $account_id ),
        rawurlencode( $page_url )
    );

    $response = wp_remote_get( $endpoint, array( 'timeout' => 3 ) );

    $html = '';
    if ( ! is_wp_error( $response ) && 200 === wp_remote_retrieve_response_code( $response ) ) {
        $html = wp_remote_retrieve_body( $response );
    }

    // Cached even when empty, so a page with no FAQ does not retry every load.
    set_transient( $cache_key, $html, HOUR_IN_SECONDS );
    return $html;
}
```

```php
<?php echo seyona_faq_html(); ?>
```

## Next.js / React (TypeScript)

```ts
const SEYONA_TIMEOUT_MS = 3000;

async function fetchSeyonaFaq(accountId: string, pageUrl: string) {
  if (!accountId || !pageUrl) return '';

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), SEYONA_TIMEOUT_MS);

  try {
    const url =
      `https://app.seyona.ai/v1/sites/${encodeURIComponent(accountId)}` +
      `/faq-html?url=${encodeURIComponent(pageUrl)}`;

    const response = await fetch(url, {
      signal: controller.signal,
      next: { revalidate: 3600 },
    });

    if (!response.ok) return '';
    return await response.text();
  } catch {
    return '';
  } finally {
    clearTimeout(timeout);
  }
}
```

Then in the server component or page loader:

```tsx
export default async function Page({ params }) {
  const faqHtml = await fetchSeyonaFaq(
    process.env.SEYONA_ACCOUNT_ID!,
    `https://example.com/${params.slug}`
  );

  return (
    <main>
      {/* page content */}
      {faqHtml && <div dangerouslySetInnerHTML={{ __html: faqHtml }} />}
    </main>
  );
}
```

`dangerouslySetInnerHTML` is correct here and is the only way to render returned
markup. The content is escaped before it leaves us — see the note in step 5 —
but that is why it must be rendered exactly as received.

## Shopify (Liquid) and BigCommerce (Stencil) — use the script tag

**Server-side delivery is not available on these platforms today, and the
script tag is the right answer there.**

Liquid and Handlebars cannot make HTTP requests. There is no fetch at render
time, so an external endpoint cannot be called from the theme at all. The only
way to get content into one of these templates is for it to already be in the
platform's own database — a Shopify metafield, for example — which requires an
installed app with Admin API write access pushing the content ahead of time.

Seyona does not publish that app. Rather than describe a workaround nobody
would build, here is the plain position:

**On Shopify and BigCommerce storefronts, use the script tag.** Google executes
JavaScript, flattens the shadow root and indexes what it finds — confirmed in
Search Console, with a live result carrying its description from FAQ copy. That
covers the overwhelming majority of search traffic. What you give up is the
crawlers that do not run JavaScript, and there is currently no way around that
on a Liquid or Stencil theme from outside the platform.

### Shopify Hydrogen is different

Hydrogen and other headless Shopify setups run a real server, so they can fetch.
Use the Next.js / React example above — it is a server loader either way.

---

## Verifying it works

1. Load one of your pages in a browser
2. **View source** — not the inspector, which shows the rendered DOM and would
   also show the widget's output
3. Search for `seyona-faq-data`

You should find the wrapper div with your questions and answers inside it, in
the raw HTML.

If it is not there:

- Confirm the page is active in your dashboard and has published content
- Confirm the account id matches the `data-id` on your script tag
- Confirm the `url` you are sending matches the page's real URL, including
  protocol and host — a URL that does not match a website on your account
  returns empty by design
- Call the endpoint directly in a terminal to see what it returns:

```
curl "https://app.seyona.ai/v1/sites/YOUR_ACCOUNT_ID/faq-html?url=https://example.com/some-page"
```
