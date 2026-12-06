/**
 * Email open-tracking images Brief never requests (native-email-rendering D4). An image whose HTML declares 2×2 px or
 * less is blocked by its size; this list catches the trackers that declare no size, such as the Oracle Responsys
 * `/pub/as` pixel in a sample notification email.
 *
 * Source: Brief's own list, compiled 2026-11-01 from the 13-email validation sample of the real profile and the
 * documented open-tracking endpoints of the large email service providers and sales-email trackers. It is matched
 * against host and path only; no list is fetched at run time. A miss is a privacy gap (the sender learns of the open),
 * never a display failure. Refresh: TODOS.md.
 */

interface TrackerPattern {
  /** Matched against the lowercase host. */
  host?: RegExp;
  /** Matched against the path with its query, as written. */
  path?: RegExp;
}

const TRACKERS: readonly TrackerPattern[] = [
  { path: /^\/pub\/as(?:[?/]|$)/ }, // Oracle Responsys open pixel
  { host: /(?:^|\.)sendgrid\.net$/, path: /^\/wf\/open/ },
  { host: /(?:^|\.)list-manage\.com$/, path: /^\/track\/open/ }, // Mailchimp
  { host: /(?:^|\.)mandrillapp\.com$/, path: /^\/track\/open/ },
  { host: /^eotrx\.substackcdn\.com$/, path: /^\/o\// },
  { host: /^email\.mg[\w-]*\.[\w.-]+$/, path: /^\/o\// }, // Mailgun open pixel on a sender's tracking host
  { host: /^sli\./, path: /^\/imp(?:[?/]|$)/ }, // LiveIntent impression and ad images
  { host: /(?:^|\.)exct\.net$/, path: /^\/open\.aspx/ }, // Salesforce Marketing Cloud
  { path: /^\/open\.aspx\?/ },
  { host: /^track\.hubspot\.com$/ },
  { host: /(?:^|\.)hubspotemail\.net$/, path: /^\/e2t\/to\// },
  { host: /(?:^|\.)klaviyomail\.com$/, path: /^\/open\// },
  { host: /(?:^|\.)rs6\.net$/, path: /^\/on\.jsp/ }, // Constant Contact
  { path: /^\/trk\?/ }, // Marketo
  { path: /^\/e\/o\// }, // Customer.io
  { host: /(?:^|\.)mailtrack\.io$/ },
  { host: /(?:^|\.)yesware\.com$/ },
  { host: /^track\.mixmax\.com$/ },
  { host: /(?:^|\.)superhuman\.com$/, path: /^\/[\w-]+\.png/ },
  { host: /(?:^|\.)mailfoogae\.appspot\.com$/ }, // Streak
  { host: /(?:^|\.)emltrk\.com$/ },
  { host: /(?:^|\.)google-analytics\.com$/ },
  { host: /^api\.mixpanel\.com$/, path: /^\/track/ },
];

/** Whether Brief must not request this image URL. An unparsable URL is not a tracker (it is never requested anyway). */
export function isEmailTracker(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  const path = parsed.pathname + parsed.search;
  return TRACKERS.some((t) => (!t.host || t.host.test(host)) && (!t.path || t.path.test(path)));
}
