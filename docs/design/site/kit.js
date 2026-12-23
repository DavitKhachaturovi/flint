// What the newer site videos share (D-191): the sidebar with the space line, rows, the cursor, the
// key hint and the toast. Sample data only. The scenes play through player.js, as the others do.
window.flintKit = (function () {
  var $ = function (id) { return document.getElementById(id); };
  var STRIPE = { h: ['4px', '#FFFFFF'], m: ['3px', '#9AA0AB'], l: ['2px', '#55585D'] };
  function ic(name, size, width) { return '<i data-i="' + name + '" data-s="' + (size || 14) + '" data-w="' + (width || 2) + '"></i>'; }
  function draw(el) { window.flintIcons(el); return el; }
  function nav(icon, name, count, on, id) {
    return '<div class="nav' + (on ? ' on' : '') + '"' + (id ? ' id="' + id + '"' : '') + '><span class="tile' + (on ? ' strong' : '') + '">' + ic(icon) + '</span><span class="grow">' + name + '</span>' + (count == null ? '' : '<span class="cnt"' + (id ? ' id="' + id + '-n"' : '') + '>' + count + '</span>') + '</div>';
  }
  function choose(el) {
    document.querySelectorAll('.side .nav.on').forEach(function (n) { n.classList.remove('on'); n.querySelector('.tile').classList.remove('strong'); });
    if (el) { el.classList.add('on'); el.querySelector('.tile').classList.add('strong'); }
  }
  function spaceHead(space, sync) {
    return '<span class="stile" id="stile">' + (space === 'Personal' ? ic('user', 13) : space[0]) + '</span><span>' + space + '</span><span style="color:#75787D">' + ic('down', 12, 2.4) + '</span><span class="tools"><span id="cloud">' + ic(sync || 'cloudok', 16, 1.9) + '</span>' + ic('filter') + ic('plus') + '</span>';
  }
  function side(o) {
    return '<aside class="side"' + (o.width ? ' style="width:' + o.width + 'px"' : '') + '><div class="brand"><img src="../../../site/assets/flint-icon.svg" alt="">Flint<span class="s">' + ic('search', 15) + '</span></div>' +
      nav('today', 'Today', o.today, o.open === 'today', 'n-today') + nav('inbox', 'Inbox', o.inbox, o.open === 'inbox', 'n-inbox') + nav('focus', 'Focus', o.focus, o.open === 'focus', 'n-focus') + nav('plus', 'Quick note') +
      '<div class="space-line"></div><div class="space-head" id="space-head">' + spaceHead(o.space || 'Personal') + '</div><div id="space-people"></div><div id="space-body" style="display:flex;flex-direction:column;gap:3px">' + o.lists + '</div>' +
      '<div style="margin-top:auto;display:flex;gap:8px;padding-top:10px"><div class="fbtn">' + ic('settings') + 'Settings</div><div class="fbtn">' + ic('trash') + 'Trash</div></div></aside>';
  }
  function caps() {
    return '<div class="caps"><span><svg width="12" height="12" viewBox="0 0 12 12"><path d="M2 6h8" stroke="currentColor" stroke-width="1.2"/></svg></span><span><svg width="12" height="12" viewBox="0 0 12 12"><rect x="2.5" y="2.5" width="7" height="7" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.2"/></svg></span><span><svg width="12" height="12" viewBox="0 0 12 12"><path d="M3 3l6 6M9 3l-6 6" stroke="currentColor" stroke-width="1.2"/></svg></span></div>';
  }
  function row(t, pri, ind, id) {
    var s = STRIPE[pri];
    return '<div class="row"' + (id ? ' id="' + id + '"' : '') + '>' + (s ? '<span class="stripe" style="width:' + s[0] + ';background:' + s[1] + '"></span>' : '') + '<span class="check">' + ic('check', 12, 3) + '</span><span class="t">' + t + '</span>' + (ind ? '<span class="ind">' + ind + '</span>' : '') + '</div>';
  }
  function composer(id, ph, hint) {
    return '<div class="card composer"><span><span id="' + id + '"></span><span class="caret" id="' + id + '-c" style="display:none"></span><span class="ph" id="' + id + '-ph">' + ph + '</span></span><span class="tools">' + ic('flag', 15, 1.9) + ic('hash', 15, 1.9) + ic('bell', 15, 1.9) + '<span id="' + id + '-chips" style="display:flex;gap:6px"></span>' + (hint === false ? '' : '<span class="hint">or type <span class="chip" style="height:22px;color:#ECEDEE">!h ##list @15:00</span> · Shift+Enter for notes</span>') + '</span></div>';
  }
  /** Typing in a composer; `chip` shows once the shorthand is complete. */
  async function write(w, id, text, ms, chipHtml) {
    $(id + '-ph').style.display = 'none'; $(id + '-c').style.display = '';
    await type(w, $(id), text, ms);
    if (chipHtml) { $(id + '-chips').innerHTML = '<span class="chip chip-in" style="height:24px;color:#ECEDEE">' + chipHtml + '</span>'; draw($(id + '-chips')); }
  }
  function sent(id) { $(id).textContent = ''; $(id + '-chips').innerHTML = ''; $(id + '-c').style.display = 'none'; $(id + '-ph').style.display = ''; }
  function chip(t) { return '<span class="chip" style="height:24px">' + t + '</span>'; }
  /** A row easing in at the top (or the end) of a list; `flash` as an agent's change lights up. */
  function add(list, html, o) {
    o = o || {};
    var wrap = document.createElement('div'); wrap.className = 'rowwrap'; wrap.style.height = '0px'; wrap.style.opacity = '0'; wrap.innerHTML = html;
    if (o.flash) wrap.firstElementChild.classList.add('flash');
    list.insertBefore(wrap, o.end ? null : list.firstChild); draw(wrap);
    wrap.offsetWidth; wrap.style.height = (o.height || 41) + 'px'; wrap.style.opacity = '1';
    return wrap;
  }
  function gone(el) { el.style.overflow = 'hidden'; el.style.height = el.offsetHeight + 'px'; el.style.transition = 'height 300ms cubic-bezier(.2,.7,.3,1),opacity 240ms ease,padding 300ms ease'; el.offsetWidth; el.style.height = '0px'; el.style.opacity = '0'; el.style.paddingTop = '0'; el.style.paddingBottom = '0'; }
  function keys(html, say) { var k = $('keys'); if (!html && !say) { k.classList.add('off'); return; } k.innerHTML = html + (say ? '<span class="say">' + say + '</span>' : ''); k.classList.remove('off'); }
  function cap() { return [].map.call(arguments, function (t) { return '<span class="keycap">' + t + '</span>'; }).join(''); }
  function press(el) { el.classList.remove('press'); el.offsetWidth; el.classList.add('press'); }
  function toast(html, action) { var t = $('toast'); t.innerHTML = '<span class="tile strong">' + ic('check', 14, 2.6) + '</span><span style="padding-right:' + (action ? 0 : 10) + 'px">' + html + '</span>' + (action ? '<span class="act" id="toast-act">' + action + '</span>' : ''); draw(t); t.classList.remove('off'); }
  // ── The camera: where it looks (cx, cy) and how close (s), moved by the clock on every frame, so
  // the page is drawn afresh at each step and its text stays sharp (a CSS transition would scale a
  // picture of it). The renderer calls flintFrame before each frame; opened live, rAF does.
  var W = 1920, H = 1080, view = { x: W / 2, y: H / 2, s: 1 }, move = null;
  function ease(p) { return p < .5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2; }
  function frame() {
    var cam = $('cam'); if (!cam) return;
    if (move) {
      var p = Math.min(1, (performance.now() - move.t0) / move.ms), e = ease(p), a = move.from, b = move.to;
      var s = Math.exp(Math.log(a.s) + (Math.log(b.s) - Math.log(a.s)) * e);
      // The centre follows the scale, so what it glides to never swings past.
      var q = Math.abs(b.s - a.s) < .001 ? e : (1 / a.s - 1 / s) / (1 / a.s - 1 / b.s);
      view = { x: a.x + (b.x - a.x) * q, y: a.y + (b.y - a.y) * q, s: s };
      if (p >= 1) { view = b; move = null; }
    }
    cam.style.transform = view.s === 1 ? 'none' : 'translate(' + (W / 2 - view.x * view.s) + 'px,' + (H / 2 - view.y * view.s) + 'px) scale(' + view.s + ')';
  }
  window.flintFrame = frame;
  window.flintMoving = function () { return move !== null; };
  (function live() { frame(); requestAnimationFrame(live); })();
  /** Look at a point (or, with nothing, the whole window), never past the window's edges. */
  function look(x, y, s, ms) {
    if (x == null) { x = W / 2; y = H / 2; s = 1; }
    x = Math.max(W / 2 / s, Math.min(W - W / 2 / s, x)); y = Math.max(H / 2 / s, Math.min(H - H / 2 / s, y));
    frame(); move = { t0: performance.now(), ms: ms || 900, from: view, to: { x: x, y: y, s: s } };
  }
  /** Everything but the key hint goes under the camera, at the whole window. */
  function film() {
    var stage = $('stage'), cam = document.createElement('div'); cam.id = 'cam';
    [].slice.call(stage.childNodes).forEach(function (n) { if (n.id !== 'keys') cam.appendChild(n); });
    stage.insertBefore(cam, stage.firstChild); view = { x: W / 2, y: H / 2, s: 1 }; move = null; frame();
  }
  /** An element's box in the window's own pixels, wherever the camera is. */
  function box(el) { var r = el.getBoundingClientRect(), c = $('cam').getBoundingClientRect(); return { left: (r.left - c.left) / view.s, top: (r.top - c.top) / view.s, bottom: (r.bottom - c.top) / view.s, width: r.width / view.s, height: r.height / view.s }; }
  function home(x, y) { var c = $('cursor'); c.style.transition = 'none'; c.style.left = x + 'px'; c.style.top = y + 'px'; c.offsetWidth; c.style.transition = ''; }
  function to(el, dx, dy) { var b = box(el), c = $('cursor'); c.style.left = (b.left + (dx == null ? b.width / 2 : dx)) + 'px'; c.style.top = (b.top + (dy == null ? b.height / 2 : dy)) + 'px'; }
  async function type(w, el, text, ms) { for (var i = 0; i < text.length; i++) { el.textContent += text[i]; await w(text[i] === ' ' ? ms + 35 : ms); } }
  var CURSOR = '<svg class="cursor" id="cursor" viewBox="0 0 24 24"><path d="M5 3l14 8.2-6.2 1.4L10 19z" fill="#FFFFFF" stroke="#0E0F11" stroke-width="1.4" stroke-linejoin="round"/></svg>';
  return { $: $, look: look, film: film, box: box, ic: ic, draw: draw, nav: nav, choose: choose, side: side, spaceHead: spaceHead, caps: caps, row: row, chip: chip, composer: composer, write: write, sent: sent, add: add, gone: gone, keys: keys, cap: cap, press: press, toast: toast, home: home, to: to, type: type, STRIPE: STRIPE, extras: '<div class="keys off" id="keys"></div><div class="toast off" id="toast"></div>' + CURSOR };
})();
