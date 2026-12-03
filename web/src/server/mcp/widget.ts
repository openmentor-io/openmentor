/**
 * The MCP Apps view (ui:// resource) that renders mentor cards inside Claude
 * and ChatGPT. One self-contained HTML document: the host serves it from a
 * sandboxed origin with a CSP built from the resource's `_meta.ui.csp`, so
 * nothing here may load from the site — photos come from the CDN origin the
 * resource declares, and every link leaves through the host (`ui/open-link`).
 *
 * The bridge is the MCP Apps postMessage protocol (JSON-RPC 2.0 to
 * window.parent, spec 2026-01-26) written out by hand rather than shipping the
 * 540 KB `@modelcontextprotocol/ext-apps` bundle inline. `window.openai` is a
 * fallback for ChatGPT builds that predate MCP Apps.
 *
 * Data is mentor-written text: it is only ever assigned with textContent,
 * never innerHTML.
 */

import { MENTOR_INITIALS_HEX } from '@/lib/mentor-pastel'

export const WIDGET_URI = 'ui://openmentor/mentor-cards-v1.html'
export const MCP_APP_MIME_TYPE = 'text/html;profile=mcp-app'

// Mirrors the design-system tokens (tailwind.config.js, globals.css `.button*`):
// the view cannot load the site's stylesheet, so the values are copied here.
// No dark palette: the design system defines none, so cards stay on brand
// surfaces whatever the host's theme.
const STYLE = `
:root{--ink:#161A20;--soft:#5B6270;--mute:#4A5160;--surface:#F7F6F2;--line:#DEDBD1;--navy:#132A52;--mint-ink:#0E7A70;
--radius-card:14px;--radius-btn:14px;--shadow-btn:2px 2px 0 rgb(47 94 255 / 0.4);--shadow-btn-hover:4px 4px 0 rgb(47 94 255 / 0.4);
--font:Inter, system-ui, -apple-system, "Segoe UI", sans-serif;--font-name:"Schibsted Grotesk", Inter, system-ui, sans-serif}
*{box-sizing:border-box}
html,body{margin:0;padding:0;background:transparent;color:var(--ink);font-family:var(--font);font-size:14px;line-height:1.4}
#root{padding:4px 6px 6px 4px}
.empty{color:var(--soft);padding:12px}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:12px}
.card{background:#fff;border:1px solid var(--line);border-radius:var(--radius-card);padding:16px;display:flex;flex-direction:column;gap:10px}
.head{display:flex;gap:12px;align-items:center}
.photo{width:56px;height:56px;border-radius:9999px;object-fit:cover;object-position:center 20%;background:var(--surface);flex:none}
.initials{width:56px;height:56px;border-radius:9999px;color:#fff;display:flex;align-items:center;justify-content:center;font-family:var(--font-name);font-weight:700;font-size:20px;flex:none}
.name{font-family:var(--font-name);font-weight:700;font-size:17px;margin:0}
.job{color:var(--soft);font-size:13px;margin:2px 0 0}
.meta{display:flex;flex-wrap:wrap;gap:6px}
.pill{font-size:12px;padding:3px 9px;border-radius:9999px;background:var(--surface);border:1px solid var(--line);color:var(--ink)}
.price{font-weight:700}
.price-free{color:var(--mint-ink)}.price-fixed{color:var(--navy)}.price-negotiable{color:var(--mute)}
.skills{color:var(--soft);font-size:13px;margin:0;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
.about{white-space:pre-line;font-size:13px;margin:0}
.actions{display:flex;flex-wrap:wrap;gap:10px;margin-top:auto;padding-top:4px}
.button{display:inline-block;cursor:pointer;border:0;background:var(--navy);color:#fff;font-family:var(--font);font-size:14px;font-weight:700;padding:14px 24px;border-radius:var(--radius-btn);box-shadow:var(--shadow-btn);transition:transform 150ms ease-in-out,box-shadow 150ms ease-in-out}
.button:hover{transform:translate(-1px,-1px);box-shadow:var(--shadow-btn-hover)}
.button:active{transform:translate(0,0);box-shadow:var(--shadow-btn)}
.button-secondary{display:inline-block;cursor:pointer;background:#fff;color:var(--navy);font-family:var(--font);font-size:14px;font-weight:700;padding:12.5px 22px;border:1.5px solid rgb(47 94 255 / 0.45);border-radius:var(--radius-btn);transition:background-color 150ms ease-in-out}
.button-secondary:hover{background:rgb(47 94 255 / 0.06)}
.button:focus-visible,.button-secondary:focus-visible{outline:none;box-shadow:0 0 0 3px #fff, 0 0 0 5.5px #2F5EFF}
@media (prefers-reduced-motion: reduce){.button,.button-secondary{transition:none}.button:hover{transform:none}}
`

