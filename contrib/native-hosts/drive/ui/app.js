const $ = selector => document.querySelector(selector);
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const bytes = value => value < 1024 ? `${value} B` : value < 1048576 ? `${(value / 1024).toFixed(1)} KiB` : `${(value / 1048576).toFixed(1)} MiB`;
const rules = mask => mask === 0 ? 'Public' : mask === 1 ? 'Private' : mask === 2 ? 'Approved region' : 'Private + region';
const reasons = { DESTINATION_POLICY: 'This destination is not approved for all of the file’s restrictions. No file contents were uploaded.',
  ORIGIN_RESTRICTION: 'An original source restriction prevents this transfer. No file contents were uploaded.',
  AUTHORITY_CHANGED: 'Access is no longer active. The transfer was refused.', READ_NOT_ALLOWED: 'Reading from this connection is disabled.',
  INVALID_DRAFT_PRICE: 'Enter a positive price with up to two decimal places and review the sale format.',
  STALE_PRICE_DRAFT: 'The selected version or folder snapshot changed or is unavailable. Refresh and review it again.',
  VERSION_NOT_FOUND: 'This version is no longer available. Refresh the file list.',
  STALE_VERSION_OR_INVALID_FILE: 'The source or destination changed, or the path is unavailable. Refresh and review the current version.',
  PENDING_TRANSFER: 'A transfer is waiting for storage confirmation. Resolve it before making another change.',
  INVALID_CONNECTION_OR_PENDING: 'Finish the pending transfer before changing connection approvals.',
  CONTENT_MISMATCH: 'Stored bytes did not match the authorized file. The version remains unconfirmed.' };
