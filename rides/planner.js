(() => {
  'use strict';

  const byId = id => document.getElementById(id);
  const parks = window.PARKS;
  const rides = window.RIDES;
  if (!Array.isArray(rides) || !rides.length || !Array.isArray(parks) || !Array.isArray(window.SOURCES)) {
    byId('failure').textContent = 'The attraction catalog didn’t load. Reload to try again. Your saved plan hasn’t changed.';
    return;
  }

  const children = ['Penelope', 'Samson', 'Veronica'];
  const priorities = ['Unset', 'Must', 'Want', 'Maybe', 'Skip'];
  const histories = ['Unknown', 'Did', 'Missed'];
  const known = new Set(rides.map(ride => ride.id));
  const storageKey = 'rides.plan.v1';
  const list = byId('list');
  const dialog = byId('import');
  const filters = byId('filters');
  const fields = [];
  let plan = { heights: [53, 48, 41], choices: new Map() };

  // One code per edited attraction: priority × 3 + history, omitting zero.
  // Base 36 keeps links readable by messaging apps. The check digits detect
  // accidental edits and truncated copies, not deliberate modifications.
  function checkDigits(text) {
    let n = 0;
    for (const c of text) n = (n * 31 + c.charCodeAt(0)) % 65521;
    return n.toString(36).padStart(4, '0');
  }

  function encode({ heights, choices }) {
    let data = 'r1-' + heights.map(h => String(h).padStart(2, '0')).join('');
    for (const [id, value] of choices) data += (id * 15 + value).toString(36).padStart(3, '0');
    return data + checkDigits(data);
  }

  function decode(text) {
    if (typeof text !== 'string' || text.length > 13 + 3 * known.size ||
        !/^r1-\d{6}(?:[a-z0-9]{3})*[a-z0-9]{4}$/.test(text)) return null;
    const data = text.slice(0, -4);
    if (checkDigits(data) !== text.slice(-4)) return null;
    const heights = [3, 5, 7].map(i => Number(data.slice(i, i + 2)));
    if (heights.some(h => h < 1 || h > 99)) return null;
    const choices = new Map();
    for (let i = 9; i < data.length; i += 3) {
      const packed = parseInt(data.slice(i, i + 3), 36);
      const id = Math.floor(packed / 15);
      const value = packed % 15;
      if (!known.has(id) || !value || choices.has(id)) return null;
      choices.set(id, value);
    }
    return { heights, choices };
  }

  const storageWarning = 'Browser storage unavailable. Changes are temporary. Copy a share link to keep your plan.';
  let saved;
  try {
    saved = localStorage.getItem(storageKey);
    if (saved !== null) {
      const restored = decode(saved);
      if (restored) plan = restored;
      else byId('failure').textContent = 'Saved plan unreadable. Showing defaults. Your next edit will replace the saved plan.';
    }
  } catch {
    byId('failure').textContent = storageWarning;
  }

  function save() {
    byId('manual').hidden = true;
    byId('feedback').textContent = '';
    try {
      // An old tab must not write its entire plan over a more recent import.
      if (localStorage.getItem(storageKey) !== saved) {
        byId('failure').textContent = 'Another tab changed the saved plan. Edits here are temporary. Copy a link to keep this version, then reload for the saved plan.';
        return false;
      }
      const next = encode(plan);
      localStorage.setItem(storageKey, next);
      saved = next;
      byId('failure').textContent = '';
      return true;
    } catch {
      byId('failure').textContent = storageWarning;
      return false;
    }
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function official(label, url) {
    const link = el('a', '', label);
    if (/^https:\/\//i.test(url)) {
      link.href = url;
      link.rel = 'noopener noreferrer';
      link.target = '_blank';
      link.append(el('span', 'sr', ' (opens in new tab)'));
    }
    return link;
  }

  function options(select, labels) {
    labels.forEach((label, i) => select.add(new Option(label, String(i))));
  }

  for (const [title, url] of window.SOURCES) {
    const item = el('li');
    item.append(official(title, url));
    byId('sources').append(item);
  }
  // Links follow catalog order. Only the park lives in the query; edits and
  // filters stay in this document, even when browser storage is unavailable.
  const tabs = [...byId('parks').querySelectorAll('a')];
  const slugs = tabs.map(tab => new URL(tab.href).searchParams.get('park'));
  const counts = tabs.map(tab => {
    const count = el('span');
    tab.append(count);
    tab.addEventListener('click', event => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      if (location.href !== tab.href) {
        try { window.history.pushState(null, '', tab.href); } catch { return; } // Follow the native link instead.
      }
      event.preventDefault();
      showPark();
    });
    return count;
  });
  let park;
  function showPark() {
    const slug = new URLSearchParams(location.search).get('park');
    const next = Math.max(0, slugs.indexOf(slug));
    if (park === next) return;
    park = next;
    tabs.forEach((tab, i) => {
      if (i === park) tab.setAttribute('aria-current', 'page');
      else tab.removeAttribute('aria-current');
    });
    document.title = `${parks[park]} · Ride planner`;
    byId('park-name').textContent = parks[park];
    byId('manual').hidden = true;
    byId('feedback').textContent = '';
    // Back/Forward can leave a height focused. Finish that edit before refilling the fields.
    if (fields.includes(document.activeElement)) document.activeElement.blur();
    showPlan();
  }
  window.addEventListener('popstate', () => {
    if (dialog.open) dialog.close('decline');
    showPark();
  });

  options(byId('priority'), priorities);
  options(byId('history'), histories);
  const types = [...new Set(rides.map(ride => ride.type))].sort();
  options(byId('type'), types);
  byId('more').open = window.matchMedia('(min-width: 860px)').matches;

  // Exact is eligible at either inclusive limit. Over-height escorts aren't
  // ordinary riders, even when they could accompany a qualifying child.
  function eligibility(ride, height) {
    const supervised = height < ride.companion;
    if (height < ride.min) return { eligible: false, kind: 'no', label: 'Too short' };
    if (ride.max != null && height > ride.max) {
      const escort = /pteranodon/i.test(ride.name);
      return { eligible: false, kind: escort ? 'limit' : 'no', label: escort ? 'Escort only' : 'Too tall' };
    }
    if (height === ride.min || height === ride.max) {
      return { eligible: true, kind: 'limit', label: 'Exact', supervised };
    }
    return { eligible: true, kind: 'yes', label: 'Yes', supervised };
  }

  children.forEach((name, index) => {
    const label = el('label', 'height', name);
    const input = el('input');
    input.type = 'number';
    input.inputMode = 'numeric';
    input.min = '1';
    input.max = '99';
    input.step = '1';
    input.required = true;
    input.setAttribute('aria-label', `${name} height in whole inches, 1 to 99`);
    // Preview each keystroke, but never save a partial number as the fallback
    // for a rejected edit (e.g. 10 while typing 100).
    input.addEventListener('input', () => {
      byId('manual').hidden = true;
      byId('feedback').textContent = '';
      const preview = plan.heights.slice();
      if (!input.validity.valid) {
        byId('feedback').textContent = `Enter 1–99 whole inches. Using ${plan.heights[index]}″ for ${name} until then.`;
      } else {
        preview[index] = input.valueAsNumber;
      }
      render(null, preview);
    });
    function commitHeight() {
      if (!input.validity.valid || plan.heights[index] === input.valueAsNumber) return;
      plan.heights[index] = input.valueAsNumber;
      save();
    }
    input.addEventListener('change', commitHeight);
    window.addEventListener('pagehide', commitHeight);
    input.addEventListener('blur', () => {
      commitHeight();
      if (!input.validity.valid) byId('feedback').textContent = `Kept ${name} at ${plan.heights[index]}″. Use 1–99 whole inches.`;
      input.value = plan.heights[index];
    });
    label.append(input);
    fields.push(input);
    byId('heights').append(label);
  });

  function picker(ride, caption, labels, key) {
    const label = el('label', '', caption);
    const select = el('select', key);
    select.setAttribute('aria-label', `${caption} for ${ride.name} at ${parks[ride.park]}`);
    options(select, labels);
    select.addEventListener('change', () => {
      const { priority, history } = rows.get(ride.id);
      const value = 3 * Number(priority.value) + Number(history.value);
      if (value) plan.choices.set(ride.id, value);
      else plan.choices.delete(ride.id);
      save();
      render(select);
    });
    label.append(select);
    return label;
  }

  function makeRow(ride) {
    const card = el('article', 'ride');
    const info = el('div', 'info');
    const place = el('p', 'place', parks[ride.park]);
    if (ride.land) place.append(` / ${ride.land}`);
    const title = el('h3');
    title.append(ride.url ? official(ride.name, ride.url) : ride.name);
    const meta = el('p', 'meta', ride.type);
    if (ride.fresh) meta.append(el('span', 'new', 'New since 2022'));
    info.append(place, title, meta, el('p', 'description', ride.desc));
    if (ride.note) info.append(el('p', 'note', ride.note));
    if (ride.alert) info.append(el('p', 'alert', `Check operation: ${ride.alert}`));

    const rule = el('div', 'rule');
    rule.append(el('strong', '', ride.min ? `${ride.min}″ min` : 'No min'));
    if (ride.max != null) rule.append(el('strong', '', `${ride.max}″ max`));
    if (ride.companion) rule.append(el('span', '', `Below ${ride.companion}″: companion required`));
    const badges = children.map(name => {
      const badge = el('div', 'badge');
      badge.append(el('span', 'child', name), el('strong'), el('span', 'with', '+ companion'));
      return badge;
    });
    const checks = el('div', 'checks');
    checks.append(...badges);
    const edit = el('div', 'edit');
    const p = picker(ride, 'Priority', priorities, 'priority');
    const h = picker(ride, '2022', histories, 'history');
    edit.append(p, h);
    card.append(info, rule, checks, edit);
    return { card, badges, priority: p.lastElementChild, history: h.lastElementChild,
      words: normalize([parks[ride.park], ride.land, ride.name, ride.type, ride.desc, ride.note, ride.alert].join(' ')) };
  }

  function normalize(text) {
    return text.normalize('NFD').toLowerCase().replace(/[\u0300-\u036f'’®™.\-]/g, '');
  }

  const rows = new Map(rides.map(ride => [ride.id, makeRow(ride)]));
  const priorityOf = ride => Math.floor((plan.choices.get(ride.id) || 0) / 3);
  const historyOf = ride => (plan.choices.get(ride.id) || 0) % 3;
  const rank = [3, 0, 1, 2, 4]; // Unset before Skip
  const sorts = {
    land: (a, b) => a.land.localeCompare(b.land),
    name: (a, b) => a.name.localeCompare(b.name),
    priority: (a, b) => rank[priorityOf(a)] - rank[priorityOf(b)],
    low: (a, b) => a.min - b.min,
    high: (a, b) => b.min - a.min
  };

  function render(edited, heights = plan.heights) {
    const words = normalize(byId('search').value.trim()).split(/\s+/);
    const type = byId('type').value;
    const priority = byId('priority').value;
    const history = byId('history').value;
    const fresh = byId('fresh').checked;
    const all = byId('all').checked;
    const sort = sorts[byId('sort').value];
    const active = [type, priority, history, fresh].filter(Boolean).length;
    byId('active').textContent = active ? ` (${active} on)` : '';
    const visible = [];
    const previous = edited && [...list.children].indexOf(edited.closest('article'));
    const musts = parks.map(() => 0);
    let parkTotal = 0;
    for (const ride of rides) {
      const row = rows.get(ride.id);
      const p = priorityOf(ride);
      const h = historyOf(ride);
      if (p === 1) musts[ride.park]++;
      if (ride.park === park) parkTotal++;
      if (ride.park !== park || (type && ride.type !== types[type]) ||
          (priority && p !== Number(priority)) || (history && h !== Number(history)) ||
          (fresh && !ride.fresh) || !words.every(word => row.words.includes(word))) {
        row.card.remove();
        continue;
      }
      const results = heights.map(height => eligibility(ride, height));
      if (all && !results.every(result => result.eligible)) {
        row.card.remove();
        continue;
      }
      results.forEach(({ kind, label, supervised }, i) => {
        const badge = row.badges[i];
        if (badge.dataset.kind !== kind) badge.dataset.kind = kind;
        if (badge.children[1].textContent !== label) badge.children[1].textContent = label;
        badge.children[2].hidden = !supervised;
      });
      row.priority.value = p;
      row.priority.dataset.level = priorities[p];
      row.history.value = h;
      visible.push(ride);
    }
    visible.sort((a, b) => sort(a, b) || sorts.name(a, b));
    // Reuse native controls. If an edit moves a ride, restore the same
    // control; if it leaves the filter, continue at the next matching row.
    let cursor = list.firstElementChild;
    for (const ride of visible) {
      const { card } = rows.get(ride.id);
      if (card !== cursor) list.insertBefore(card, cursor);
      cursor = card.nextElementSibling;
    }
    const count = byId('count');
    count.textContent = `${visible.length} / ${parkTotal}`;
    count.append(el('span', 'sr', ` attractions shown at ${parks[park]}`));
    byId('empty').hidden = visible.length !== 0;
    counts.forEach((badge, i) => {
      badge.textContent = `Must: ${musts[i]}`;
      tabs[i].setAttribute('aria-label', `${parks[i]}, ${badge.textContent}`);
    });
    const totalMusts = musts.reduce((sum, n) => sum + n, 0);
    byId('totals').textContent = `${parks.length} parks · ${rides.length} attractions · Must: ${totalMusts}`;
    if (edited) {
      const next = visible[Math.min(previous, visible.length - 1)];
      const target = edited.isConnected ? edited : next ? rows.get(next.id)[edited.className] : byId('clear');
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: 'nearest' });
    }
  }

  function showPlan() {
    fields.forEach((field, i) => { field.value = plan.heights[i]; });
    render();
  }

  filters.addEventListener('submit', event => event.preventDefault());
  filters.addEventListener('input', () => render());
  byId('clear').addEventListener('click', () => {
    const sorting = byId('sort').value;
    filters.reset();
    byId('sort').value = sorting;
    render();
  });
  byId('back').addEventListener('click', () => {
    byId('search').focus({ preventScroll: true });
    byId('parks').scrollIntoView({ block: 'start' });
  });

  function shareUrl() {
    return tabs[park].href + '#' + encode(plan);
  }

  byId('copy').addEventListener('click', async () => {
    const url = shareUrl();
    byId('manual').hidden = true;
    try {
      await navigator.clipboard.writeText(url);
      if (url !== shareUrl()) return;
      byId('feedback').textContent = 'Share link copied. Edits after this point need a new link.';
    } catch {
      if (url !== shareUrl()) return;
      byId('feedback').textContent = 'Automatic copy unavailable.';
      byId('manual').hidden = false;
      byId('link').value = url;
      byId('link').focus();
      byId('link').select();
    }
  });

  let pending;
  function offer() {
    const hash = location.hash;
    if (dialog.open) dialog.close('decline');
    pending = null;
    if (!hash) return;
    const incoming = decode(hash.slice(1));
    try { window.history.replaceState(null, '', location.href.split('#')[0]); } catch { /* file previews */ }
    if (!incoming) {
      byId('feedback').textContent = 'Invalid or incompatible share link. Your plan hasn’t changed.';
      return;
    }
    const preview = incoming.heights.map((height, i) => `${children[i]} ${height}″`).join(', ');
    byId('preview').textContent = `${preview}. Attractions with choices: ${incoming.choices.size}.`;
    pending = incoming;
    dialog.returnValue = 'decline';
    dialog.showModal();
  }
  dialog.addEventListener('close', () => {
    if (!pending || dialog.open) return;
    if (dialog.returnValue === 'apply') {
      plan = pending;
      const persisted = save();
      showPlan();
      byId('feedback').textContent = persisted ? 'Shared plan applied in this browser.' : 'Shared plan applied only in this tab.';
    } else {
      byId('feedback').textContent = 'Shared plan declined. Your plan hasn’t changed.';
    }
    pending = null;
  });
  window.addEventListener('hashchange', offer);
  showPark();
  document.querySelector('main').hidden = false;
  document.querySelector('.sharing').hidden = false;
  document.querySelector('main').dataset.hydrated = 'rides';
  offer();
})();
