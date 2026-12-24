'use strict';

// Marks the tab an AI task is controlling: a robot badged onto the favicon + a frame and label inside the page.
// Round robot in AI Hub's blues. Few, large shapes: only about 10px of it is left on a tab.
const BADGE = 'data:image/svg+xml;base64,' + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="96" height="96">'
  + '<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#38bdf8"/><stop offset="1" stop-color="#2563eb"/></linearGradient></defs>'
  + '<circle cx="12" cy="2.6" r="2.2" fill="#22d3ee"/><rect x="1" y="5" width="22" height="18" rx="8.5" fill="url(#g)"/>'
  + '<rect x="4" y="9" width="16" height="10" rx="5" fill="#0b1b3f"/><circle cx="8.7" cy="14" r="2.1" fill="#a5f3fc"/><circle cx="15.3" cy="14" r="2.1" fill="#a5f3fc"/></svg>').toString('base64');

const MARKER_TTL_MS = 120000; // Self-removal if the broker dies or the task goes quiet.
const CAPTURE_TOOLS = new Set(['take_screenshot', 'take_snapshot', 'screencast_start', 'screencast_stop']);

// Runs inside the page. DOM APIs only: innerHTML and <style> fail on Trusted Types / strict CSP sites.
function pageMarker(p) {
  const KEY = '__ai_hub_tab_marker';
  let state = window[KEY];
  if (p.release) {
    if (state && state.owner === p.owner) state.release();
    return;
  }
  if (!document.head || !document.documentElement) return;
  if (!state) {
    const PARKED = 'data-ai-hub-rel';
    const isIcon = el => /(^|\s)icon(\s|$)/i.test(el.getAttribute('rel') || '');
    const link = document.createElement('link');
    link.setAttribute('rel', 'icon');
    link.setAttribute('type', 'image/svg+xml');

    const host = document.createElement('div');
    host.id = KEY;
    host.setAttribute('aria-hidden', 'true');
    host.style.cssText = 'all:initial;position:fixed;inset:0;z-index:2147483646;pointer-events:none;';
    const shadow = host.attachShadow({ mode: 'closed' });
    const frame = document.createElement('div');
    frame.style.cssText = 'position:absolute;inset:0;box-sizing:border-box;border:3px solid #2563eb;box-shadow:inset 0 0 22px rgba(37,99,235,.4);';
    const pill = document.createElement('div');
    pill.style.cssText = 'position:absolute;right:16px;bottom:16px;display:flex;align-items:center;gap:7px;padding:6px 13px 6px 7px;border-radius:18px;background:#0f172a;color:#fff;font:600 13px/18px "Segoe UI",system-ui,sans-serif;box-shadow:0 2px 10px rgba(0,0,0,.25);';
    const img = document.createElement('img');
    img.alt = '';
    img.style.cssText = 'width:20px;height:20px;display:block;';
    img.onerror = () => { img.style.display = 'none'; };
    const text = document.createElement('span');
    text.textContent = 'AI đang điều khiển';
    pill.append(img, text);
    shadow.append(frame, pill);

    // The page's own icon, preferring scalable ones and sizes close to what a tab shows.
    const pageIcon = () => {
      const links = [...document.querySelectorAll('link[href]')].filter(el => el !== link
        && (el.hasAttribute(PARKED) || isIcon(el)) && (!el.media || matchMedia(el.media).matches));
      const score = el => {
        if (/svg/i.test(el.type) || /\.svg([?#]|$)/i.test(el.href)) return 0;
        const size = parseInt(el.getAttribute('sizes'), 10);
        return size ? 1 + Math.abs(size - 32) : 1.5;
      };
      const best = links.reduce((a, b) => (a && score(a) < score(b) ? a : b), null);
      return best ? best.href : /^https?:$/.test(location.protocol) ? new URL('/favicon.ico', location.href).href : '';
    };
    const loadImage = src => new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = reject;
      image.src = src;
    });
    // Fetched by the page itself, so it can never read an icon the page could not read anyway.
    const compose = async (source, badge) => {
      const res = await fetch(source, { cache: 'force-cache', signal: AbortSignal.timeout(2500) });
      if (!res.ok) throw new Error('no icon');
      const blob = await res.blob();
      const data = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = reject;
        reader.readAsDataURL(blob);
      });
      const [base, mark] = await Promise.all([loadImage(data), loadImage(badge)]);
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 64;
      const ctx = canvas.getContext('2d');
      // The page's icon moves to the top left so the badge covers little of it.
      const scale = 46 / Math.max(base.width || 64, base.height || 64);
      const w = (base.width || 64) * scale, h = (base.height || 64) * scale;
      ctx.drawImage(base, (46 - w) / 2, (46 - h) / 2, w, h);
      ctx.drawImage(mark, 24, 24, 40, 40);
      return canvas.toDataURL('image/png');
    };

    state = window[KEY] = {
      owner: p.owner,
      icon: '',
      badge: '',
      composed: '',
      timer: 0,
      // Keeps the page's icon on the tab until the badged one is ready; falls back to the plain badge.
      refresh() {
        const source = pageIcon();
        const key = state.badge + ' ' + source;
        if (state.composed === key) return;
        state.composed = key;
        const badge = state.badge;
        (source ? compose(source, badge) : Promise.reject(new Error('no icon'))).catch(() => badge).then(icon => {
          if (window[KEY] !== state || state.composed !== key) return;
          if (link.isConnected && link.getAttribute('href') === state.icon) link.setAttribute('href', icon);
          state.icon = icon;
          state.sync();
        });
      },
      // Park the page's icons by renaming rel, so later href updates by the page are kept.
      sync() {
        if (!state.icon) return state.refresh();
        const pageHref = link.getAttribute('href');
        if (pageHref && pageHref !== state.icon) {
          // The page looked up link[rel=icon], found ours and changed it: hand the value back.
          const parked = document.querySelectorAll('link[' + PARKED + ']');
          let target = parked[parked.length - 1];
          if (!target) {
            target = document.createElement('link');
            target.setAttribute('rel', 'icon');
            document.head.append(target);
          }
          target.setAttribute('href', pageHref);
        }
        if (pageHref !== state.icon) link.setAttribute('href', state.icon);
        for (const el of document.querySelectorAll('link[rel]')) {
          if (el === link || !isIcon(el)) continue;
          el.setAttribute(PARKED, el.getAttribute('rel'));
          el.setAttribute('rel', 'ai-hub-parked');
        }
        if (!link.isConnected) document.head.append(link);
        state.refresh();
      },
      release() {
        clearTimeout(state.timer);
        observer.disconnect();
        host.remove();
        link.remove();
        const parked = document.querySelectorAll('link[' + PARKED + ']');
        for (const el of parked) {
          el.setAttribute('rel', el.getAttribute(PARKED));
          el.removeAttribute(PARKED);
        }
        if (!parked.length && /^https?:$/.test(location.protocol)) {
          // Chrome keeps the last icon unless it is given another one.
          const restore = document.createElement('link');
          restore.setAttribute('rel', 'icon');
          restore.setAttribute('href', '/favicon.ico');
          document.head.append(restore);
        }
        delete window[KEY];
      }
    };
    state.host = host;
    state.img = img;
    const observer = new MutationObserver(() => state.sync());
    observer.observe(document.head, { childList: true, subtree: true, attributes: true, attributeFilter: ['href', 'rel'] });
  }
  state.owner = p.owner;
  if (state.badge !== p.icon) {
    state.badge = p.icon;
    state.img.style.display = 'block';
    state.img.src = p.icon;
  }
  state.sync();
  if (!state.host.isConnected) document.documentElement.append(state.host);
  state.host.style.display = window.__ai_hub_meme_recording ? 'none' : 'block';
  clearTimeout(state.timer);
  state.timer = setTimeout(state.release, p.ttl);
}

function evaluateArgs(pageId, params) {
  return {
    pageId,
    function: `() => { try { (${pageMarker.toString()})(${JSON.stringify(params)}); } catch (e) {} }`,
    args: [],
    waitForStableDom: false,
    dialogAction: 'dismiss'
  };
}

function markArgs(pageId, owner) {
  return evaluateArgs(pageId, { owner: owner.id, icon: BADGE, ttl: MARKER_TTL_MS });
}

function releaseArgs(pageId, owner) {
  return evaluateArgs(pageId, { owner: owner.id, release: true });
}

// new_page only reveals its page through the "N: url [selected]" line of its result.
function selectedPageId(result) {
  for (const item of result?.content || []) {
    const match = /^(\d+): .*\[selected\]/m.exec(item?.text || '');
    if (match) return Number(match[1]);
  }
  return undefined;
}

module.exports = { CAPTURE_TOOLS, markArgs, releaseArgs, selectedPageId };
