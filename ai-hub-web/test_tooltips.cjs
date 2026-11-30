const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const source = fs.readFileSync('public/index.html', 'utf8');
const start = source.indexOf('    const hubTooltip =');
const end = source.indexOf('    // UTILITIES', start);
let pending;
const listeners = {};
class Element {
  constructor(text = '', width = 200) {
    this.textContent = text; this.scrollWidth = width; this.clientWidth = 100;
    this.scrollHeight = this.clientHeight = 20;
    this.attrs = new Map(); this.dataset = {}; this.style = {}; this.isConnected = true;
  }
  closest() { return this; }
  hasAttribute(k) { return this.attrs.has(k); }
  getAttribute(k) { return k === 'data-tooltip' ? this.dataset.tooltip ?? null : this.attrs.get(k) ?? null; }
  setAttribute(k, v) { this.attrs.set(k, v); }
  removeAttribute(k) { this.attrs.delete(k); }
  contains(node) { return node === this; }
  getBoundingClientRect() { return { left: 290, top: 220, bottom: 240, width: 100, height: 50 }; }
}
const tooltip = new Element();
const context = vm.createContext({ Element,
  document: { createElement: () => tooltip, body: { appendChild() {} }, addEventListener(k, fn) { listeners[k] = fn; } },
  window: { innerWidth: 400, innerHeight: 300, addEventListener() {} },
  setTimeout(fn) { pending = fn; return 1; }, clearTimeout() { pending = null; }
});
vm.runInContext(source.slice(start, end), context);
const hover = target => context.revealTruncatedText({ target, type: 'pointerover' });
const clipped = new Element('Full session title');
hover(clipped);
assert.ok(tooltip.hidden);
pending();
assert.equal(tooltip.textContent, 'Full session title');
assert.equal(clipped.getAttribute('aria-describedby'), 'hubTooltip');
assert.ok(parseFloat(tooltip.style.left) <= 288);
assert.equal(tooltip.style.top, '162px');
listeners.keydown({ key: 'Escape' });
assert.ok(tooltip.hidden);
assert.equal(clipped.getAttribute('aria-describedby'), null);
const workspace = new Element('my-app');
workspace.setAttribute('title', 'D:\\workspace\\my-app');
workspace.setAttribute('aria-describedby', 'existing-help');
hover(workspace); pending();
assert.equal(tooltip.textContent, 'D:\\workspace\\my-app');
assert.ok(!workspace.hasAttribute('title'));
assert.equal(workspace.getAttribute('aria-describedby'), 'existing-help hubTooltip');
listeners.scroll();
assert.equal(workspace.getAttribute('aria-describedby'), 'existing-help');
hover(new Element('Short', 30));
assert.equal(pending, null);
const detached = new Element('Removed row');
hover(detached); detached.isConnected = false; pending();
assert.ok(tooltip.hidden);

// Touch suppression assertions
assert.ok(source.includes('@media (hover: none) and (pointer: coarse)'), 'Must include touch media query to suppress tooltips on mobile');
assert.ok(typeof listeners.touchstart === 'function', 'Must register touchstart listener to hide tooltip');

// Touch pointerover must be ignored immediately without scheduling a timer
pending = null;
context.revealTruncatedText({ target: clipped, type: 'pointerover', pointerType: 'touch' });
assert.equal(pending, null, 'Must ignore touch pointerover');

// Focusin without focus-visible / non-mouse must be ignored
pending = null;
context.revealTruncatedText({ target: clipped, type: 'focusin' });
assert.equal(pending, null, 'Must ignore tap focusin');

// touchstart dismisses tooltip
hover(clipped);
pending();
assert.equal(tooltip.hidden, false);
listeners.touchstart();
assert.ok(tooltip.hidden, 'touchstart must dismiss any active tooltip');

// Ancestor native title stripping when hovering nested child element
const outerBtn = new Element('Button');
outerBtn.setAttribute('title', 'Outer button tooltip');
const innerSpan = new Element('Nested label', 50);
innerSpan.setAttribute('title', 'Inner span tooltip');
innerSpan.parentElement = outerBtn;
innerSpan.closest = () => innerSpan;
hover(innerSpan);
assert.ok(!innerSpan.hasAttribute('title'), 'Inner title must be stripped');
assert.ok(!outerBtn.hasAttribute('title'), 'Ancestor title must also be stripped so native browser tooltip never fires');
assert.equal(outerBtn.getAttribute('data-tooltip'), 'Outer button tooltip', 'Ancestor data-tooltip must be preserved');

// Non-clipped inner .truncate child must fall back to ancestor's tooltip
const parentWithTip = new Element('Parent row', 100);
parentWithTip.setAttribute('title', 'Parent explicit tooltip');
parentWithTip.closest = () => parentWithTip;
const unclippedChild = new Element('Short child', 40);
unclippedChild.parentElement = parentWithTip;
unclippedChild.closest = () => unclippedChild;
hover(unclippedChild);
pending();
assert.equal(tooltip.textContent, 'Parent explicit tooltip', 'Unclipped child .truncate must resolve to parent tooltip');