let state = null, snapshot, selected = null, connection = 0, folderPath = '', tab = 'files', busy = 0;
const setup = new URLSearchParams(location.search);
const connName = id => state?.connections.find(c => c.id === id)?.name || `Storage ${id}`;
function notice(message, success = false) { $('#notice').textContent = message; $('#notice').className = success ? 'success' : ''; $('#notice').hidden = !message; }
async function api(path, body = {}, extra = {}) {
  const response = await fetch('/api/' + path, { method: 'POST', signal: extra.signal, headers: { 'Content-Type': 'application/json', ...extra.headers }, body: extra.bytes || JSON.stringify(body) });
  const result = await response.json(); if (!response.ok) throw Error(reasons[result.code] || result.error || 'The operation could not finish.'); return result;
}
async function run(work, message = '') {
  busy++; document.body.classList.add('busy');
  try { const result = await work(); if (message) notice(message, true); await refresh(); return result; }
  catch (error) { notice(error.message); }
  finally { busy--; document.body.classList.remove('busy'); }
}
async function refresh() {
  const response = await fetch('/api/status');
  if (!response.ok) throw Error('Launch Writ again to open the private app session.');
  const incoming = await response.text();
  if (incoming === snapshot) return;
  state = JSON.parse(incoming);
  snapshot = incoming;
  render();
}
function options(items, chosen = 0) { return items.map(c => `<option value="${c.id}" ${c.id === chosen ? 'selected' : ''}>${esc(c.name)} · ${rules(c.clearance)}</option>`).join(''); }
function switchTab(next) { tab = next; render(); }
function goToFolder(path) {
  folderPath = path;
  selected = null;
  render();
  $('#folder-heading').focus({ preventScroll: true });
}
function priceFolder(id, path) {
  return showPriceDraft({ path, connection: id, label: path ? `${path}/ · ${connName(id)}` : connName(id) });
}
function priceFile(file) {
  return showPriceDraft({ version: file.version, label: `${file.path} · version ${file.version}` });
}
const fileMenu = $('#file-menu');
const menuPrice = $('#menu-price'), menuOpen = $('#menu-open');
let fileMenuTrigger;
fileMenu.addEventListener('beforetoggle', event => {
  if (event.newState !== 'closed') return;
  fileMenuTrigger?.setAttribute('aria-expanded', 'false');
  fileMenuTrigger = undefined;
  menuPrice.onclick = menuOpen.onclick = null;
});
fileMenu.onkeydown = event => {
  if (event.key === 'Escape' || event.key === 'Tab') {
    if (event.key === 'Escape') event.preventDefault();
    closeFileMenu();
  } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
    event.preventDefault();
    const target = event.key === 'Home' ? menuPrice : event.key === 'End' ? menuOpen
      : document.activeElement === menuPrice ? menuOpen : menuPrice;
    target.focus();
  }
};
function closeFileMenu() {
  if (!fileMenuTrigger) return;
  const trigger = fileMenuTrigger;
  fileMenu.hidePopover();
  trigger.focus({ preventScroll: true });
}
function positionFileMenu(pointer) {
  if (!fileMenuTrigger) return;
  const anchor = fileMenuTrigger.getBoundingClientRect();
  if (anchor.bottom <= 0 || anchor.top >= innerHeight) { closeFileMenu(); return; }
  const { width, height } = fileMenu.getBoundingClientRect();
  const x = pointer?.x ?? anchor.right - width;
  const y = pointer?.y ?? anchor.bottom + 4;
  const top = y + height <= innerHeight - 8 ? y : (pointer?.y ?? anchor.top) - height - 4;
  fileMenu.style.left = Math.max(8, Math.min(x, innerWidth - width - 8)) + 'px';
  fileMenu.style.top = Math.max(8, top) + 'px';
}
window.addEventListener('resize', () => positionFileMenu());
document.addEventListener('scroll', () => positionFileMenu(), true);
function rowActions(name) {
  return `<td class="row-action"><button type="button" class="row-menu-trigger" aria-label="Actions for ${esc(name)}" aria-haspopup="menu" aria-expanded="false" aria-controls="file-menu">⋯</button></td>`;
}
function bindRowActions(row, openLabel, open, price) {
  const trigger = row.querySelector('.row-menu-trigger');
  function show(event) {
    event.preventDefault();
    event.stopPropagation();
    if (fileMenuTrigger === trigger && event.type === 'click') { closeFileMenu(); return; }
    if (fileMenuTrigger) fileMenu.hidePopover();
    fileMenuTrigger = trigger;
    trigger.setAttribute('aria-expanded', 'true');
    menuPrice.onclick = () => { closeFileMenu(); price(); };
    menuOpen.textContent = openLabel;
    menuOpen.onclick = () => { closeFileMenu(); open(); };
    const pointer = event.type === 'contextmenu' && (event.clientX || event.clientY)
      ? { x: event.clientX, y: event.clientY } : undefined;
    fileMenu.showPopover({ source: trigger });
    positionFileMenu(pointer);
    menuPrice.focus({ preventScroll: true });
  }
  trigger.onclick = show;
  row.oncontextmenu = show;
  trigger.onkeydown = event => { if (event.key === 'ArrowDown') show(event); };
}
function renderFolders(files) {
  const parts = folderPath ? folderPath.split('/') : [];
  $('#folder-heading').textContent = parts.at(-1) || (connection ? connName(connection) : 'All files');
  $('#folder-caption').textContent = connection ? `Working folder: ${state.folder}/${connection}` : 'Select a file to inspect its rules, origin and history.';
  $('#folder-bar').hidden = !parts.length;
  const trail = $('#folder-trail');
  const names = [connName(connection), ...parts];
  trail.innerHTML = parts.length ? names.map((name, index) => index === parts.length
    ? `<li aria-current="location">${esc(name)}</li>`
    : `<li><button type="button" data-level="${index}">${esc(name)}</button></li>`).join('') : '';
  trail.querySelectorAll('button').forEach(button => {
    button.onclick = () => goToFolder(parts.slice(0, Number(button.dataset.level)).join('/'));
  });
  $('#price-current-folder').hidden = !files.length;
  $('#price-current-folder').onclick = () => priceFolder(connection, folderPath);
}
function renderFiles() {
  const entries = state.files.filter(file => !connection || file.connection === connection);
  while (folderPath && !entries.some(file => file.path.startsWith(folderPath + '/')))
    folderPath = folderPath.split('/').slice(0, -1).join('/');
  const prefix = folderPath ? folderPath + '/' : '';
  const inside = entries.filter(file => file.path.startsWith(prefix));
  const folders = new Map(), visible = [];
  for (const file of inside) {
    const name = file.path.slice(prefix.length);
    const slash = connection ? name.indexOf('/') : -1;
    if (slash < 0) visible.push({ file, name });
    else {
      const child = name.slice(0, slash);
      folders.set(child, (folders.get(child) || 0) + 1);
    }
  }
  renderFolders(inside);
  const filesById = new Map(visible.map(({ file }) => [file.id, file]));
  if (selected) selected = filesById.get(selected.id) || null;
  $('#no-files').hidden = !!inside.length;
  closeFileMenu();
  const list = $('#files'), focused = document.activeElement;
  const focusedRow = focused.closest('#files tr');
  const folderRows = [...folders].sort(([a], [b]) => a.localeCompare(b)).map(([name, count]) =>
    `<tr data-folder="${esc(name)}"><td><button type="button" class="file-name" aria-label="Open ${esc(name)}"><span aria-hidden="true">▸</span> ${esc(name)}</button><small class="folder-count">${counted(count, 'file')}</small></td><td class="detail-column">${esc(connName(connection))}</td><td class="detail-column" colspan="3"></td>${rowActions(name)}</tr>`);
  const fileRows = visible.map(({ file, name }) => {
    const active = selected?.id === file.id;
    const storage = esc(connName(file.connection)), status = esc(file.status);
    const badge = `<span class="badge ${file.restrictions ? '' : 'public'}">${rules(file.restrictions)}</span>`;
    return `<tr data-file="${file.id}" class="${active ? 'selected' : ''}"><td><button type="button" class="file-name" aria-controls="inspector" aria-expanded="${active}"><span aria-hidden="true">▤</span> ${esc(name)}</button><small class="file-summary">${storage} · ${status} · ${bytes(file.size)} ${badge}</small></td><td class="detail-column">${storage}</td><td class="detail-column">${badge}</td><td class="detail-column">${status}</td><td class="detail-column">${bytes(file.size)}</td>${rowActions(name)}</tr>`;
  });
  function restoreRowFocus(row) {
    const key = row.hasAttribute('data-file') ? 'file' : 'folder';
    if (row.dataset[key] !== focusedRow?.dataset[key]) return;
    row.querySelector(focused.classList.contains('row-menu-trigger') ? '.row-menu-trigger' : '.file-name')
      .focus({ preventScroll: true });
  }
  list.innerHTML = folderRows.concat(fileRows).join('');
  list.querySelectorAll('[data-folder]').forEach(row => {
    const path = prefix + row.dataset.folder;
    const storage = connection;
    const open = () => goToFolder(path);
    row.onclick = open;
    bindRowActions(row, 'Open folder', open, () => priceFolder(storage, path));
    restoreRowFocus(row);
  });
  list.querySelectorAll('[data-file]').forEach(row => {
    const file = filesById.get(Number(row.dataset.file));
    const showDetails = () => { selected = file; render(); };
    row.onclick = () => { selected = file.id === selected?.id ? null : file; render(); };
    bindRowActions(row, 'File details', showDetails, () => priceFile(file));
    restoreRowFocus(row);
  });
  inspect();
}
function render() {
  $('#review-onedrive').hidden = !state.oneDriveAvailable;
  const connected = state.connections.length > 0;
  $('#empty').hidden = connected;
  $('#workspace').hidden = !connected;
  $('.toolbar').hidden = !connected;
  $('#online-folder').hidden = !state.explorerAvailable || tab !== 'files';
  $('.sidebar nav').hidden = !connected;
  $('.side-label').hidden = !connected;
  $('#connect').hidden = !connected;
  $('#pause').hidden = !connected;
  $('footer').hidden = !connected;
  $('#upload').disabled = !state.connections.length; $('#examples').disabled = !state.connections.some(c => c.enabled && c.configured);
  $('#heading').textContent = { files: 'Files', activity: 'Activity', storage: 'Storage' }[tab];
  for (const name of ['files', 'activity', 'storage']) {
    const button = $(`#${name}-tab`), active = tab === name;
    button.classList.toggle('active', active);
    if (active) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
    $(`#${name}-view`).hidden = !active;
  }
  $('#connections').innerHTML = state.connections.map(c => `<button class="connection ${connection === c.id ? 'active' : ''}" data-connection="${c.id}">☁ <span>${esc(c.name)}</span>${c.enabled ? '' : 'Ⅱ'}</button>`).join('');
  $('#connections').querySelectorAll('button').forEach(button => button.onclick = () => { connection = Number(button.dataset.connection); tab = 'files'; goToFolder(''); });
  $('#sync-state').textContent = state.pending ? 'Waiting for confirmation' : state.problem ? 'Needs attention' : state.paused ? 'Syncing paused' : state.connections.length ? 'Watching your working folder' : 'Ready to connect';
  $('#pause').textContent = state.paused ? 'Resume syncing' : 'Pause syncing';
  $('#folder-path').textContent = state.folder; $('#file-count').textContent = state.files.length;
  $('#downloaded').textContent = bytes(state.fetched); $('#uploaded').textContent = bytes(state.sent);
  $('#pending').hidden = !state.pending;
  if (state.pending) { $('#pending').innerHTML = `<b>${esc(state.pending.path)}</b> — authorized, awaiting verified storage confirmation. <button id="retry">Retry / reconcile</button>`; $('#retry').onclick = () => run(() => api('retry'), 'Storage confirmation reconciled.'); }
  renderFiles();
  $('#activity').innerHTML = [...state.activity].reverse().map(item => `<article class="activity-item"><time>${esc(new Date(item.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }))}</time><div><span class="badge ${['denied', 'attention'].includes(item.kind) ? 'warn' : ''}">${esc(item.kind)}</span></div><div><b>${esc(item.path || (item.destination ? connName(item.destination) : 'Workspace'))}</b><p>${esc(reasons[item.detail] || item.detail)}</p>${item.destination ? `<small>Destination: ${esc(connName(item.destination))}</small>` : ''}</div></article>`).join('') || '<p class="muted">Activity appears here as you use Writ.</p>';
  $('#storage-cards').innerHTML = state.connections.map(c => `<article class="storage-card"><h2>☁ ${esc(c.name)} ${c.id === 1 ? '<span class="badge">Workspace catalog</span>' : ''}</h2><p>${esc(c.endpoint)} · ${esc(c.bucket)}</p><div class="columns"><label>Approved to receive<select data-clearance="${c.id}"><option value="0" ${c.clearance === 0 ? 'selected' : ''}>Public files only</option><option value="1" ${c.clearance === 1 ? 'selected' : ''}>Private files</option><option value="3" ${c.clearance === 3 ? 'selected' : ''}>Private + approved region</option></select></label><button data-save="${c.id}">Save approvals</button><button data-toggle="${c.id}">${c.enabled ? 'Disable new transfers' : 'Enable transfers'}</button></div>${!c.configured ? '<p class="form-error">Credentials for this connection are needed on this device.</p><button data-credentials="${c.id}">Add credentials</button>' : ''}</article>`).join('');
  $('#storage-cards').querySelectorAll('[data-credentials]').forEach(b => b.onclick = () => { const c = state.connections.find(c => c.id === Number(b.dataset.credentials)); showConnection(); $('#connection-form [name=id]').value = c.id; $('#connection-form [name=name]').value = c.name; $('#connection-form [name=clearance]').value = c.clearance; });
  $('#storage-cards').querySelectorAll('[data-save]').forEach(b => b.onclick = () => run(() => api('configure', { id: Number(b.dataset.save), clearance: Number($(`[data-clearance="${b.dataset.save}"]`).value), enabled: state.connections.find(c => c.id === Number(b.dataset.save)).enabled }), 'Approvals saved. Existing file restrictions remain attached.'));
  $('#storage-cards').querySelectorAll('[data-toggle]').forEach(b => b.onclick = () => { const c = state.connections.find(c => c.id === Number(b.dataset.toggle)); run(() => api('configure', { id: c.id, clearance: c.clearance, enabled: !c.enabled }), c.enabled ? 'New managed transfers are disabled.' : 'Transfers enabled.'); });
}
function inspect() {
  $('#inspector').hidden = !selected; if (!selected) return;
  const f = selected, history = state.history.filter(h => h.id === f.id).reverse();
  $('#inspector').innerHTML = `<div class="eyebrow">FILE DETAILS</div><h2>${esc(f.path.split('/').pop())}</h2><p>${esc(connName(f.connection))} · version ${f.version} · ${bytes(f.size)}</p><button id="keep" class="primary">Open in desktop app ↗</button><button id="keep-local">Keep offline</button><button id="copy">Copy to storage…</button><button id="set-price">Set price…</button><button id="set-folder-price">Set folder price…</button><h3>Rules attached</h3><span class="badge">${rules(f.restrictions)}</span><p>A copy keeps its original restrictions. A public destination must be approved for every restriction before any contents are sent.</p><select id="tighten"><option value="1">Add private restriction</option><option value="2">Add approved-region restriction</option><option value="3">Add both restrictions</option></select><button id="apply-rule">Add restriction</button><h3>Original sources</h3><div id="origins">Loading provenance…</div><h3>Verified content</h3><small>SHA-256 ${esc(f.digest)}</small><h3>Version history</h3>${history.map(h => `<div class="history-item"><b>Version ${h.version}</b> <small>${esc(h.kind)} · ${rules(h.restrictions)}</small><br><button data-history="${h.version}">Open separate copy</button>${h.version !== f.version ? `<button data-restore="${h.version}">Restore bytes</button>` : '<span class="badge">Current</span>'}</div>`).join('')}`;
  $('#keep').onclick = () => run(() => api('keep', { version: f.version, open: true }), 'Opened from your working folder. Save normally to sync edits.');
  $('#keep-local').onclick = () => run(() => api('keep', { version: f.version }), 'File is available in your working folder.');
  $('#copy').onclick = () => {
    $('#copy-destination').innerHTML = options(state.connections.filter(c => c.configured), f.connection);
    $('#copy-form [name=path]').value = f.path.replace(/(\.[^/.]+)?$/, '-copy$1');
    $('#copy-explanation').textContent = `${f.path} carries ${rules(f.restrictions).toLowerCase()} restrictions. Writ checks the destination before uploading and preserves its origin on the copy.`;
    $('#copy-form .form-error').textContent = ''; $('#copy-dialog').showModal();
  };
  $('#set-price').onclick = () => priceFile(f);
  const parentFolder = f.path.split('/').slice(0, -1).join('/');
  const folderAction = $('#set-folder-price');
  folderAction.hidden = !!folderPath;
  folderAction.textContent = parentFolder ? 'Set folder price…' : 'Set storage price…';
  folderAction.onclick = () => priceFolder(f.connection, parentFolder);
  $('#apply-rule').onclick = () => run(() => api('transfer', { connection: f.connection, path: f.path, source: f.version, expected: f.version, extra: Number($('#tighten').value), kind: 'restrict' }), 'Restriction added to the current version and retained in future copies.');
  $('#inspector').querySelectorAll('[data-history]').forEach(b => b.onclick = () => run(() => api('history', { version: Number(b.dataset.history) }), 'Historical bytes opened separately; current file retained.'));
  $('#inspector').querySelectorAll('[data-restore]').forEach(b => b.onclick = () => run(() => api('transfer', { connection: f.connection, path: f.path, source: Number(b.dataset.restore), expected: f.version, extra: 0, kind: 'restore' }), 'Historical bytes restored with all current restrictions retained.'));
  fetch('/api/provenance?version=' + f.version).then(r => r.json()).then(result => {
    if (selected?.version !== f.version) return;
    const origins = [...new Set(result.origins.trim().split('\n').filter(Boolean))];
    $('#origins').innerHTML = origins.map(line => { const [id, version, mask] = line.split(':'); const source = state.history.find(h => h.id === Number(id) - 100000 && h.version === Number(version)); return `<div class="origin">${source ? esc(source.path) + '<br>' + esc(connName(source.connection)) : 'Origin ' + esc(id)} · version ${esc(version)}<br><span class="muted">${rules(Number(mask))}</span></div>`; }).join('');
  }).catch(() => { if ($('#origins')) $('#origins').textContent = 'Provenance is temporarily unavailable.'; });
}
let pricedTarget;
function renderPriceFormat(form) {
  const format = form.elements.mode.value;
  $('#price-label').textContent = {
    fixed: 'Price (USDC)', offers: 'Minimum price (USDC)', auction: 'Reserve price (USDC)'
  }[format];
  $('#auction-duration').hidden = format !== 'auction';
}
$('#price-form [name="mode"]').onchange = event => renderPriceFormat(event.currentTarget.form);
async function showPriceDraft(target) {
  pricedTarget = target;
  const folder = target.path !== undefined;
  const endpoint = folder ? 'folder-price-draft' : 'price-draft';
  const parameters = new URLSearchParams(folder ? { connection: target.connection, path: target.path } : { version: target.version });
  const members = $('#price-members');
  const dialog = $('#price-dialog'), form = $('#price-form'), field = form.elements.price;
  const button = form.querySelector('button[type="submit"]'), error = form.querySelector('.form-error');
  const current = () => dialog.open && pricedTarget === target;
  $('#price-file').textContent = target.label;
  members.hidden = true;
  members.open = false;
  field.value = '';
  field.disabled = true;
  form.elements.mode.value = 'fixed';
  form.elements.mode.disabled = true;
  form.elements.hours.value = '24';
  renderPriceFormat(form);
  button.disabled = true;
  error.textContent = '';
  dialog.showModal();
  try {
    const response = await fetch('/api/' + endpoint + '?' + parameters);
    const saved = await response.json();
    if (!current()) return;
    if (!response.ok) throw Error(reasons[saved.code] || saved.error);
    field.value = saved.cents ? (Number(saved.cents) / 100).toFixed(2) : '';
    form.elements.mode.value = saved.mode;
    form.elements.hours.value = saved.hours ?? '24';
    renderPriceFormat(form);
    if (folder) {
      target.snapshot = saved.snapshot;
      members.querySelector('summary').textContent = `${counted(saved.members.length, 'file')} in this snapshot`;
      members.querySelector('ul').replaceChildren(...saved.members.map(member => {
        const row = document.createElement('li');
        row.textContent = `${member.path} · version ${member.version}`;
        return row;
      }));
      members.hidden = false;
    }
    field.disabled = false;
    form.elements.mode.disabled = false;
    button.disabled = false;
    field.focus();
  } catch (problem) {
    if (current()) error.textContent = problem.message;
  }
}
$('#price-dialog').addEventListener('close', () => { pricedTarget = undefined; });
$('#price-form').onsubmit = async event => {
  event.preventDefault();
  const form = event.currentTarget, target = pricedTarget;
  if (!target) return;
  const folder = target.path !== undefined;
  const button = form.querySelector('button[type="submit"]'), error = form.querySelector('.form-error');
  button.disabled = true;
  error.textContent = '';
  try {
    const scope = folder ? { connection: target.connection, path: target.path, snapshot: target.snapshot } : { version: target.version };
    const mode = form.elements.mode.value, hours = mode === 'auction' ? form.elements.hours.value : '0';
    await api(folder ? 'folder-price-draft' : 'price-draft', { ...scope, mode, hours, price: form.elements.price.value.trim() });
    if (pricedTarget === target) {
      $('#price-dialog').close();
      notice(folder ? 'Price draft saved for this folder snapshot.' : `Price draft saved for version ${target.version}.`, true);
    }
  } catch (problem) {
    if (pricedTarget === target) error.textContent = problem.message;
  } finally {
    if (pricedTarget === target) button.disabled = false;
  }
};

