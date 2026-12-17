# Seyona API

Public integration surface for [Seyona](https://seyona.ai) — the embeddable
widget, the server-side delivery endpoint, and the documentation for both.

Seyona generates and maintains FAQ content on websites. This repository holds
the parts a customer integrates against. The generation pipeline, dashboard and
billing are not here.

```
openapi.yaml    the delivery endpoint's contract
docs/           integration guide
widget/         the embeddable script, as served
examples/       WordPress and Next.js, runnable
```

---

## The problem this solves

FAQ content has to reach two readers that disagree about what a web page is.

**Google renders JavaScript.** It executes scripts, flattens shadow DOM, and
indexes what it finds. Confirmed with Search Console's Test Live URL; a live
result has carried its description straight from generated FAQ copy.

**Most other crawlers do not.** They read the HTML the server sent and nothing
else. Perplexity was tested against a page running the widget and saw only the
server-rendered copy.

So there are two delivery paths, and a site can run either or both.

---

## Path 1 — the widget

One script tag. It identifies the site from the URL it is running on, fetches
that page's published content, and renders it.

```html
<script src="https://app.seyona.ai/widget/seyona.js" data-id="YOUR_ACCOUNT_ID" defer></script>
```

The source is in [`widget/`](widget/seyona.js), as served. Three constraints
shaped all of it:

**It runs on other people's websites, so it cannot collide with theirs.**
Everything renders inside a shadow root. The host page's CSS cannot reach in and
the widget's cannot leak out, which means no reset, no `!important` arms race,
and no class-name prefix convention to maintain. The cost is that shadow DOM is
invisible to crawlers that don't execute JavaScript — which is the entire reason
path 2 exists.

**It cannot break the page if the API is down.** Every failure path renders
nothing and returns. A customer's page must not wait on us and must not break
because of us. Errors are reported back on an optional key of the same request
the widget already makes, so there is exactly one endpoint it talks to and one
public write surface to reason about.

**It has to be one request.** Identity, content, styling and placement all
resolve from a single response, because every additional round trip is latency
on somebody else's page load.

## Path 2 — server-side delivery

For everything that doesn't run JavaScript. The customer's own server calls an
endpoint at render time and puts the result in the initial HTML response.

```
GET https://app.seyona.ai/v1/sites/{accountId}/faq-html?url={pageUrl}
```

It returns ready-to-render HTML, including FAQPage JSON-LD. Full contract in
[`openapi.yaml`](openapi.yaml); integration guide with working code in
[`docs/`](docs/server-side-faq-integration.md).

### Two decisions worth explaining

**It returns HTML, not JSON.** JSON is the obvious choice and it's the wrong
one. It moves the rendering work to the integrator, and that is precisely where
an integration stalls — a developer who has to write a renderer before seeing
anything on the page often doesn't finish. Markup that drops straight into a
template gets deployed. The markup carries no styling of its own and inherits
the host page's typography.

**Every failure is an empty body with a 200.** Unknown account, a URL matching
no site, an inactive page, a page with nothing published — all identical from
outside. The caller is injecting into a live page at render time, so the correct
behaviour on any problem is to render nothing and move on; returning a 500
just makes them write error handling to arrive at the same place. One branch:
if the body is empty, there's no FAQ here.

The cost of that choice is real and worth naming: a request mangled in transit
looks exactly like a page with no content. That cost is paid server-side, where
every failure is logged with its cause.

### Escaping

Content is model-generated and then human-edited, which makes it untrusted
markup. It is escaped before it leaves the service — and HTML text and JSON-LD
are escaped differently, because inside a `<script>` block the parser is hunting
for `</script`, not entities. HTML-escaping the JSON would corrupt it; leaving
it raw would allow a break-out.

Render the response exactly as received. The guarantee does not survive the
string being concatenated with anything else first.

---

## Platform support

| Platform | Server-side | Notes |
|---|---|---|
| WordPress | Yes | [example](examples/wordpress.php) |
| Next.js / React | Yes | [example](examples/nextjs.tsx) |
| Shopify Hydrogen | Yes | Runs a real server; use the Next.js pattern |
| Any server-rendered site | Yes | One HTTP call in the template |
| Shopify (Liquid) | **No** | Script tag only |
| BigCommerce (Stencil) | **No** | Script tag only |
| Webflow, Squarespace, Wix | **No** | Script tag only |

Liquid and Handlebars cannot make HTTP requests at render time, so an external
endpoint cannot be reached from the theme at all. Getting content into one of
those templates requires an installed platform app writing to the platform's own
database ahead of render. On those platforms the script tag is the answer, and
it covers Google.

---

## Verifying an integration

View source — not the inspector, which shows the rendered DOM and would also
show the widget's output — and search for `seyona-faq-data`.

```bash
curl "https://app.seyona.ai/v1/sites/YOUR_ACCOUNT_ID/faq-html?url=https://example.com/some-page"
```

---

Documentation and examples here are free to use. The widget source is published
so that anyone running it on their site can read exactly what it does.
