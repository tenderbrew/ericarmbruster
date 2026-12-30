// Live plans have their own credentials and write-ahead journals. Neither is
// part of the local plan or the portable r1 snapshot.
window.createRideSync = function (planner) {
  'use strict';

  const { rides, children, priorities, histories, parks, localPicks, display, clearShare } = planner;

  const endpoint = 'https://guestbook.ericarmbruster.com/rides/v1';
  const membership = 'rides.live.v1';
  const byId = id => document.getElementById(id);
  const catalog = new Map(rides.map(ride => [String(ride.id), ride]));
  const integer = (n, min, max) => Number.isSafeInteger(n) && n >= min && n <= max;
  const record = obj => obj && typeof obj === 'object' && !Array.isArray(obj);
  const empty = obj => !Object.keys(obj).length;
  let current = null;

  function unpack(data) {
    if (!record(data) || Object.keys(data).length !== 3 || !Number.isSafeInteger(data.rev) || data.rev < 0 ||
        !Array.isArray(data.heights) || data.heights.length !== 3 || !data.heights.every(h => integer(h, 1, 99)) ||
        !record(data.choices)) throw Error();
    const fields = { h0: data.heights[0], h1: data.heights[1], h2: data.heights[2] };
    for (const [id, code] of Object.entries(data.choices)) {
      if (!catalog.has(id) || !integer(code, 1, 14)) throw Error();
      fields['p' + id] = Math.floor(code / 3);
      fields['s' + id] = code % 3;
    }
    return { rev: data.rev, fields };
  }

  function valid(key, value) {
    if (/^h[0-2]$/.test(key)) return integer(value, 1, 99);
    return /^[ps]/.test(key) && catalog.has(key.slice(1)) && integer(value, 0, key[0] === 'p' ? 4 : 2);
  }

  function show(s, edited) {
    const value = key => s.pending[key]?.value ?? s.remote.fields[key] ?? 0;
    const choices = new Map();
    for (const { id } of rides) {
      const code = 3 * value('p' + id) + value('s' + id);
      if (code) choices.set(id, code);
    }
    display({ heights: children.map((_, i) => value('h' + i)), choices }, edited);
  }

  function controls(loading) {
    byId('live').hidden = !current;
    byId('solo').hidden = !!current;
    byId('sync-state').hidden = !current;
    byId('copy').disabled = loading;
    byId('invite').disabled = loading;
    byId('merge').disabled = loading;
    byId('heights').inert = loading;
    byId('list').inert = loading;
  }

  function stop(message) {
    const s = current;
    current = null;
    clearTimeout(s.timer);
    s.request?.abort();
    s.release?.();
    clearShare();
    controls(false);
    byId('merge-panel').open = false;
    byId('merge-result').textContent = '';
    byId('conflicts').replaceChildren();
    byId('sync-warning').textContent = '';
    byId('feedback').textContent = message;
    display(null);
  }

  // A late fetch, storage event or restored tab must not resurrect a membership.
  function active(s) {
    if (!s || current !== s) return false;
    if (localStorage.getItem(membership) === s.saved) return true;
    stop('Live access changed in another tab. Live edits stopped. Showing your local plan.');
    return false;
  }

  function journals(s) {
    return Object.keys(localStorage).filter(key => key.startsWith(s.prefix));
  }

  // Web Locks distinguish an abandoned journal from one still being edited,
  // even for duplicated tabs (which can share a copy of sessionStorage).
  // Keep the lock until pagehide, leave, or switching from an empty journal.
  function claim(s, key, fresh) {
    return new Promise((resolve, reject) => {
      navigator.locks.request(key, { ifAvailable: true }, lock => {
        if (!lock || !active(s) || !empty(s.pending)) return resolve(false);
        // Switching journals temporarily disables the editors. Don't interrupt
        // a draft height or an open native picker to adopt another tab's work.
        if (s.remote && document.activeElement?.closest('#heights, #list')) return resolve(false);
        const raw = localStorage.getItem(key);
        if (raw === null && !fresh) return resolve(false);
        const edits = raw === null ? {} : JSON.parse(raw);
        if (!record(edits)) throw Error();
        for (const [field, edit] of Object.entries(edits)) {
          if (!record(edit) || !valid(field, edit.base) || !valid(field, edit.value) ||
              (edit.merge && (field[0] === 'h' || edit.base !== 0)) ||
              (edit.at != null && !integer(edit.at, 0, Number.MAX_SAFE_INTEGER))) throw Error();
        }
        s.release?.();
        s.key = key;
        s.pending = edits;
        s.refresh = true;
        if (!empty(edits)) {
          s.recovering = true;
          controls(true);
          status(s);
        }
        resolve(true);
        return new Promise(release => { s.release = release; });
      }).catch(reject);
    });
  }

  async function recover(s) {
    if (!empty(s.pending)) return;
    for (const key of journals(s)) {
      if (key !== s.key && await claim(s, key, false)) return;
    }
    if (!s.key) await claim(s, s.prefix + crypto.randomUUID(), true);
  }

  // Write synchronously before acknowledging an edit in the UI or sending it.
  function persist(s, edits) {
    if (empty(edits)) localStorage.removeItem(s.key);
    else localStorage.setItem(s.key, JSON.stringify(edits));
    s.pending = edits;
  }

  function status(s) {
    const conflicts = Object.values(s.pending).some(edit => edit.conflict);
    const pending = !empty(s.pending);
    const detail = s.error || (s.recovering ? 'Recovering unsaved edits…' : !s.remote ? 'Connecting…' :
      conflicts ? 'Conflicting edits. Choose which values to keep below.' : pending ? 'Saving changes…' :
      s.other ? 'Connected · other unsaved edits in this browser' : 'Connected · saved');
    const short = conflicts ? 'Conflict' : s.error ? (pending ? 'Not saved' : 'Offline') :
      pending ? 'Saving…' : s.remote ? 'Live' : 'Connecting';
    if (byId('connection').textContent !== detail) byId('connection').textContent = detail;
    byId('sync-state').textContent = short;
    byId('sync-state').classList.toggle('problem', !!s.error || conflicts);
    byId('retry').hidden = !s.error;
  }

  function conflicts(s) {
    const panel = byId('conflicts');
    const items = Object.entries(s.pending).filter(([, edit]) => edit.conflict);
    const signature = JSON.stringify(items.map(([key, edit]) => [key, edit.value, s.remote.fields[key] || 0]));
    if (signature === s.signature) return;
    s.signature = signature;
    panel.replaceChildren();
    for (const [key, edit] of items) {
      const id = key.slice(1);
      const ride = catalog.get(id);
      const title = key[0] === 'h' ? `${children[id]}’s height` :
        `${parks[ride.park]} · ${ride.name} · ${key[0] === 'p' ? 'Priority' : '2022 history'}`;
      const label = n => key[0] === 'h' ? `${n}″` : (key[0] === 'p' ? priorities : histories)[n];
      const theirs = s.remote.fields[key] || 0;
      const row = document.createElement('div');
      row.className = 'live-bar';
      const heading = document.createElement('strong');
      heading.textContent = title;
      row.append(heading);
      for (const mine of [false, true]) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = mine ? `Keep mine: ${label(edit.value)}` : `Use live: ${label(theirs)}`;
        button.setAttribute('aria-label', `${button.textContent} — ${title}`);
        button.addEventListener('click', () => {
          if (!row.isConnected || current !== s) return;
          const edits = { ...s.pending };
          if (mine) edits[key] = { base: theirs, value: edit.value };
          else delete edits[key];
          update(s, edits);
          (panel.querySelector('button') || byId('live')).focus();
        });
        row.append(button);
      }
      panel.append(row);
    }
  }

  // Three-way comparison is per field, not per packed ride. Only a confirmed
  // PATCH can move the base of an edit made while that PATCH was in flight.
  function rebase(pending, remote, sent, beforeRejected) {
    const edits = {};
    for (const [key, edit] of Object.entries(pending)) {
      const value = remote.fields[key] || 0;
      if (edit.at > remote.rev) throw Error();
      // A lost request may still arrive at this revision. An undo must fence
      // that write with another PATCH, not disappear just because GET matches.
      if (value === edit.value && edit.at !== remote.rev) continue;
      if (edit.merge && value !== 0) {
        byId('merge-result').textContent = 'Kept newer live picks where fields were no longer empty.';
        continue;
      }
      const base = sent?.[key] ?? edit.base;
      // A 409 rules out this attempt, not a previous one with a lost reply.
      // Two revisions after an uncertain send, even the original value could
      // be a newer editor undoing our write. Ask instead of replaying it.
      const at = beforeRejected ? beforeRejected[key]?.at : edit.at;
      const ambiguous = at != null && remote.rev - at > 1;
      edits[key] = { ...edit, base, at: at === remote.rev ? at : undefined,
        conflict: edit.conflict || value !== base || ambiguous };
    }
    return edits;
  }

  function update(s, edits, edited) {
    try {
      if (!active(s) || !s.remote || s.recovering) return;
      persist(s, rebase(edits, s.remote));
      byId('sync-warning').textContent = '';
      conflicts(s);
      status(s);
      schedule(s, 120);
    } catch {
      byId('sync-warning').textContent = 'Edit not saved. Browser storage failed. Free space and repeat your edit.';
      s.error = 'Browser storage unavailable. Edit rejected.';
      status(s);
    }
    show(s, edited);
  }

  function edit(key, before, value, edited) {
    const s = current;
    const previous = s.pending[key];
    const next = { ...previous, base: previous?.base ?? before, value, merge: false };
    update(s, { ...s.pending, [key]: next }, edited);
  }

  byId('merge').addEventListener('click', () => {
    const s = current;
    const result = byId('merge-result');
    let picks;
    try { picks = localPicks(); } catch { /* local storage unavailable */ }
    if (!picks) {
      result.textContent = 'Local data changed or is unavailable. Reload before merging.';
      return;
    }
    const additions = {};
    for (const [id, code] of picks) {
      for (const [key, value] of [['p' + id, Math.floor(code / 3)], ['s' + id, code % 3]]) {
        if (value && !s.pending[key] && !s.remote.fields[key]) additions[key] = { base: 0, value, merge: true };
      }
    }
    const n = Object.keys(additions).length;
    result.textContent = n ? `Filling ${n} empty fields. Newer live picks take precedence.` : 'No empty fields to fill from your local picks.';
    if (n) update(s, { ...s.pending, ...additions });
  });

  function schedule(s, delay) {
    if (current !== s || s.busy) return;
    clearTimeout(s.timer);
    s.timer = setTimeout(() => exchange(s), delay);
  }

  // One request at a time. A timeout, bad response or dropped acknowledgment
  // forces a fresh read before any further writes. A 409 is itself that read.
  async function exchange(s) {
    if (s.busy || current !== s) return;
    s.busy = true;
    let delay = 4000;
    let timeout;
    let failure = 'Can’t recover browser storage. Check site data and retry.';
    try {
      if (!active(s)) return;
      await recover(s);
      if (!active(s)) return;
      const changes = {};
      if (!s.refresh && s.remote) {
        for (const [key, edit] of Object.entries(s.pending)) if (!edit.conflict) changes[key] = edit.value;
      }
      const writing = !empty(changes);
      const beforeRequest = s.pending;
      const headers = { Authorization: 'Bearer ' + s.token };
      s.request = new AbortController();
      const options = { headers, signal: s.request.signal, cache: 'no-store', credentials: 'omit',
        redirect: 'error', referrerPolicy: 'no-referrer' };
      if (writing) {
        const sending = { ...s.pending };
        for (const key of Object.keys(changes)) sending[key] = { ...sending[key], at: s.remote.rev };
        persist(s, sending);
        headers['Content-Type'] = 'application/json';
        options.method = 'PATCH';
        options.body = JSON.stringify({ rev: s.remote.rev, changes });
      }
      failure = 'Connection failed.';
      timeout = setTimeout(() => s.request.abort(), 12000);
      const response = await fetch(endpoint, options);
      if (!active(s)) return;
      if (response.status === 401 || response.status === 403) {
        failure = 'Invitation refused. Check the link.';
        if (!s.saved) return stop(failure + ' Your local plan hasn’t changed.');
        throw Error();
      }
      if (response.status !== 200 && !(writing && response.status === 409)) throw Error();
      const remote = unpack(await response.json());
      if (!active(s)) return;
      const accepted = writing && response.status === 200;
      if (remote.rev < s.remote?.rev || (writing && remote.rev === s.remote.rev) ||
          (accepted && Object.entries(changes).some(([key, value]) =>
          (remote.fields[key] || 0) !== value))) throw Error();
      const edits = rebase(s.pending, remote, accepted ? changes : null,
        response.status === 409 ? beforeRequest : null);
      failure = 'Can’t save in this browser.';
      if (!s.saved) {
        const saved = JSON.stringify({ token: s.token, id: s.id });
        localStorage.setItem(membership, saved);
        s.saved = saved;
      }
      const refreshView = s.recovering || remote.rev !== s.remote?.rev || writing;
      if (!empty(s.pending)) persist(s, edits);
      s.other = journals(s).some(key => key !== s.key);
      s.remote = remote;
      s.recovering = false;
      s.refresh = false;
      const canSave = Object.values(edits).some(edit => !edit.conflict);
      // A successful recovery GET does not mean a failing write path is back.
      if (writing || !canSave) {
        s.failures = 0;
        s.error = '';
      }
      controls(false);
      if (refreshView) show(s);
      conflicts(s);
      if (canSave) delay = response.status === 409 ? 350 : 120;
    } catch {
      if (current !== s) return;
      s.refresh = true;
      s.error = failure + (empty(s.pending) ? ' Retrying…' : ' Changes not saved live. Retrying…') +
        (s.remote ? '' : ' Showing local preview only.');
      delay = Math.min(30000, 2000 * 2 ** s.failures++);
    } finally {
      clearTimeout(timeout);
      s.busy = false;
      s.request = null;
      if (current === s) {
        status(s);
        if (!document.hidden || !empty(s.pending)) schedule(s, delay);
      }
    }
  }

  function connect(invitation) {
    try {
      const saved = localStorage.getItem(membership);
      if (!saved && !invitation) return;
      const account = saved ? JSON.parse(saved) : { token: invitation, id: crypto.randomUUID() };
      if (!navigator.locks || typeof account.id !== 'string' || !/^[a-f0-9-]{36}$/.test(account.id) ||
          typeof account.token !== 'string' || !/^[a-f0-9]{64}$/.test(account.token)) throw Error();
      if (invitation && account.token !== invitation) {
        byId('feedback').textContent = 'This browser already has a live plan. Leave it before opening a different invitation.';
      } else clearShare();
      if (current) return;
      current = { id: account.id, token: account.token, saved, prefix: membership + '.' + account.id + '.', pending: {}, failures: 0 };
      controls(true);
      status(current);
      exchange(current);
    } catch {
      byId('feedback').textContent = 'Live sync requires browser storage and a modern secure browser. Showing your local plan.';
    }
  }

  byId('leave').addEventListener('click', () => {
    const s = current;
    try {
      if (!active(s)) return;
      const keys = journals(s);
      if (keys.length && !window.confirm('Leave on this browser and discard unsaved edits in all tabs? Changes already sent may still arrive.')) return;
      if (!active(s)) return;
      localStorage.removeItem(membership);
      for (const key of keys) localStorage.removeItem(key);
      stop('Left live plan. Showing your local plan.');
    } catch {
      byId('sync-warning').textContent = 'Could not forget live access. Check browser storage and try again.';
    }
  });
  byId('sync-state').addEventListener('click', () => {
    byId('live').focus();
    byId('live').scrollIntoView({ block: 'start' });
  });
  function wake() {
    if (current && !document.hidden) schedule(current, 0);
  }
  byId('retry').addEventListener('click', wake);
  window.addEventListener('online', wake);
  window.addEventListener('focus', wake);
  document.addEventListener('visibilitychange', wake);
  window.addEventListener('storage', event => {
    if (current && (!event.key || event.key === membership)) {
      try { active(current); } catch { wake(); }
    }
  });
  window.addEventListener('pagehide', () => {
    if (current) stop('');
  });
  window.addEventListener('pageshow', event => {
    if (event.persisted) connect();
  });
  return {
    connect, edit,
    get active() { return !!current; },
    invitation() {
      try { return active(current) && current.remote ? current.token : null; } catch { return null; }
    }
  };
};
