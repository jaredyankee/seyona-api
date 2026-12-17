// Seyona.ai — the embed script.
//
// The URL is evergreen on purpose. A client pastes this once and never touches
// it again, so the filename carries no version and never will. When the
// behaviour has to change in a way an existing embed wouldn't expect, the
// switch belongs in the deliver payload — something we control per account and
// can roll forward on our own schedule — not in a filename only the client can
// change. /widget/v1.js is rewritten here and stays working forever.
(() => {
  'use strict';

  // Capture before any async boundary — document.currentScript is only valid during synchronous execution
  const _scriptEl = document.currentScript;

  // Utilities
  const domReady = (fn) => {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', fn, { once: true });
    } else {
      fn();
    }
  };

  const scrapePage = () => {
    // fallback to body if there is no main element
    const root = document.querySelector('main') || document.body;
    const clone = root.cloneNode(true);

    // Remove non-text elements
    clone
      .querySelectorAll(
        'script, style, template, noscript, svg, canvas, iframe, link, meta, head, header, footer, nav, aside, #wpadminbar, #adminmenuwrap, .site-preview-notice'
      )
      .forEach((el) => el.remove());

    clone
      .querySelectorAll('[hidden], [aria-hidden="true"], [style*="display:none"]')
      .forEach((el) => el.remove());

    const text = clone.innerText
      .replace(/\u00a0/g, ' ')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();

    return text;
  };

  const getFontFamily = () => {
    const bodyElement = document.body;
    const computedStyle = window.getComputedStyle(bodyElement);
    const fontFamily = computedStyle.getPropertyValue('font-family');
    return fontFamily;
  };

  /**
   * Reports a bad selector at most once per session per page, because unlike a
   * transient render error this condition repeats on every view. Without the
   * cap a single misconfigured site would be the only thing in the error log.
   *
   * Never throws: sessionStorage is unavailable in some privacy modes, and a
   * failure to remember is not a reason to skip the report.
   */
  const reportSelectorOnce = function (selector, err) {
    try {
      var key = 'seyona.selector.' + location.pathname + '|' + selector;
      if (sessionStorage.getItem(key)) return;
      sessionStorage.setItem(key, '1');
    } catch (storageErr) {
      // Fall through and report — at worst this repeats.
      void storageErr;
    }
    report('selector', err);
  };

  /**
   * Where the widget goes. The customer supplies a selector by hand in the
   * dashboard, so all three ways that can go wrong end at the same place:
   *
   *  - not supplied         → footer, as the field's own hint promises
   *  - supplied, no match   → footer (a typo, or the element was renamed)
   *  - supplied, malformed  → footer (querySelector throws SyntaxError on
   *                           invalid syntax, which would otherwise take the
   *                           whole mount down)
   *
   * The last two are reported. A selector that has quietly stopped matching is
   * invisible from the customer's side and from ours, and it is the difference
   * between the content appearing where they asked and appearing at the very
   * bottom of the page.
   */
  const resolveHostTarget = (selector) => {
    var trimmed = typeof selector === 'string' ? selector.trim() : '';

    if (trimmed) {
      try {
        var match = document.querySelector(trimmed);
        if (match) return match;
        reportSelectorOnce(
          trimmed,
          new Error('Selector "' + trimmed + '" matched nothing — falling back to footer')
        );
      } catch (err) {
        reportSelectorOnce(trimmed, err);
      }
    }

    return document.querySelector('footer');
  };

  const ensureWidgetHost = (selector) => {
    let section = document.getElementById('seyona-widget');

    if (!section) {
      section = document.createElement('section');
      section.id = 'seyona-widget';
      section.className = 'seyona-widget-section';
      // Zero out inherited margins/padding from client site CSS (e.g. section { margin: 2rem 0 })
      section.style.margin = '0';
      section.style.padding = '0';

      const target = resolveHostTarget(selector);

      if (target && target.parentNode) {
        target.parentNode.insertBefore(section, target);
      } else {
        // No footer either. End of the body is the last resort, not a choice.
        document.body.appendChild(section);
      }
    }

    return section;
  };

  const ensureShadow = (host) =>
    host.shadowRoot || host.attachShadow({ mode: 'open' });

  // preserveExisting: if true and the tag already has content, skip the update
  const upsertMeta = ({ name, property, content, aria, preserveExisting = false }) => {
    if (!content) return;

    const selector = name
      ? `meta[name="${name}"]`
      : `meta[property="${property}"]`;

    let el = document.querySelector(selector);

    if (el) {
      if (preserveExisting && el.getAttribute('content')?.trim()) return;
    } else {
      el = document.createElement('meta');
      if (name) el.setAttribute('name', name);
      if (property) el.setAttribute('property', property);
      if (aria) el.setAttribute('aria-label', aria);
      document.head.appendChild(el);
    }

    // core meta attribute
    el.setAttribute('content', content);
  };

  const addSchema = (schema) => {
    const script = document.createElement('script');
    script.setAttribute('type', 'application/ld+json');
    script.setAttribute('data-seyona', '');
    script.textContent = JSON.stringify(schema, null, 2);
    document.head.appendChild(script);
  };

  // Remove all DOM nodes injected by the widget so a fresh init can start clean
  const teardown = () => {
    const host = document.getElementById('seyona-widget');
    if (host) host.remove();

    const schema = document.querySelector('script[type="application/ld+json"][data-seyona]');
    if (schema) schema.remove();

    // Meta tags we created carry aria-label="seyona-*"
    document.querySelectorAll('meta[aria-label^="seyona-"]').forEach((el) => el.remove());
  };

  let baseShadowCSS = `
:host {
  all: initial; /* strong isolation for inherited styles */
  contain: content; /* paint/layout containment hint */
  font-family: <inject-font-family>;
  color: inherit; /* don't override the client's text color */
  display: block;
  width: 100%;
}

*, *::before, *::after {
  box-sizing: border-box;
}

/* Renders visible immediately — no scroll-triggered reveal.
   There was a float-in here: opacity 0 + translateY(32px), released by an
   IntersectionObserver adding .is-visible. It looked good and it cost more
   than it was worth. Googlebot screenshots the page without scrolling and
   with a 0.72s transition still running, so Search Console's URL Inspection
   preview showed the "Powered By" watermark — a sibling of this wrapper, so
   never gated by the animation — above an empty space where the FAQ was.
   The content was always in the rendered DOM and always indexed; only the
   preview image was blank. But agencies live in Search Console, and a
   customer whose screenshot appears to show nothing does not read on to the
   HTML tab. Visible-on-arrival is worth more than the animation. */
.seyona-wrapper {
  display: grid;
  max-width: 72em;
  margin: 0 auto;
  padding-top: 40px;
  gap: 12px;
  position: relative; /* .seyona-controller is absolutely positioned against this */
}

/* Overlays the slider so arrows can be vertically centered */
.seyona-controller {
  position: absolute;
  inset: 0;
  pointer-events: none;
  z-index: 2;
}

/* slick.css isn't loaded in the shadow DOM — replicate the essential arrow styles */
.slick-prev,
.slick-next {
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
  pointer-events: auto;
  cursor: pointer;
  width: 36px;
  height: 36px;
  padding: 0;
  font-size: 0;
  line-height: 0;
  color: transparent;
  background: rgba(255, 255, 255, 0.92);
  border: 1px solid rgba(0, 0, 0, 0.1);
  border-radius: 50%;
  outline: none;
  display: flex;
  align-items: center;
  justify-content: center;
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.1);
  transition: background 0.2s, box-shadow 0.2s;
}

.slick-prev:hover,
.slick-next:hover {
  background: rgba(255, 255, 255, 1);
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.15);
}

.slick-prev { left: 8px; }
.slick-next { right: 8px; }

.slick-prev.slick-arrow::before,
.slick-next.slick-arrow::before {
  content: '';
  display: block;
  width: 9px;
  height: 9px;
  border-right: 2px solid rgba(0, 0, 0, 0.6);
  border-top: 2px solid rgba(0, 0, 0, 0.6);
}

.slick-prev.slick-arrow::before {
  transform: rotate(225deg) translateX(1px);
}

.slick-next.slick-arrow::before {
  transform: rotate(45deg) translateX(1px);
}

/* Fallback scroll container; Slick overrides display once initialized */
.seyona-slider {
  display: flex;
  gap: 16px;
  overflow-x: auto;
  padding: 8px 16px;
  scroll-snap-type: x mandatory;
  -webkit-overflow-scrolling: touch;
  min-width: 0;
}

/* When Slick is active, restore arrow clearance */
.seyona-slider.slick-initialized {
  padding-inline: 52px;
}

.slider-card {
  background: transparent;
  border: 1px solid rgba(0, 0, 0, 0.09);
  border-radius: 14px;
  padding: 1.75rem;
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-height: 140px;
  box-shadow: 0 2px 10px rgba(0, 0, 0, 0.05);
  transition: border-color 0.2s, box-shadow 0.2s;
}

.slider-card:hover {
  border-color: rgba(0, 0, 0, 0.16);
  box-shadow: 0 4px 18px rgba(0, 0, 0, 0.09);
}

/* Fallback sizing — only when Slick hasn't initialized */
.seyona-slider:not(.slick-initialized) .slider-card {
  flex: 0 0 calc(50% - 8px);
  min-width: 280px;
  scroll-snap-align: start;
}

.small-heading {
  margin: 0;
  font-weight: 700;
  font-size: 1.1em;
  line-height: 1.4;
  color: inherit;
}

.seyona-p {
  margin: 0;
  font-size: 15px;
  line-height: 1.7;
  color: inherit;
  opacity: 0.65;
}

/* Minimal slick structure resets inside shadow (so we don't need global slick.css) */
.slick-slider {
  position: relative;
  display: block;
}

.slick-list {
  overflow: hidden;
  margin: 0;
}

.slick-track {
  position: relative;
  display: flex;
  align-items: stretch;
}

.slick-slide {
  height: auto;
  padding: 0 12px;
  outline: none;
}

.slick-slide > div {
  height: 100%;
}

.slick-slide > .slider-card,
.slick-slide div .slider-card {
  height: 100%;
}

.watermark-container {
  display: flex;
  justify-content: flex-end;
  max-width: 72em;
  margin: 1em auto 1em;
}

.watermark-binder {
  display: inline-flex;
  flex-direction: row;
  align-items: center;
  gap: 6px;
  background: rgba(255, 255, 255, 0.92);
  border: 1px solid rgba(0, 0, 0, 0.08);
  border-radius: 100px;
  padding: 5px 10px 5px 8px;
  cursor: pointer;
  text-decoration: none;
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.08);
  transition: opacity 0.2s;
}

.watermark-binder:hover {
  opacity: 0.7;
}

.watermark-icon {
  height: 18px;
  width: auto;
}

.watermark-label {
  color: #555;
  font-size: 11px;
  font-weight: 500;
  text-decoration: none;
  letter-spacing: 0.01em;
}

@media (max-width: 812px) {
  .seyona-slider .slider-card {
    max-height: 20em;
  }

  /* On mobile, drop arrows below the slider */
  .seyona-controller {
    top: 100%;
    bottom: auto;
    height: 48px;
    inset-inline: 0;
    display: flex;
    align-items: center;
    justify-content: flex-start;
    gap: 1em;
    padding: 0 8px;
  }

  .seyona-controller .slick-prev,
  .seyona-controller .slick-next {
    position: static;
    transform: none;
  }
}

/* ── Accordion FAQ ───────────────────────────────────────── */
.accordion-section-heading {
  font-size: 20px;
  font-weight: 700;
  line-height: 1.3;
  margin: 0;
  padding: 0 8px;
  color: inherit;
}

.accordion-faq {
  max-width: 72em;
  margin: 0 auto;
  padding-inline: 8px;
}

.accordion-item {
  border-bottom: 1px solid rgba(128, 128, 128, 0.2);
}

.accordion-item:first-child {
  border-top: 1px solid rgba(128, 128, 128, 0.2);
}

.accordion-item--hidden {
  display: none;
}

.accordion-trigger {
  width: 100%;
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 14px 16px 14px 20px;
  background: transparent;
  border: none;
  cursor: pointer;
  text-align: left;
  gap: 16px;
  color: inherit;
  font-family: inherit;
  transition: background 0.15s;
}

.accordion-trigger:hover {
  background: rgba(128, 128, 128, 0.06);
}

.accordion-trigger-text {
  flex: 1;
  font-size: 16px;
  font-weight: 700;
  line-height: 1.4;
  transition: opacity 0.15s;
}

.accordion-trigger:hover .accordion-trigger-text {
  opacity: 0.75;
}

.accordion-chevron {
  flex-shrink: 0;
  width: 20px;
  height: 20px;
  color: inherit;
  opacity: 0.4;
  transition: transform 0.3s cubic-bezier(0.4, 0, 0.2, 1),
              opacity 0.3s;
}

.accordion-trigger[aria-expanded="true"] .accordion-chevron {
  transform: rotate(180deg);
  opacity: 0.85;
}

.accordion-panel {
  display: grid;
  grid-template-rows: 0fr;
  transition: grid-template-rows 0.28s cubic-bezier(0.4, 0, 0.2, 1);
}

.accordion-panel.open {
  grid-template-rows: 1fr;
}

.accordion-panel-inner {
  overflow: hidden;
}

.accordion-body {
  padding: 4px 52px 24px 20px;
}

.accordion-show-more {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  padding: 13px 20px;
  margin-top: 8px;
  background: transparent;
  border: 1px solid rgba(128, 128, 128, 0.2);
  border-radius: 8px;
  cursor: pointer;
  font-size: 14px;
  font-family: inherit;
  color: inherit;
  opacity: 0.65;
  transition: opacity 0.2s, background 0.2s;
}

.accordion-show-more:hover {
  opacity: 1;
  background: rgba(128, 128, 128, 0.06);
}
`;

  // Module-level state
  const DELIVER_ENDPOINT = 'https://app.seyona.ai/.netlify/functions/deliver';

  let _userId = '';
  let _lastPath = location.pathname + location.search;
  let _navTimer = null;

  // Now that the filename is evergreen, this is the only version signal we
  // get. It rides along on error reports, so bump it when the rendered output
  // or the deliver contract changes — that is what tells you whether a report
  // came from before or after a given ship.
  // Bumped when rendered behaviour changes, so an error report says which side
  // of a ship it came from. Not a filename — the URL is evergreen and there is
  // no v2.js (see CLAUDE.md). v1.1: removed the scroll-triggered reveal.
  // v1.2: a missing or null schema no longer aborts the render.
  const WIDGET_VERSION = 'v1.4';

  /**
   * Reports an error the widget swallowed, so an outage on a customer's site is
   * visible to us rather than only to them.
   *
   * Goes to deliver, the one endpoint this file talks to, on an optional
   * seyona_error key. deliver answers 204 and returns before any database work,
   * so a report never counts as a page view or triggers analysis.
   *
   * The widget's contract is that it fails invisibly on someone else's page.
   * That has to hold for the reporter too: this never throws, never blocks, and
   * never retries.
   */
  const report = function (stage, err) {
    try {
      const body = JSON.stringify({
        url: location.href,
        userId: _userId,
        seyona_error: {
          page_url: location.href,
          stage: stage,
          message: String((err && err.message) || err || '').slice(0, 1024),
          stack: String((err && err.stack) || '').slice(0, 8192),
          widget_version: WIDGET_VERSION,
        },
      });

      if (navigator.sendBeacon) {
        // text/plain, not application/json, and deliberately so: a beacon
        // cannot perform a CORS preflight, and application/json is not a
        // simple content type, so it would be blocked cross-origin. deliver
        // parses the raw body regardless of what this claims to be.
        navigator.sendBeacon(
          DELIVER_ENDPOINT,
          new Blob([body], { type: 'text/plain;charset=UTF-8' })
        );
        return;
      }

      // keepalive so a report still goes out if the page is navigating away.
      fetch(DELIVER_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
        body: body,
        keepalive: true,
      }).catch(function () {});
    } catch (reportErr) {
      // Reporting must never become the thing that breaks the host page.
      console.warn('[Seyona] could not report error', reportErr);
    }
  };

  /**
   * The page's own HTTP status, where the browser will say.
   *
   * This script sits in the site template, so it runs on the 404 page too. The
   * document's status code is not otherwise reachable from JavaScript, and
   * without it every dead URL a visitor or crawler touches looks exactly like a
   * real page to the server.
   *
   * Not supported everywhere — it returns undefined rather than a number in
   * browsers that do not implement it, which is why the server treats it as one
   * signal among two rather than the answer. Never throws: this runs before the
   * first request and must not be able to stop the widget loading.
   */
  const getResponseStatus = () => {
    try {
      return performance.getEntriesByType('navigation')?.[0]?.responseStatus;
    } catch {
      return undefined;
    }
  };

  /**
   * The page's robots directives, if it states any.
   *
   * Read here rather than server-side because scrapePage strips <head> before
   * sending anything, so the server never sees this. A page marked noindex is
   * one the customer has said must not appear in search results, which makes
   * generating search content for it pointless — and most 404 templates set it.
   */
  const getRobots = () => {
    try {
      return document.querySelector('meta[name="robots"]')?.getAttribute('content') ?? undefined;
    } catch {
      return undefined;
    }
  };

  const initWidget = async () => {
    console.log('SEYONA.AI');

    const requestUrl = DELIVER_ENDPOINT;

    let url = window.location.href;
    // strip query params
    if (url.includes('?')) url = url.split('?')[0];

    let data;
    // status and robots ride along on the first request so the server can
    // refuse a dead page before it records anything about it. Both are optional
    // keys — an older embed sends neither and behaves exactly as it did.
    const requestBody = {
      url,
      userId: _userId,
      status: getResponseStatus(),
      robots: getRobots(),
      widget_version: WIDGET_VERSION,
    };
    const requestData = {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(requestBody),
    };

    try {
      const response = await fetch(requestUrl, requestData);
      if (!response.ok)
        throw new Error(`HTTP ${response.status} - contact info@seyona.ai for assistance`);
      else if (response.status == 204)
        return;

      data = await response.json();
    } catch (err) {
      console.log('[Seyona] fetch failed...', err);
      report('deliver-fetch', err);
      return;
    };
    if (data?.message === 'pending') {
      const content = scrapePage();
      requestData.body = JSON.stringify({ ...requestBody, content });
      try {
        const response = await fetch(requestUrl, requestData);
        if (!response.ok)
          throw new Error(`HTTP ${response.status} - contact info@seyona.ai for assistance`);
        data = await response.json();
      } catch (err) {
        console.error('[Seyona] fetch failed..', err);
        report('deliver-content-fetch', err);
        return;
      }
    }

    /*
     * Nothing to render — stop before mounting anything.
     *
     * This used to be a list of message strings, and the list was wrong.
     * `data === 'awaiting approval'` could never match: deliver sends
     * `{message: 'awaiting approval'}`, so `data` is an object, while
     * 'Page not active' happens to be sent as a bare JSON string and did match.
     * A page waiting for approval therefore fell straight through to the mount
     * below with no terms — and the mount does not no-op on empty. It creates
     * the host, wipes the shadow root and appends the wrapper plus the
     * watermark, which is a sibling of that wrapper. The customer got an empty
     * box with "Powered By" on it, on their live site, for the entire window
     * before they approved the content. require_approval defaults to true, so
     * that was every new page on every real account.
     *
     * Checking for content rather than for a message is what stops the same
     * bug returning. deliver answers 200 with no content in several states —
     * awaiting approval, awaiting webpage data, plan out of date, skipped, page
     * not active — and each one is a chance to forget a string. There is
     * exactly one condition worth testing: buildDeliveryPayload sets
     * webpage.seo_data, and it is only ever called on a branch that already
     * established seo_data is there. So its presence means content, its absence
     * means none, whatever the message says.
     *
     * Nothing is lost by returning here. The meta upserts below already no-op
     * on an empty description, and schema is null.
     */
    if (!data?.webpage?.seo_data) {
      return;
    }
    // Schema is optional and its absence is not a reason to abandon the render.
    //
    // This used to be `if ("schema" in data) { … } else { return; }`, which made
    // the entire widget — meta tags, mount, FAQ — contingent on one key being
    // present. deliver's STALE branch built a payload without it, so a stale
    // page returned its content and displayed none of it. A page whose terms
    // are all schema-ineligible hit the same wall from the other direction.
    //
    // deliver now always sends the key, null included, so cached copies of the
    // old build recover too. This guard is the half that stays correct if a
    // future payload drops it again.
    if (data?.schema) {
      try {
        addSchema(data.schema);
      } catch (err) {
        console.error("Error while adding schema..", err);
        report('schema', err);
      }
    }
    // Meta Tags — preserveExisting: true so we never overwrite what the page already has
    try {
      const desc = data?.webpage?.seo_data?.meta_desc || '';
      const tags = Array.isArray(data?.webpage?.seo_data?.meta_tags)
        ? data.webpage?.seo_data?.meta_tags
        : [];
      const keywords = tags.join(', ');

      upsertMeta({
        name: 'description',
        content: desc,
        aria: 'seyona-description',
        preserveExisting: true,
      });
      upsertMeta({
        name: 'keywords',
        content: keywords,
        aria: 'seyona-keywords',
      });

      // Use property= for Open Graph; name= for twitter
      upsertMeta({
        property: 'og:description',
        content: desc,
        aria: 'seyona-description',
        preserveExisting: true,
      });
      upsertMeta({
        name: 'twitter:description',
        content: desc,
        aria: 'seyona-description',
        preserveExisting: true,
      });
    } catch (err) {
      console.warn('[Seyona] Error updating meta...', err);
      report('meta', err);
    }

    // Mount page content in shadow root
    const host = ensureWidgetHost(data?.webpage?.selector);
    const shadow = ensureShadow(host);

    while (shadow.firstChild) shadow.removeChild(shadow.firstChild);

    const remove_watermark = data?.plan?.remove_watermark;

    const wrapper = document.createElement('div');
    wrapper.className = 'seyona-wrapper';

    // If slider is requested but Slick isn't available, fall back to accordion
    const slickAvailable = !!(window.jQuery?.fn?.slick);
    const renderStyle = (data?.webpage?.render_style || 'slider') === 'slider' && !slickAvailable
      ? 'accordion'
      : (data?.webpage?.render_style || 'slider');

    const terms = Array.isArray(data?.webpage?.seo_data?.terms)
      ? data.webpage.seo_data.terms
      : [];

    let controller, container;
     // @todo investigate silent crash related to accordion
    if (renderStyle === 'accordion') {


      const accordionEl = document.createElement('div');
      accordionEl.className = 'accordion-faq';

      const INITIAL_VISIBLE = 5;

      terms.forEach((term, i) => {
        const item = document.createElement('div');
        item.className = i >= INITIAL_VISIBLE
          ? 'accordion-item accordion-item--hidden'
          : 'accordion-item';

        const trigger = document.createElement('button');
        trigger.type = 'button';
        trigger.className = 'accordion-trigger';
        trigger.setAttribute('aria-expanded', 'false');

        const triggerText = document.createElement('span');
        triggerText.className = 'accordion-trigger-text';
        triggerText.textContent = term?.q ?? '';

        const icon = document.createElement('span');
        icon.className = 'accordion-chevron';
        icon.setAttribute('aria-hidden', 'true');
        icon.innerHTML = '<svg viewBox="0 0 20 20" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M5 7.5L10 12.5L15 7.5" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"/></svg>';

        trigger.append(triggerText, icon);

        const panel = document.createElement('div');
        panel.className = 'accordion-panel';

        const panelInner = document.createElement('div');
        panelInner.className = 'accordion-panel-inner';

        const body = document.createElement('div');
        body.className = 'accordion-body';

        const p = document.createElement('p');
        p.className = 'seyona-p';
        p.textContent = term?.a ?? '';
        body.append(p);
        panelInner.append(body);
        panel.append(panelInner);

        trigger.addEventListener('click', () => {
          const isOpen = trigger.getAttribute('aria-expanded') === 'true';
          accordionEl.querySelectorAll('.accordion-trigger[aria-expanded="true"]').forEach(t => {
            if (t !== trigger) {
              t.setAttribute('aria-expanded', 'false');
              t.nextElementSibling.classList.remove('open');
            }
          });
          trigger.setAttribute('aria-expanded', String(!isOpen));
          panel.classList.toggle('open', !isOpen);
        });

        item.append(trigger, panel);
        accordionEl.append(item);
      });

      // Progressive disclosure: show first 5, reveal rest on demand
      if (terms.length > INITIAL_VISIBLE) {
        const remaining = terms.length - INITIAL_VISIBLE;
        const showMoreBtn = document.createElement('button');
        showMoreBtn.type = 'button';
        showMoreBtn.className = 'accordion-show-more';
        showMoreBtn.textContent = `Show ${remaining} more question${remaining !== 1 ? 's' : ''}`;
        showMoreBtn.addEventListener('click', () => {
          accordionEl.querySelectorAll('.accordion-item--hidden').forEach(el => {
            el.classList.remove('accordion-item--hidden');
          });
          showMoreBtn.remove();
        });
        accordionEl.append(showMoreBtn);
      }

      wrapper.append(accordionEl);
    } else {
      controller = document.createElement('div');
      controller.className = 'seyona-controller';

      container = document.createElement('div');
      container.className = 'seyona-slider';

      terms.forEach((term) => {
        const card = document.createElement('div');
        card.className = 'slider-card';

        const content = document.createElement('div');
        content.className = 'card-content';

        const h = document.createElement('h4');
        h.className = 'small-heading';
        h.textContent = term?.q ?? '';

        const p = document.createElement('p');
        p.className = 'seyona-p';
        p.textContent = term?.a ?? '';

        content.append(h, p);
        card.append(content);
        container.append(card);
      });

      wrapper.append(controller, container);
    }

    let watermarkContainer = null;

    if (!remove_watermark) {
      watermarkContainer = document.createElement('div');
      watermarkContainer.className = 'watermark-container';

      const watermarkBinder = document.createElement('a');
      watermarkBinder.className = 'watermark-binder';
      watermarkBinder.href = `https://seyona.ai?origin=${window.location.href}`;
      watermarkBinder.target = '_blank';

      const watermarkLabel = document.createElement('span');
      watermarkLabel.className = 'watermark-label';
      watermarkLabel.textContent = 'Powered By';

      const watermark = document.createElement('img');
      watermark.src =
        'https://app.seyona.ai/images/seyona-icon.png';
      watermark.className = 'watermark-icon';

      watermarkBinder.append(watermarkLabel, watermark);
      watermarkContainer.append(watermarkBinder);
    }

    // Style application
    const styleBase = document.createElement('style');
    // @todo getFontFamily should be fallback if style not selected
    const fontFamily = getFontFamily();
    styleBase.textContent = baseShadowCSS.replace(
      '<inject-font-family>',
      fontFamily
    );

    const styleDynamic = document.createElement('style');
    // Server-compiled stylesheet for the customer's selected style, scoped to
    // this shadow root. Empty when they haven't configured one.
    styleDynamic.textContent = data?.styles?.css ?? '';

    if (watermarkContainer) {
      shadow.append(styleBase, styleDynamic, wrapper, watermarkContainer);
    } else {
      shadow.append(styleBase, styleDynamic, wrapper);
    }

    if (renderStyle !== 'accordion') {
      const $ = window.jQuery;
      const $slider = $(container);
      const $ctrl = $(controller);

      $slider.slick({
        mobileFirst: true,
        slidesToShow: 1,
        slidesToScroll: 1,
        infinite: true,
        centerMode: false,
        variableWidth: false,
        arrows: true,
        appendArrows: $ctrl,
        prevArrow:
          '<button type="button" class="slick-prev slick-arrow" aria-label="Previous"></button>',
        nextArrow:
          '<button type="button" class="slick-next slick-arrow" aria-label="Next"></button>',
        responsive: [
          {
            breakpoint: 768,
            settings: {
              slidesToShow: 2,
            },
          },
        ],
      });
    }
  };

  // SPA navigation: React Router (and most SPA frameworks) call history.pushState /
  // history.replaceState instead of triggering a full page load. We patch both methods
  // and also listen for popstate (browser back/forward) so the widget tears down and
  // re-initialises whenever the visible page changes.
  const onNavigation = () => {
    clearTimeout(_navTimer);
    _navTimer = setTimeout(() => {
      const currentPath = location.pathname + location.search;
      if (currentPath === _lastPath) return;
      _lastPath = currentPath;

      teardown();

      // Give the SPA framework time to finish rendering before we fetch + scrape
      setTimeout(initWidget, 300);
    }, 50);
  };

  ['pushState', 'replaceState'].forEach((method) => {
    const original = history[method];
    history[method] = function (...args) {
      original.apply(this, args);
      onNavigation();
    };
  });

  window.addEventListener('popstate', onNavigation);

  domReady(() => {
    _userId = _scriptEl?.getAttribute('data-id') || '';

    if (!_userId) {
      const scriptTag = document.querySelector('[data-origin="seyona"]');
      if (scriptTag) {
        _userId = scriptTag.getAttribute('data-id') || '';
      }
    }

    // initWidget is async and everything past the handled sections above —
    // the whole mount and render path — had no error handling at all, so a
    // failure there became an unhandled rejection that surfaced nowhere.
    initWidget().catch(function (err) {
      console.error('[Seyona] init failed', err);
      report('init', err);
    });
  });
})();