function showConnection() {
  $('#connection-form').reset(); $('#connection-form [name=id]').value = '';
  for (const name of ['name', 'endpoint', 'bucket', 'region']) if (setup.has(name)) $('#connection-form').elements[name].value = setup.get(name);
  $('#connection-form .form-error').textContent = ''; $('#connection-dialog').showModal();
}
for (const id of ['connect', 'first-connect']) $('#' + id).onclick = showConnection;
document.querySelectorAll('[data-close]').forEach(b => b.onclick = () => b.closest('dialog').close());
$('#connection-form').onsubmit = async event => {
  event.preventDefault(); const form = event.currentTarget, button = form.querySelector('[type=submit]'); button.disabled = true;
  const input = Object.fromEntries(new FormData(form)); input.clearance = Number(input.clearance); if (input.id) input.id = Number(input.id); else delete input.id;
  try { connection = await api('connect', input); folderPath = ''; selected = null; tab = 'files'; form.reset(); $('#connection-dialog').close(); notice('Connected. Conditional storage writes verified.', true); await refresh(); }
  catch (error) { form.querySelector('.form-error').textContent = error.message; }
  finally { button.disabled = false; }
};
$('#copy-form').onsubmit = async event => {
  event.preventDefault(); const form = event.currentTarget, button = form.querySelector('[type=submit]'); button.disabled = true;
  try { await api('transfer', { connection: Number(form.elements.connection.value), path: form.elements.path.value, source: selected.version, expected: 0, extra: 0, kind: 'copy' }); $('#copy-dialog').close(); notice('Copy confirmed. Original restrictions and provenance were preserved.', true); await refresh(); }
  catch (error) { form.querySelector('.form-error').textContent = error.message; await refresh(); }
  finally { button.disabled = false; }
};
$('#files-tab').onclick = () => { connection = 0; tab = 'files'; goToFolder(''); }; $('#activity-tab').onclick = () => switchTab('activity'); $('#storage-tab').onclick = () => switchTab('storage');
$('#open-folder').onclick = () => run(() => api('open-folder'));
$('#online-folder').onclick = () => run(() => api('online-folder'),
  'Opened the online preview in Explorer. To edit and sync a file, use Open in desktop app.');