const SCRIPT = `
(function(){
  var root = document.getElementById('root');
  var nextId = 1, pending = {};
  var SITE = document.documentElement.getAttribute('data-site');
  var INITIALS_HEX = ${JSON.stringify(MENTOR_INITIALS_HEX)};

  function post(msg){ try { window.parent.postMessage(msg, '*'); } catch (e) {} }
  function request(method, params){
    var id = nextId++;
    post({ jsonrpc: '2.0', id: id, method: method, params: params || {} });
    return new Promise(function(resolve){ pending[id] = resolve; setTimeout(function(){ if (pending[id]) { delete pending[id]; resolve(null); } }, 5000); });
  }
  function notify(method, params){ post({ jsonrpc: '2.0', method: method, params: params || {} }); }

  function el(tag, cls, text){ var n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = String(text); return n; }

  function isSiteUrl(url){ return typeof url === 'string' && SITE && url.indexOf(SITE) === 0; }

  function openLink(url){
    if (!isSiteUrl(url)) return;
    request('ui/open-link', { url: url }).then(function(res){
      if (res && !res.isError) return;
      if (window.openai && typeof window.openai.openExternal === 'function') { window.openai.openExternal({ href: url }); return; }
      window.open(url, '_blank', 'noopener');
    });
  }

  // FNV-1a parity, as lib/mentor-pastel.ts mentorInitialsIndex, so a mentor's
  // circle is the same colour here as on the site.
  function initialsFill(key){
    var h = 0x811c9dc5;
    for (var i = 0; i < key.length; i++) { h ^= key.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    return INITIALS_HEX[h % INITIALS_HEX.length];
  }

  function initials(name){
    return String(name || '').split(/\\s+/).filter(Boolean).slice(0, 2).map(function(p){ return p.charAt(0).toUpperCase(); }).join('');
  }

  function priceLabel(price){ return price === 'Free' ? 'Free' : price === 'Negotiable' ? 'Price negotiable' : price + ' / session'; }
  function priceClass(price){ return price === 'Free' ? 'price-free' : price === 'Negotiable' ? 'price-negotiable' : 'price-fixed'; }

  function card(m, detailed){
    var c = el('article', 'card');
    var head = el('div', 'head');
    var fallback = el('div', 'initials', initials(m.name));
    fallback.style.background = initialsFill(String(m.slug || ''));
    if (m.photo_url) {
      var img = el('img', 'photo'); img.alt = ''; img.loading = 'lazy'; img.src = m.photo_url;
      img.onerror = function(){ img.replaceWith(fallback); };
      head.appendChild(img);
    } else { head.appendChild(fallback); }
    var who = el('div');
    who.appendChild(el('p', 'name', m.name));
    who.appendChild(el('p', 'job', [m.job, m.workplace].filter(Boolean).join(' · ')));
    head.appendChild(who);
    c.appendChild(head);

    var meta = el('div', 'meta');
    meta.appendChild(el('span', 'pill price ' + priceClass(m.price), priceLabel(m.price)));
    if (m.experience_years) meta.appendChild(el('span', 'pill', m.experience_years + ' yrs experience'));
    if (m.sessions_count > 0) meta.appendChild(el('span', 'pill', m.sessions_count + (m.sessions_count === 1 ? ' session' : ' sessions')));
    else if (m.is_new) meta.appendChild(el('span', 'pill', 'New mentor'));
    c.appendChild(meta);

    if (m.tags && m.tags.length) {
      var tags = el('div', 'meta');
      m.tags.slice(0, detailed ? 12 : 4).forEach(function(t){ tags.appendChild(el('span', 'pill', t)); });
      c.appendChild(tags);
    }
    if (detailed && m.about) c.appendChild(el('p', 'about', m.about));
    if (m.skills) c.appendChild(el('p', detailed ? 'about' : 'skills', m.skills));

    var actions = el('div', 'actions');
    var req = el('button', 'button', 'Request a session');
    req.onclick = function(){ openLink(m.request_url); };
    var prof = el('button', 'button-secondary', 'View profile');
    prof.onclick = function(){ openLink(m.profile_url); };
    if (!detailed || m.accepting_requests !== false) actions.appendChild(req);
    actions.appendChild(prof);
    c.appendChild(actions);
    return c;
  }

  function render(data){
    if (!data || typeof data !== 'object') return;
    root.textContent = '';
    if (data.mentor) { root.appendChild(card(data.mentor, true)); return; }
    var list = Array.isArray(data.mentors) ? data.mentors : null;
    if (!list) return;
    if (!list.length) { root.appendChild(el('div', 'empty', 'No mentors match these filters.')); return; }
    var grid = el('div', 'grid');
    list.forEach(function(m){ grid.appendChild(card(m, false)); });
    root.appendChild(grid);
    if (data.total > list.length && data.catalog_url) {
      var more = el('div', 'more', 'Showing ' + list.length + ' of ' + data.total + ' matching mentors.');
      root.appendChild(more);
    }
  }

  window.addEventListener('message', function(event){
    if (event.source !== window.parent) return;
    var msg = event.data;
    if (!msg || msg.jsonrpc !== '2.0') return;
    if (msg.id != null && pending[msg.id] && (msg.result !== undefined || msg.error !== undefined)) {
      var resolve = pending[msg.id]; delete pending[msg.id];
      resolve(msg.error ? { isError: true } : msg.result);
      return;
    }
    if (msg.method === 'ui/notifications/tool-result' && msg.params) render(msg.params.structuredContent);
    else if (msg.method === 'ui/resource-teardown' && msg.id != null) post({ jsonrpc: '2.0', id: msg.id, result: {} });
  });

  if (typeof ResizeObserver === 'function') {
    new ResizeObserver(function(){
      notify('ui/notifications/size-changed', { width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight });
    }).observe(document.documentElement);
  }

  request('ui/initialize', {
    appInfo: { name: 'openmentor-mentor-cards', version: '1.0.0' },
    appCapabilities: {},
    protocolVersion: '2026-01-26'
  }).then(function(res){
    if (res) notify('ui/notifications/initialized', {});
  });

  // ChatGPT's own bridge, for hosts that hand the result over as a global.
  function fromOpenAI(){ if (window.openai && window.openai.toolOutput) render(window.openai.toolOutput); }
  fromOpenAI();
  window.addEventListener('openai:set_globals', fromOpenAI);
})();
`

/** `site` is the absolute origin + slash every link must start with. */
export function widgetHtml(site: string): string {
  const safeSite = site.replace(/[^A-Za-z0-9:/._-]/g, '')
  return (
    '<!DOCTYPE html><html lang="en" data-site="' +
    safeSite +
    '"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<title>OpenMentor</title><style>' +
    STYLE +
    '</style></head><body><div id="root"></div><script>' +
    SCRIPT +
    '</script></body></html>'
  )
}
