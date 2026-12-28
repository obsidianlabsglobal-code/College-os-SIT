// Rules for the last-seen copies of pages, shared by public/sw.js (importScripts) and tests/offline-copy.test.ts.
// A copy is kept only on this device, only for a signed-in page someone opened, and is wiped at sign-in and sign-out.
(function (scope) {
  var PAGES = "nexus-pages-v1"; // app/experience/offline-copies.tsx deletes this cache by name at sign-in and sign-out
  var MAX_PAGES = 40;
  // Never kept: sign-in and join pages, APIs, the driver app (its own worker), and anything that downloads or exports a file.
  var PRIVATE = /^\/(login|join|consent|api|auth|driver)(\/|$)|\/(export|exports|download|downloads|files)(\/|$)|\.[a-z0-9]+$/i;

  function savablePath(pathname) { return pathname.charAt(0) === "/" && !PRIVATE.test(pathname); }
  function isSignInPath(pathname) { return /^\/login(\/|$)/.test(pathname); }

  // A page can arrive in parts: a frame first ("loading"), then each part in a hidden block with a small script that moves it into
  // its place. A copy has no scripts, so the parts are put in their places here, in the order the page would have done it.
  function putPartsInPlace(html) {
    var calls = [], sheets = "";
    (html.match(/<script\b[^>]*>[\s\S]*?<\/script>/gi) || []).forEach(function (script) {
      script.replace(/\$R([CRS])\("([A-Za-z0-9:_-]+)","([A-Za-z0-9:_-]+)"(?:,(\[[\s\S]*\]))?\)/g, function (_, kind, first, second, styles) {
        calls.push(kind === "S" ? { place: second, part: first } : { place: first, part: second, waits: true });
        if (styles) try { JSON.parse(styles).forEach(function (sheet) { sheets += '<link rel="stylesheet" href="' + String(sheet[0]).replace(/[&"<]/g, function (c) { return "&#" + c.charCodeAt(0) + ";"; }) + '">'; }); } catch { /* the words stay readable without them */ }
      });
    });
    var page = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "");
    calls.forEach(function (call) {
      var start = page.search(new RegExp('<div hidden(?:="")? id="' + call.part + '">')), mark = '<template id="' + call.place + '"></template>';
      if (start < 0 || page.indexOf(mark) < 0) return;
      var inner = page.indexOf(">", start) + 1, end = endOf(page, inner, /<div\b|<\/div>/gi, "</div>");
      if (end < 0) return;
      var part = page.slice(inner, end);
      page = page.slice(0, start) + page.slice(end + 6);
      var place = page.indexOf(mark), after = place + mark.length;
      // What was shown while waiting ends at the mark that closes this place, past the marks of places inside it.
      var until = call.waits ? endOf(page, after, /<!--(?:\$[?!~]?|&|\/\$|\/&)-->/g, "<!--/") : after;
      if (until >= 0) page = page.slice(0, place) + part + page.slice(until);
    });
    return page.replace(/<\/head>/i, function (close) { return sheets + close; });
  }
  /** Where the element or place that is open at `from` ends, or -1. */
  function endOf(page, from, tokens, closing) {
    var depth = 1, found;
    tokens.lastIndex = from;
    while ((found = tokens.exec(page))) {
      depth += found[0].toLowerCase().indexOf(closing) === 0 ? -1 : 1;
      if (!depth) return found.index;
    }
    return -1;
  }

  // A copy keeps the page's text and styles but none of its scripts: it is a read-only snapshot, so nothing in it can run
  // against stale data or send a form. The note says it is a copy and when it was seen.
  function offlineCopy(html, savedAt, locale) {
    var when = new Date(Number(savedAt) || Date.now());
    var time;
    try { time = new Intl.DateTimeFormat(locale || undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }).format(when); }
    catch { time = when.toISOString(); }
    var note = '<div class="nexus-offline-note" role="status" style="position:sticky;top:0;z-index:100;padding:12px 16px;' +
      'background:var(--slab,#101828);color:var(--slab-text,#fff);font:600 15px/22px system-ui,sans-serif;text-align:center">' +
      "You're offline — showing what you saw at " + time.replace(/[<&]/g, "") + ".</div>";
    var guard = "<script>document.addEventListener('submit',function(e){e.preventDefault();var n=document.querySelector('.nexus-offline-note');" +
      "if(n){n.setAttribute('role','alert');n.textContent=\"You're offline. Nothing was sent. Try again when you're connected.\";}},true);</script>";
    var body = putPartsInPlace(String(html))
      .replace(/<link\b[^>]*(\bas=["']?script\b|\brel=["']?modulepreload\b)[^>]*>/gi, "");
    var withNote = body.replace(/<body\b[^>]*>/i, function (open) { return open + note; });
    if (withNote === body) withNote = note + body;
    return withNote.replace(/<\/body>/i, guard + "</body>") + (/<\/body>/i.test(withNote) ? "" : guard);
  }

  scope.nexusOffline = { PAGES: PAGES, MAX_PAGES: MAX_PAGES, PRIVATE: PRIVATE, savablePath: savablePath, isSignInPath: isSignInPath, offlineCopy: offlineCopy };
})(self);