// Pointer-anchored tooltip positioning (appears directly under mouse cursor with arrow pointing at clientX)
const wideRow = new Element('Wide row tooltip');
wideRow.setAttribute('title', 'Appears near cursor');
wideRow.getBoundingClientRect = () => ({ left: 10, right: 390, top: 40, bottom: 80, width: 380, height: 40 });
context.revealTruncatedText({ target: wideRow, type: 'pointerover', clientX: 45, clientY: 55 });
pending();
assert.equal(tooltip.style.left, '21px', 'Tooltip must span under pointer clientX (45 - 24 = 21px)');
assert.equal(tooltip.style.top, '71px', 'Tooltip must appear 16px below pointer clientY so it never covers cursor clicks');
assert.ok(!source.includes('.hub-tooltip::before'), 'Tooltip must not use an invisible ::before overlay that covers the cursor and blocks clicks');
assert.equal(tooltip.dataset.placement, 'bottom', 'Tooltip below pointer must set data-placement=bottom for top-pointing arrow');
assert.equal(tooltip.style['--tooltip-arrow-x'], '24px', 'Tooltip arrow horizontal offset must align directly with cursor clientX (21 + 24 = 45)');
assert.equal(tooltip.style.overflow, 'visible', 'Tooltip overflow must be visible so the arrow beak is not clipped');

// Moving mouse from anchor across an adjacent tooltip-capable row into #hubTooltip must NOT hide the active tooltip
const neighborRow = new Element('Neighbor row');
neighborRow.setAttribute('title', 'Neighbor tooltip');
context.revealTruncatedText({ target: neighborRow, type: 'pointerover', clientX: 45, clientY: 61 });
assert.equal(tooltip.hidden, false, 'Grazing a neighboring tooltip row on the way into #hubTooltip must not hide active tooltip immediately');
assert.equal(tooltip.textContent, 'Appears near cursor', 'Active tooltip text must stay unchanged while crossing neighbor');
context.revealTruncatedText({ target: tooltip, type: 'pointerover', clientX: 45, clientY: 67 });
assert.equal(pending, null, 'Entering #hubTooltip cancels pending switch/hide timers');
assert.equal(tooltip.hidden, false, 'Active tooltip remains open once cursor enters #hubTooltip');

// Hovering into #hubTooltip itself must keep the tooltip open instead of hiding it
listeners.pointerout({ target: wideRow, relatedTarget: null });
assert.equal(tooltip.hidden, false, 'Tooltip must remain visible during hover bridge grace window');
assert.equal(typeof pending, 'function', 'Leaving anchor schedules grace hide timer');
context.revealTruncatedText({ target: tooltip, type: 'pointerover', clientX: 60, clientY: 75 });
assert.equal(pending, null, 'Entering tooltip cancels grace hide timer');
assert.equal(tooltip.hidden, false, 'Tooltip stays visible while cursor is inside tooltip');
listeners.pointerdown({ target: tooltip });
listeners.focusout({ target: wideRow, relatedTarget: tooltip });
assert.equal(tooltip.hidden, false, 'Clicking/selecting text inside tooltip (even when focusout fires) must not dismiss it');
listeners.pointerout({ target: tooltip, relatedTarget: null });
assert.equal(tooltip.hidden, false, 'Dragging text selection outside tooltip border while mouse button is down must not hide tooltip');
listeners.pointerup({ target: tooltip });
listeners.contextmenu({ target: tooltip });
listeners.pointerout({ target: tooltip, relatedTarget: null });
assert.equal(tooltip.hidden, false, 'Opening right-click Copy context menu inside tooltip must keep tooltip open');
listeners.copy();
listeners.pointerout({ target: tooltip, relatedTarget: null });
assert.equal(typeof pending, 'function', 'Leaving tooltip after copy schedules hide timer');
pending();
assert.equal(tooltip.hidden, true, 'Tooltip hides after cursor leaves both anchor and tooltip');

// Bulk stripAllNativeTitles converts all [title] elements immediately
const el1 = new Element('A');
el1.setAttribute('title', 'Tip 1');
const el2 = new Element('B');
el2.setAttribute('title', 'Tip 2');
context.stripAllNativeTitles({
  querySelectorAll() { return [el1, el2]; }
});
assert.ok(!el1.hasAttribute('title') && el1.getAttribute('data-tooltip') === 'Tip 1');
assert.ok(!el2.hasAttribute('title') && el2.getAttribute('data-tooltip') === 'Tip 2');

console.log('Custom tooltips: delay, viewport position, Escape, touch suppression, native suppression, accessibility and cleanup passed');