$('#recovery').onclick = () => run(() => api('open-folder', { recovery: true }));
$('#refresh').onclick = () => run(async () => {
  const result = await api('refresh');
  notice(result.onlineUpdated ? 'Workspace refreshed. Browse online files to open the updated view.' : 'Workspace refreshed.', true);
});
$('#pause').onclick = () => run(() => api('pause', { paused: !state.paused }));
$('#quit').onclick = async () => {
  const button = $('#quit');
  button.disabled = true;
  try {
    await api('quit');
    notice('Writ is closing. Your downloaded files and recovery copies stay on this device.', true);
  } catch (error) {
    button.disabled = false;
    notice(error.message);
  }
};
$('#upload').onclick = () => $('#file-picker').click();
$('#file-picker').onchange = event => run(async () => {
  const destination = state.connections.find(c => c.id === connection) || state.connections.find(c => c.enabled && c.configured);
  if (!destination) throw Error('Choose a connected storage destination.');
  const prefix = folderPath ? folderPath + '/' : '';
  for (const file of event.target.files) {
    if (file.size > 67108864) throw Error('The current desktop preview supports files up to 64 MiB.');
    await api('upload', {}, { bytes: await file.arrayBuffer(), headers: { 'Content-Type': 'application/octet-stream', 'X-Writ-File': JSON.stringify({ connection: destination.id, path: prefix + file.name, extra: destination.clearance, expected: 0 }) } });
  }
  event.target.value = '';
}, 'Files uploaded and verified. Select one to inspect its rules.');
$('#examples').onclick = () => run(() => api('examples', { connection: connection || state.connections.find(c => c.enabled && c.configured)?.id }), 'Sample files are ready in Examples.');
$('#browse').onclick = () => { $('#import-storage').innerHTML = options(state.connections.filter(c => c.configured), connection); $('#import-results').textContent = ''; $('#import-dialog .form-error').textContent = ''; $('#import-dialog').showModal(); };
$('#import-list').onsubmit = async event => {
  event.preventDefault(); const id = Number($('#import-storage').value), prefix = $('#import-prefix').value;
  try {
    const result = await api('list-existing', { connection: id, prefix });
    $('#import-results').innerHTML = result.items.map((item, index) => `<div class="object-row"><span>${esc(item.key)}<br><small>${bytes(item.size)}</small></span><button data-import="${index}">Import</button></div>`).join('') + (result.continuation ? '<p class="muted">Showing the first 500 objects. Narrow the prefix to find more.</p>' : '');
    $('#import-results').querySelectorAll('[data-import]').forEach(b => b.onclick = async () => {
      b.disabled = true; const item = result.items[Number(b.dataset.import)];
      try { await api('import', { connection: id, key: item.key, etag: item.etag, path: item.key, extra: state.connections.find(c => c.id === id).clearance }); b.textContent = 'Imported'; await refresh(); }
      catch (error) { $('#import-dialog .form-error').textContent = error.message; b.disabled = false; }
    });
  } catch (error) { $('#import-dialog .form-error').textContent = error.message; }
};
const oneDriveDialog = $('#onedrive-dialog');
let oneDriveRequest, localFoldersRequest;
const reviewFolders = { desktop: 'Desktop', documents: 'Documents', pictures: 'Pictures' };
const counted = (number, noun) => `${number.toLocaleString()} ${noun}${number === 1 ? '' : 's'}`;
let reviewLocations;
let comparisonKey, comparisonCopies = [], cloudFolders, cloudFolderRequest;
let recoveryListVersion = 0;
function showComparisonCopies(copies) {
  comparisonCopies = copies;
  const picker = $('#onedrive-compare-copy');
  const previous = picker.value;
  const format = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  const available = copies.filter(copy => reviewLocations?.[copy.folder]);
  picker.replaceChildren(new Option('Choose a copy', ''), ...available.map(copy =>
    new Option(`${reviewFolders[copy.folder]} · ${format.format(new Date(copy.created))}`, copy.name)));
  if (available.some(copy => copy.name === previous)) picker.value = previous;
  $('#onedrive-comparison').hidden = !comparisonKey || !available.length;
  $('#onedrive-comparison-needed').hidden = !comparisonKey || !reviewLocations || !!available.length;
}
async function showRecoveryCopies(signal) {
  const version = ++recoveryListVersion;
  const group = $('#onedrive-recovery'), status = $('#onedrive-recovery-status');
  try {
    const response = await fetch('/api/recovery-copies', { signal });
    if (!response.ok) throw Error();
    const { copies } = await response.json();
    if (signal.aborted || version !== recoveryListVersion) return;
    const format = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
    $('#onedrive-recovery-list').replaceChildren(...copies.map(copy => {
      const row = document.createElement('li'), label = document.createElement('span');
      const actions = document.createElement('div'), button = document.createElement('button'), compare = document.createElement('button');
      const comparison = document.createElement('p');
      const restore = document.createElement('button'), restoreForm = document.createElement('form');
      const name = reviewFolders[copy.folder], date = format.format(new Date(copy.created));
      label.textContent = `${name} · ${date}`;
      button.type = 'button';
      button.textContent = 'Open ↗';
      button.setAttribute('aria-label', `Open ${name} recovery copy, ${date}`);
      button.onclick = () => openRecovery('open-recovery-copy', { name: copy.name }, status);
      compare.type = 'button';
      compare.textContent = 'Check changes';
      compare.setAttribute('aria-label', `Check changes since the ${name} recovery copy, ${date}`);
      compare.onclick = () => checkRecovery(copy, name, compare, comparison, signal);
      comparison.className = 'recovery-comparison';
      comparison.setAttribute('role', 'status');
      comparison.hidden = true;
      restore.type = 'button';
      restore.textContent = 'Restore a file';
      restore.setAttribute('aria-label', `Restore a file from the ${name} recovery copy, ${date}`);
      restore.setAttribute('aria-expanded', 'false');
      restore.setAttribute('aria-controls', `restore-${copy.name}`);
      restore.onclick = () => showRestoreForm(copy, name, restoreForm, restore, comparison, signal);
      restoreForm.className = 'recovery-restore';
      restoreForm.id = `restore-${copy.name}`;
      restoreForm.hidden = true;
      actions.className = 'recovery-controls';
      actions.append(compare, restore, button);
      row.append(label, actions, comparison, restoreForm);
      return row;
    }));
    group.hidden = copies.length === 0;
    status.hidden = true;
    showComparisonCopies(copies);
  } catch {
    if (signal.aborted || version !== recoveryListVersion) return;
    group.hidden = false;
    showComparisonCopies([]);
    status.hidden = false;
    status.textContent = 'Writ couldn’t list the recovery copies. Open the Recovery folder to look for them.';
  }
}
async function showRestoreForm(copy, name, form, toggle, status, signal) {
  if (!form.hidden) {
    form.hidden = true;
    toggle.setAttribute('aria-expanded', 'false');
    return;
  }
  const expectedPath = reviewLocations[copy.folder];
  if (!expectedPath) {
    status.hidden = false;
    status.textContent = 'The current Windows folder location is unavailable.';
    return;
  }
  toggle.disabled = true;
  try {
    const { files, inventory } = await api('recovery-files', { name: copy.name, folder: copy.folder }, { signal });
    if (signal.aborted) return;
    if (!files.length) throw Error('This recovery copy has no files.');
    form.innerHTML = '<label>Saved file<select required></select></label><p></p><button type="submit">Restore missing file</button>';
    const picker = form.querySelector('select'), note = form.querySelector('p'), submit = form.querySelector('button');
    picker.replaceChildren(new Option('Choose a file', ''), ...files.map(path => new Option(path, path)));
    note.textContent = `Restore to ${name}. Existing files stay in place.`;
    form.onsubmit = async event => {
      event.preventDefault();
      submit.disabled = true;
      status.hidden = false;
      status.textContent = 'Restoring the selected file…';
      try {
        await api('restore-recovery-file', { name: copy.name, folder: copy.folder,
          expectedPath, inventory, member: picker.value }, { signal });
        if (signal.aborted) return;
        form.hidden = true;
        toggle.setAttribute('aria-expanded', 'false');
        status.textContent = `Restored ${picker.value} to ${name}.`;
        toggle.focus();
      } catch (error) {
        if (!signal.aborted) status.textContent = error.message;
      } finally { submit.disabled = false; }
    };
    form.hidden = false;
    toggle.setAttribute('aria-expanded', 'true');
    picker.focus();
  } catch (error) {
    if (!signal.aborted) { status.hidden = false; status.textContent = error.message; }
  } finally { toggle.disabled = false; }
}
async function checkRecovery(copy, name, button, status, signal) {
  const expectedPath = reviewLocations[copy.folder];
  status.hidden = false;
  if (!expectedPath) {
    status.textContent = 'The current Windows folder location is unavailable.';
    return;
  }
  button.disabled = true;
  status.textContent = `Checking this copy against ${name}…`;
  try {
    const { comparison, added, missing, modified } = await api('compare-recovery-copy',
      { name: copy.name, folder: copy.folder, expectedPath }, { signal });
    if (signal.aborted) return;
    if (comparison === 'match') {
      status.textContent = `This copy matches the current ${name} folder.`;
    } else {
      const changes = [[added, 'added'], [missing, 'missing'], [modified, 'changed']]
        .filter(([count]) => count > 0).map(([count, label]) => `${count} ${label}`).join(', ');
      const detail = changes ? ` (${changes})` : '';
      const difference = comparison === 'changed' ? 'This copy is out of date' : 'The recovery copy was changed';
      status.textContent = `${difference}${detail}. Create a new recovery copy.`;
    }
  } catch (error) {
    if (!signal.aborted) status.textContent = error.message;
  } finally {
    button.disabled = false;
  }
}
async function openRecovery(action, input, status) {
  try { await api(action, input); status.hidden = true; }
  catch (error) { status.textContent = error.message; status.hidden = false; }
}
$('#onedrive-open-recovery').onclick = () => openRecovery('open-folder', { recovery: true }, $('#onedrive-recovery-status'));
async function showWindowsFolders(signal) {
  const list = $('#onedrive-local'), status = $('#onedrive-local-status');
  list.hidden = true;
  status.textContent = 'Reading Windows folder locations…';
  status.hidden = false;
  try {
    const response = await fetch('/api/windows-folder-locations', { signal });
    if (!response.ok) throw Error();
    const locations = await response.json();
    if (signal.aborted) return;
    reviewLocations = locations;
    showComparisonCopies(comparisonCopies);
    list.replaceChildren(...Object.entries(reviewFolders)
      .flatMap(([key, label]) => {
        const name = document.createElement('dt'), path = document.createElement('dd');
        name.textContent = label;
        const location = document.createElement('span');
        location.textContent = locations[key] || 'Location unavailable';
        const result = document.createElement('small');
        result.dataset.folderCheck = key;
        result.hidden = true;
        path.append(location, result);
        return [name, path];
      }));
    status.hidden = true;
    list.hidden = false;
    $('#onedrive-check-local').hidden = !state.explorerAvailable;
    const chooser = $('#onedrive-copy-folder');
    chooser.replaceChildren(new Option('Choose a folder', '', true, true));
    for (const [key, label] of Object.entries(reviewFolders)) {
      const option = new Option(label, key);
      option.disabled = !locations[key];
      chooser.append(option);
    }
    $('#onedrive-copy-form').hidden = !state.explorerAvailable;
  } catch {
    if (!signal.aborted) status.textContent = 'Windows didn’t return the folder locations. Reopen the review to try again.';
  }
}
function reviewOneDrive() {
  if (oneDriveDialog.open) return;
  reviewLocations = {};
  const signIn = $('#onedrive-sign-in');
  signIn.hidden = !state.oneDriveReady;
  signIn.textContent = 'Sign in with Microsoft';
  signIn.classList.add('primary');
  $('#onedrive-unavailable').hidden = state.oneDriveReady;
  $('#onedrive-results').hidden = true;
  $('#onedrive-status').hidden = true;
  $('#onedrive-check-local').hidden = true;
  $('#onedrive-check-local').disabled = false;
  $('#onedrive-check-status').hidden = true;
  $('#onedrive-copy-form').hidden = true;
  $('#onedrive-copy-status').hidden = true;
  $('#onedrive-recovery').hidden = true;
  $('#onedrive-recovery-list').replaceChildren();
  $('#onedrive-copy-form button[type="submit"]').disabled = false;
  $('#onedrive-folders').replaceChildren();
  $('#onedrive-error').textContent = '';
  oneDriveDialog.showModal();
  localFoldersRequest = new AbortController();
  showWindowsFolders(localFoldersRequest.signal);
  showRecoveryCopies(localFoldersRequest.signal);
}
$('#review-onedrive').onclick = reviewOneDrive;
function windowsProviderLabel(provider) {
  if (provider?.registration === 'none') return 'No Cloud Files provider found';
  if (provider?.registration !== 'registered') return 'Sync provider unavailable';
  const status = {
    0: 'disconnected', 1: 'idle', 2: 'listing files', 4: 'reading metadata', 8: 'fetching content',
    16: 'syncing changes', 64: 'offline', 0xc0000001: 'stopped', 0xc0000002: 'reported an error'
  }[provider.status];
  const name = provider.name || 'Registered Cloud Files provider';
  return status ? `${name} (${status})` : name;
}
$('#onedrive-check-local').onclick = async event => {
  const button = event.currentTarget, status = $('#onedrive-check-status');
  const signal = localFoldersRequest.signal;
  button.disabled = true;
  status.hidden = false;
  status.textContent = 'Checking sync providers and folder metadata…';
  try {
    const scans = await api('inspect-windows-folders', {}, { signal });
    if (signal.aborted) return;
    for (const row of document.querySelectorAll('[data-folder-check]')) {
      const scan = scans[row.dataset.folderCheck];
      const info = scan.summary;
      reviewLocations[row.dataset.folderCheck] = scan.folder;
      for (const option of $('#onedrive-copy-folder').options)
        if (option.value === row.dataset.folderCheck) option.disabled = !scan.folder;
      row.previousElementSibling.textContent = scan.folder || 'Location unavailable';
      const parts = [windowsProviderLabel(scan.provider)];
      if (info) parts.push(counted(info.files, 'file'), counted(info.directories, 'folder'));
      else parts.push('Top-level files unavailable');
      if (info?.partial) parts.push(`${info.partial.toLocaleString()} online or incomplete`);
      if (info?.notInSync) parts.push(`${info.notInSync.toLocaleString()} not marked in sync`);
      if (info?.links) parts.push(`${info.links.toLocaleString()} links or unknown entries skipped`);
      if (info && !info.complete) parts.push('scan limit reached');
      row.textContent = parts.join(' · ');
      row.hidden = false;
    }
    status.textContent = 'Windows reported these providers and top-level file attributes. Sync may still be pending.';
  } catch {
    if (!signal.aborted) status.textContent = 'Writ couldn’t check these folders. Try again.';
  } finally {
    if (!signal.aborted) button.disabled = false;
  }
};
$('#onedrive-copy-form').onsubmit = async event => {
  event.preventDefault();
  const form = event.currentTarget, button = form.querySelector('button[type="submit"]');
  const signal = localFoldersRequest.signal;
  const folder = $('#onedrive-copy-folder').value;
  const status = $('#onedrive-copy-status');
  button.disabled = true;
  status.hidden = false;
  status.textContent = `Creating a recovery copy of ${reviewFolders[folder]}…`;
  try {
    await api('create-recovery-copy', { folder, expectedPath: reviewLocations[folder] }, { signal });
    if (signal.aborted) return;
    status.textContent = `${reviewFolders[folder]} recovery copy verified and saved.`;
    await showRecoveryCopies(signal);
  } catch (error) {
    if (!signal.aborted) status.textContent = error.message;
  } finally {
    if (!signal.aborted) button.disabled = false;
  }
};
oneDriveDialog.addEventListener('close', () => {
  oneDriveRequest?.abort();
  oneDriveRequest = undefined;
  cloudFolderRequest?.abort();
  cloudFolderRequest = undefined;
  cloudFolders = undefined;
  if (comparisonKey) void api('onedrive-review-close', { comparisonKey }).catch(() => {});
  comparisonKey = undefined;
  comparisonCopies = [];
  reviewLocations = undefined;
  localFoldersRequest?.abort();
  $('#onedrive-local').replaceChildren();
  $('#onedrive-sign-in').disabled = false;
  $('#onedrive-folders').replaceChildren();
  $('#onedrive-account').textContent = '';
  $('#onedrive-top-files summary').textContent = '';
  $('#onedrive-top-files ul').replaceChildren();
  $('#onedrive-status').textContent = '';
  $('#onedrive-comparison').hidden = true;
  for (const control of $('#onedrive-comparison').elements) control.disabled = false;
  $('#onedrive-compare-copy').replaceChildren();
  showCloudFolders(undefined);
  $('#onedrive-compare-status').textContent = '';
});
function renderOneDriveFolder(folder) {
  const item = document.createElement('li'), details = document.createElement('details');
  const summary = document.createElement('summary'), count = document.createElement('span');
  count.textContent = `${folder.count.toLocaleString()} ${folder.count === 1 ? 'item' : 'items'}`;
  summary.append(folder.name, count);
  details.append(summary);
  if (folder.entries.length) {
    const entries = document.createElement('ul');
    for (const entry of folder.entries) {
      const row = document.createElement('li');
      row.textContent = entry.folder ? entry.name + '/' : entry.name;
      entries.append(row);
    }
    details.append(entries);
  }
  if (folder.entries.length < folder.count || !folder.count) {
    const hint = document.createElement('p');
    hint.textContent = folder.count ? `Showing the first ${folder.entries.length} items.` : 'This folder is empty.';
    details.append(hint);
  }
  item.append(details);
  return item;
}
function showOneDriveInventory(inventory) {
  const account = $('#onedrive-account');
  const drive = { personal: 'Personal OneDrive', business: 'Work or school OneDrive', documentLibrary: 'Document library' };
  const type = Object.hasOwn(drive, inventory.driveType) ? drive[inventory.driveType] : '';
  account.textContent = [inventory.ownerName, type].filter(Boolean).join(' · ');
  account.hidden = !account.textContent;
  const root = $('#onedrive-top-files'), files = inventory.topFiles;
  root.hidden = !files.count;
  root.open = false;
  root.querySelector('summary').textContent = `${counted(files.count, 'file')} at the top level`;
  root.querySelector('ul').replaceChildren(...files.entries.map(name => {
    const entry = document.createElement('li');
    entry.textContent = name;
    return entry;
  }));
  const limit = root.querySelector('p');
  limit.hidden = files.entries.length === files.count;
  limit.textContent = `Showing the first ${files.entries.length} files.`;
  $('#onedrive-folders').replaceChildren(...inventory.topFolders.map(renderOneDriveFolder));
  $('#onedrive-no-folders').hidden = inventory.topFolders.length > 0;
  $('#onedrive-more').hidden = !inventory.moreFolders;
  comparisonKey = inventory.comparisonKey;
  showCloudFolders(inventory.folderOptions);
  $('#onedrive-compare-status').hidden = true;
  showComparisonCopies(comparisonCopies);
  $('#onedrive-results').hidden = false;
}
const compareForm = $('#onedrive-comparison');
const cloudPicker = $('#onedrive-compare-cloud');
const browseInside = $('#onedrive-compare-open'), browseParent = $('#onedrive-compare-parent');
const browsePrev = $('#onedrive-compare-prev'), browseNext = $('#onedrive-compare-next');
function syncCloudBrowseButton() {
  const selection = cloudFolders?.choices.find(choice => String(choice.folder) === cloudPicker.value);
  browseInside.hidden = !selection?.hasFolders;
  const path = $('#onedrive-compare-path');
  const parts = selection ? [...cloudFolders.path, selection.name] : cloudFolders?.path;
  path.textContent = parts?.length > 1 ? parts.join(' / ') : '';
  path.hidden = !path.textContent;
}
function showCloudFolders(folders) {
  cloudFolders = folders;
  const current = folders?.parent != null;
  cloudPicker.replaceChildren(...(folders ? [
    current ? new Option('Use this folder', String(folders.folder)) : new Option('Choose a folder', ''),
    ...folders.choices.map(choice => new Option(choice.name, String(choice.folder)))
  ] : []));
  browseParent.hidden = !current;
  browsePrev.hidden = folders?.previous == null;
  browseNext.hidden = folders?.next == null;
  syncCloudBrowseButton();
}
async function browseCloudFolders(cloud, offset = 0) {
  if (!comparisonKey || cloudFolderRequest || oneDriveRequest) return;
  const controller = new AbortController();
  cloudFolderRequest = controller;
  const controls = [...compareForm.elements, $('#onedrive-sign-in')];
  const status = $('#onedrive-compare-status');
  controls.forEach(control => { control.disabled = true; });
  status.hidden = false;
  status.textContent = 'Opening the selected folder…';
  try {
    const folders = await api('onedrive-folder-options', { comparisonKey, cloud, offset }, { signal: controller.signal });
    if (controller.signal.aborted) return;
    showCloudFolders(folders);
    status.hidden = true;
  } catch (error) {
    if (!controller.signal.aborted) status.textContent = error.message;
  } finally {
    if (cloudFolderRequest === controller) {
      cloudFolderRequest = undefined;
      controls.forEach(control => { control.disabled = false; });
      cloudPicker.focus();
    }
  }
}
browseInside.onclick = () => browseCloudFolders(Number(cloudPicker.value));
browseParent.onclick = () => browseCloudFolders(cloudFolders.parent);
browsePrev.onclick = () => browseCloudFolders(cloudFolders.folder, cloudFolders.previous);
browseNext.onclick = () => browseCloudFolders(cloudFolders.folder, cloudFolders.next);
cloudPicker.onchange = syncCloudBrowseButton;
compareForm.onchange = () => { $('#onedrive-compare-status').hidden = true; };
compareForm.onsubmit = async event => {
  event.preventDefault();
  if (oneDriveRequest || cloudFolderRequest) return;
  const copyPicker = $('#onedrive-compare-copy');
  const copy = comparisonCopies.find(item => item.name === copyPicker.value);
  if (!comparisonKey || !copy || !reviewLocations?.[copy.folder] || cloudPicker.value === '') return;
  const input = { name: copy.name, folder: copy.folder, expectedPath: reviewLocations[copy.folder],
    comparisonKey, cloud: Number(cloudPicker.value) };
  const controller = new AbortController();
  oneDriveRequest = controller;
  const status = $('#onedrive-compare-status');
  const controls = [...compareForm.elements, $('#onedrive-sign-in')];
  controls.forEach(control => { control.disabled = true; });
  status.hidden = false;
  status.textContent = 'Checking both folders and reading matching file paths…';
  try {
    const result = await api('onedrive-compare', input, { signal: controller.signal });
    if (controller.signal.aborted) return;
    status.textContent = result.changed + result.onlyOnPc + result.onlyInOneDrive === 0
      ? `These folders match. ${counted(result.matching, 'item')} checked.`
      : `${result.matching} matching · ${result.changed} different · ${result.onlyOnPc} only on this PC · ${result.onlyInOneDrive} only in OneDrive`;
  } catch (error) {
    if (!controller.signal.aborted) status.textContent = error.message;
  } finally {
    if (oneDriveRequest === controller) {
      controls.forEach(control => { control.disabled = false; });
      oneDriveRequest = undefined;
    }
  }
};
$('#onedrive-sign-in').onclick = async event => {
  const button = event.currentTarget, status = $('#onedrive-status');
  const controller = new AbortController();
  oneDriveRequest = controller;
  button.disabled = true;
  status.hidden = false;
  status.textContent = 'Finish signing in on the Microsoft page, then return here.';
  $('#onedrive-results').hidden = true;
  comparisonKey = undefined;
  $('#onedrive-error').textContent = '';
  try {
    const inventory = await api('onedrive-review', {}, { signal: controller.signal });
    if (controller.signal.aborted) return;
    status.textContent = `${counted(inventory.files, 'file')} and ${counted(inventory.folders, 'folder')} found in the inventory.`;
    showOneDriveInventory(inventory);
    button.textContent = 'Choose a Microsoft account';
    button.classList.remove('primary');
  } catch (error) {
    if (!controller.signal.aborted) {
      status.hidden = true;
      $('#onedrive-error').textContent = error.message;
    }
  } finally {
    if (oneDriveRequest === controller) {
      oneDriveRequest = undefined;
      button.disabled = false;
    }
  }
};
try {
  const token = new URLSearchParams(location.hash.slice(1)).get('token');
  if (token) { await api('session', { token }); history.replaceState(null, '', '/'); }
  await refresh();
  if (setup.has('onedrive') && state.oneDriveAvailable) reviewOneDrive();
  else if (setup.has('connect') && !state.connections.length) showConnection();
  setInterval(() => { if (!busy && !document.querySelector('dialog[open]') && !document.activeElement.matches('input, select, textarea')) refresh().catch(() => {}); }, 5000);
} catch (error) { notice(error.message); }
