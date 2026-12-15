'use strict';

// All rows are already scoped by the monitor. Only display data and requests
// live in this tab. No client-computed price, balance or eligibility is trusted.
const $ = id => document.getElementById(id);
const form = $('form'), dialog = $('dialog'), detail = $('detail'), confirmButton = $('confirm');
const topics = ['Environment', 'Mobility', 'Markets', 'Community', 'Other'];
const pages = {
  market: ['Data market', 'Buy a file, collect a free sample or follow a live feed.'],
  bounties: ['Bounties', 'Request a file or observation. Choose one reply to pay from your reserved credits.'],
  inbox: ['Inbox', 'Find your purchases and free copies, even after the seller stops sharing.'],
  publishing: ['My listings', 'Manage your Writ Drive files, post updates and see what sold.'],
  activity: ['Activity', 'Every delivery has a receipt. Credits stay in this market and have no cash value.']
};
const problems = {
  INVALID_DATA: 'Add a nonempty observation of up to 4,096 bytes.',
  INVALID_FEED: 'Check the title, description, audience and whole-credit price. This market holds 48 listings.',
  INVALID_MATCH: 'Check the request, current listing and available credits. You can have up to three open bounties.',
  INVALID_CHECKOUT: 'Check the current version, payment method and amount. You can have four open checkouts. Check Activity for an existing one.',
  INVALID_REQUEST: 'Check the fields and try again.',
  INSUFFICIENT_CREDITS: 'Your balance does not cover the full amount. Choose a smaller order.',
  STALE_OFFER: 'This feed changed. Close the dialog and review the latest version.',
  INVALID_FILE: 'Use a nonempty file up to 16 MiB with a simple name. Check for a newer revision in Drive.',
  FILE_UNAVAILABLE: 'This file is unavailable. Check the version, price, balance and access rules. You may already own this revision.',
  BUSY: 'Two file requests are in progress. Please try again in a moment.',
  STALE_REQUEST: 'Your market changed. Check your activity before trying again.',
  ALREADY_COLLECTED: 'You already have this update. Open your inbox to read it.',
  INVALID_ORDER: 'Check the update count, price and existing orders. Cancel a live order before replacing it.',
  INVALID_SOURCE: 'Check the public key and post limit. Disconnect an active source before approving another.',
  SOURCE_ACTIVE: 'Disconnect the current source before posting manually.',
  FULL: 'This local exchange has reached its event limit. Your inbox remains available.',
  DELIVERY_REFUSED: 'Delivery could not be approved. Check the exchange capacity. No credits moved.',
  UNAVAILABLE: 'The exchange is unavailable. Check your activity before retrying.',
  SIGN_IN: 'Your session ended. Ask the operator for a new member link.',
  INVALID_INVITE: 'This link has expired or was already used. Return to the original tab or request a new link.'
};
let tab, board, issuer, demo, portable, device, page, lastText, choice = 'All', pending, submitted = false;
let refreshNumber = 0, noticeTimeout, receiptURL;
const wallets = new Map();
let historyFeed = 0, historyThrough = Infinity;
const readings = new Map();
const encoder = new TextEncoder();

function el(tag, className = '', ...children) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children);
  return node;
}
function icon(id, type = 'icon') {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const use = document.createElementNS(svg.namespaceURI, 'use');
  svg.setAttribute('class', type);
  svg.setAttribute('viewBox', type === 'art' ? '0 0 360 100' : '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  use.setAttribute('href', '#' + id);
  svg.append(use);
  return svg;
}
function button(label, action, style = '', symbol) {
  const b = el('button', style, label);
  b.type = 'button';
  if (symbol) b.prepend(icon(symbol));
  b.addEventListener('click', action);
  return b;
}
function avatar(id) {
  return el('span', 'avatar tone' + id % 4, board.members.get(id).charAt(0).toUpperCase());
}
function number(n) { return n.toLocaleString('en-US'); }
function credits(n) { return number(n) + (n === 1 ? ' credit' : ' credits'); }
function price(n) { return n === 0 ? 'Free' : credits(n); }
function units(cents) { return Math.floor(cents / 100) + '.' + String(cents % 100).padStart(2, '0'); }
function method(channel) { return channel === 'x402' ? 'x402' : channel === 'invoice' ? 'Invoice' : 'x402 or invoice'; }
function amountOf(sale) { return sale.channel ? units(sale.amount) + ' test USD' : price(sale.amount); }
function bytes(n) { return number(n) + (n === 1 ? ' byte' : ' bytes'); }
function fileSize(n) { return n < 1024 ? bytes(n) : n < 1048576 ? (n / 1024).toFixed(1) + ' KiB' : (n / 1048576).toFixed(1) + ' MiB'; }
function timestamp(t) { return new Date(t * 1000).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }); }
function relative(t) {
  const seconds = Math.max(0, Date.now() / 1000 - t);
  if (seconds < 60) return 'Just now';
  if (seconds < 3600) return Math.floor(seconds / 60) + ' min ago';
  if (seconds < 86400) return Math.floor(seconds / 3600) + ' hr ago';
  return new Date(t * 1000).toLocaleDateString([], { month: 'short', day: 'numeric' });
}
function notify(text) {
  clearTimeout(noticeTimeout);
  $('notice').textContent = text;
  $('notice').hidden = false;
  noticeTimeout = setTimeout(() => { $('notice').hidden = true; }, 5000);
}

function parse(text) {
  const rows = text.split('\n');
  if (rows.shift() !== 'WRIT-EXCHANGE1' || rows.pop() !== '') throw Error('Invalid board.');
  const value = { members: new Map(), feeds: new Map(), orders: new Map(), sources: new Map(),
    needs: new Map(), tickets: new Map(), sales: [] };
  for (const line of rows) {
    const [kind, ...f] = line.split('\t');
    if (kind === 'M' && f.length === 2) value.members.set(+f[0], f[1]);
    else if (kind === 'ME' && f.length === 3) [value.id, value.sequence, value.balance] = f.map(Number);
    else if (kind === 'F' && f.length === 11 && topics.includes(f[4])) {
      value.feeds.set(+f[0], {
        id: +f[0], owner: +f[1], audience: +f[2], price: +f[3], topic: f[4],
        title: f[5], description: f[6], version: +f[7], time: +f[8], size: +f[9], live: f[10] === '1'
      });
    } else if (kind === 'D' && f.length === 3) {
      value.feeds.get(+f[0]).file = { place: f[1], name: f[2] };
    } else if (kind === 'K' && f.length === 2) {
      value.feeds.get(+f[0]).copy = +f[1];
    } else if (kind === 'L' && f.length === 5) {
      value.sources.set(+f[0], { generation: +f[1], left: +f[2], until: +f[3], key: f[4] });
    } else if (kind === 'O' && f.length === 4) {
      value.orders.set(+f[0], { price: +f[1], left: +f[2], until: +f[3] });
    } else if (kind === 'T' && f.length === 1) {
      value.tokens = +f[0];
    } else if (kind === 'E' && f.length === 4) {
      value.feeds.get(+f[0]).options = { channels: f[2], cents: +f[3] };
    } else if (kind === 'J' && f.length === 9) {
      value.tickets.set(+f[0], { id: +f[0], feed: +f[1], version: +f[2], channel: f[3],
        owner: +f[4], buyer: +f[5], cents: +f[6], code: f[7], until: +f[8] });
    } else if (kind === 'Q' && f.length === 7) {
      value.needs.set(+f[0], { id: +f[0], buyer: +f[1], topic: f[2], title: f[3],
        detail: f[4], ceiling: +f[5], until: +f[6], replies: [] });
    } else if (kind === 'A' && f.length === 3) {
      value.needs.get(+f[0]).replies.push({ seller: +f[1], listing: +f[2] });
    } else if (kind === 'R' && f.length === 11) {
      value.sales.push({
        id: +f[0], feed: +f[1], version: +f[2], owner: +f[3], buyer: +f[4], amount: +f[5],
        time: +f[6], automatic: f[7] === '1', bounty: f[7].startsWith('B') ? +f[7].slice(1) : 0,
        size: +f[8], digest: f[9], published: +f[10]
      });
    } else if (kind === 'P' && f.length === 3 && value.sales.at(-1)?.id === +f[0]) {
      Object.assign(value.sales.at(-1), { channel: f[1], transaction: f[2] });
    } else throw Error('Invalid board record.');
  }
  if (!value.members.has(value.id)) throw Error('Missing membership.');
  return value;
}

async function api(path, body) {
  const headers = {};
  if (tab) headers['X-Writ-Session'] = tab;
  if (body !== undefined) headers['Content-Type'] = 'application/octet-stream';
  const response = await fetch('/api/' + path, {
    method: body === undefined ? 'GET' : 'POST', body, headers, redirect: 'error',
    cache: 'no-store', signal: AbortSignal.timeout(path.startsWith('file') ? 60000 : 12000)
  });
  if (!response.ok) {
    if (response.status === 401) leave();
    throw Error(problems[await response.text()] || problems.UNAVAILABLE);
  }
  return response;
}
function leave() {
  tab = null;
  wallets.clear();
  clearHistory();
  sessionStorage.removeItem('writ-session');
  if (dialog.open) dialog.close();
  board = null;
  $('list').replaceChildren();
  $('desk').hidden = true;
  $('welcome').textContent = problems.SIGN_IN;
  $('gate').hidden = false;
}
async function refresh() {
  const request = ++refreshNumber;
  try {
    const response = await api('view');
    const text = await response.text();
    if (!tab || request !== refreshNumber) return;
    const pin = response.headers.get('X-Writ-Issuer');
    if (!/^[0-9a-f]{64}$/.test(pin) || (issuer && issuer !== pin)) throw Error('Unexpected receipt issuer.');
    issuer = pin;
    if (text !== lastText) {
      board = parse(text);
      for (const id of wallets.keys()) if (!board.tickets.has(id)) wallets.delete(id);
      demo = response.headers.get('X-Writ-Samples') === '1';
      portable = response.headers.get('X-Writ-Portable') === '1';
      device = response.headers.get('X-Writ-Device') === '1';
      render();
      lastText = text;
    }
    for (const clock of document.querySelectorAll('time[data-stamp]')) clock.textContent = relative(+clock.dataset.stamp);
    $('status').textContent = 'Live';
    $('status').classList.remove('off');
  } catch (error) {
    $('status').textContent = 'Offline';
    $('status').classList.add('off');
    if (!board) throw error;
  }
}

function show(title, label, action, danger = false) {
  $('dialog-title').textContent = title;
  detail.replaceChildren();
  $('error').hidden = true;
  confirmButton.textContent = label;
  confirmButton.hidden = !label;
  confirmButton.disabled = false;
  confirmButton.className = danger ? 'danger' : 'primary';
  $('cancel').textContent = label ? 'Cancel' : 'Done';
  pending = action;
  if (!dialog.open) dialog.showModal();
  dialog.scrollTop = 0;
}
function problem(message) {
  $('error').textContent = message;
  $('error').hidden = false;
  $('error').scrollIntoView({ block: 'nearest' });
}
function summary(title, description) {
  return el('div', 'summary', el('h3', '', title), el('p', '', description));
}
function facts(entries) {
  const dl = el('dl');
  for (const [key, value] of entries) dl.append(el('dt', '', key),
    el('dd', ['SHA-256', 'Payment ID', 'Code', 'Destination'].includes(key) ? 'hash' : '', value));
  return dl;
}
function audience(feed) {
  return feed.audience ? 'Only ' + board.members.get(feed.audience) : 'All members';
}
function input(label, options, parent = detail) {
  const field = el(options.rows ? 'textarea' : 'input');
  Object.assign(field, options);
  parent.append(el('label', '', label, field));
  return field;
}
function select(label, choices, parent) {
  const field = el('select');
  for (const [value, text] of choices) field.add(new Option(text, value));
  parent.append(el('label', '', label, field));
  return field;
}

// Use the sequence and terms in the open review even if polling updates
// the board. A lost response is never retried automatically.
async function send(sequence, fields, success, body = '', path = 'action') {
  const header = [sequence, ...fields].join('\t') + '\n';
  const response = await api(path, new Blob([header, body]));
  if (await response.text() !== 'OK') throw Error(problems.UNAVAILABLE);
  dialog.close();
  await refresh();
  notify(success);
}
form.addEventListener('submit', async event => {
  event.preventDefault();
  if (!pending || submitted || confirmButton.disabled) return;
  submitted = confirmButton.disabled = true;
  $('error').hidden = true;
  try { await pending(); }
  catch (error) {
    if (dialog.open) problem(error instanceof TypeError ? problems.UNAVAILABLE : error.message);
    await refresh().catch(() => {});
  } finally { submitted = confirmButton.disabled = false; }
});
dialog.addEventListener('cancel', event => { if (submitted) event.preventDefault(); });
dialog.addEventListener('close', () => {
  if (dialog.open) return;
  if (receiptURL) URL.revokeObjectURL(receiptURL);
  receiptURL = null;
  pending = undefined;
  detail.replaceChildren();
});
$('dismiss').onclick = $('cancel').onclick = () => { if (!submitted) dialog.close(); };

function parseDrive(text, place) {
  const lines = text.split('\n');
  if (lines.shift() !== 'WRIT-DRIVE-PICKER1' || lines.pop() !== '') throw Error('Cannot read this Drive.');
  return lines.map(line => {
    const [kind, connection, id, version, path, size, digest, scope, status] = line.split('\t');
    if (kind !== 'P' || !status) throw Error('Invalid Drive file.');
    return { place, connection, id, version: +version, path, name: path.split('/').at(-1), size: +size, digest, scope, status };
  });
}

async function readDrive(place) {
  const response = await api(place === 's3' ? 'files/linked' : 'files');
  return { rows: parseDrive(await response.text(), place), linked: response.headers.get('X-Writ-Linked') === '1' };
}

function consent(text) {
  const checkbox = el('input');
  checkbox.type = 'checkbox';
  checkbox.required = true;
  return el('label', 'permission', checkbox, text);
}

function forRequest(need, topic, target, amount) {
  topic.value = need.topic;
  target.value = need.buyer;
  amount.max = amount.value = need.ceiling;
  detail.append(summary('For bounty #' + need.id, need.title + ' · Up to ' + credits(need.ceiling) +
    '. You’ll choose whether to send a reply after publishing. Your listing stays open when the bounty ends.'));
}
function afterListing(need) {
  if (need && page === 'bounties') {
    const current = board.needs.get(need.id);
    if (current) suggest(current);
    else notify('Listing published. The bounty has ended.');
  } else if (page === 'publishing') {
    clearFilters();
    render();
  } else location.hash = 'publishing';
}

async function pickFile(place = 'local', need) {
  show('Sell a file', '', null);
  const loading = el('p', '', 'Reading your Drive catalog…');
  detail.append(loading);
  try {
    const { rows, linked } = await readDrive(place);
    if (!detail.contains(loading)) return;
    loading.remove();
    detail.append(el('p', '', 'Choose one current revision. You’ll review the price and audience before listing it.'));
    if (linked) {
      const tabs = el('div', 'choices');
      for (const [id, text] of [['local', 'Personal Drive'], ['s3', 'Linked Drive']]) {
        const b = button(text, () => pickFile(id, need));
        b.setAttribute('aria-pressed', String(id === place));
        tabs.append(b);
      }
      detail.append(tabs);
    }
    if (place === 'local') {
      detail.append(button('Add a file to Drive', () => addFile(rows, need), '', 'upload'));
    }
    const list = el('div', 'picker');
    if (!rows.length) list.append(el('p', '', place === 'local' ?
      'Your personal Drive is empty. Add a public sample file up to 16 MiB to get started.' :
      'No current files are available. Check your connection in Writ Drive.'));
    for (const file of rows) {
      const note = file.status === 'RESTRICTED' ? ' · Restricted' : file.status === 'READY' ? '' : ' · Outside size limit';
      const description = 'v' + file.version + ' · ' + fileSize(file.size) + note;
      const item = button('', () => listFile(file, need), 'pick', 'document');
      item.append(el('span', '', el('strong', '', file.path), el('small', '', description)));
      if (file.status !== 'READY') item.disabled = true;
      else item.append(el('span', 'next', 'Review →'));
      list.append(item);
    }
    detail.append(list, el('p', 'hint', place === 'local' ?
      'Only your seat can list your personal Drive files. Adding a new revision closes older listings.' :
      'Read-only connection. Private currency drafts stay in Drive. Files with inherited restrictions cannot be listed.'));
  } catch (error) {
    if (detail.contains(loading)) {
      loading.remove();
      problem(error.message);
      if (place === 's3') detail.append(button('Back to personal Drive', () => pickFile('local', need)));
    }
  }
}

function addFile(rows, need) {
  const { sequence } = board;
  show('Add to personal Drive', 'Save and review', async () => {
    const file = source.files[0];
    if (!file || file.size < 1 || file.size > 16777216) throw Error(problems.INVALID_FILE);
    if (!/^[ -~]{1,120}$/.test(name.value) || /[\\/:*?"<>|]/.test(name.value)) throw Error('Use a simple file name, up to 120 printable characters, without a path.');
    const prior = current();
    if (prior && !approve.checked) throw Error('Confirm the new revision first.');
    const title = name.value;
    const restricted = access.value === 'restricted';
    await send(sequence, ['ADD', title, prior?.version || 0, access.value, 'PUBLIC'], 'Saved to your personal Drive.', file, 'file');
    const saved = (await readDrive('local')).rows.find(row => row.path === title);
    if (!saved || !tab) return;
    if (restricted || saved.status !== 'READY') return pickFile('local', need);
    listFile(saved, need);
  });
  detail.append(el('p', '', 'Save a file for your own seat first. You can choose whether to list it on the next screen.'));
  const source = input('Public sample file · up to 16 MiB', { type: 'file', required: true });
  const name = input('File name', { type: 'text', required: true, maxLength: 120 });
  const access = select('Sharing rule', [['open', 'Eligible for sharing'], ['restricted', 'Keep restricted']], detail);
  const current = () => rows.find(row => row.path === name.value);
  const warning = consent('Replace the current version and withdraw its listing. Earlier buyers keep their copies.');
  const approve = warning.querySelector('input');
  const explain = () => {
    const prior = current();
    warning.hidden = !prior;
    approve.required = !!prior;
    approve.checked = false;
    access.disabled = prior?.status === 'RESTRICTED';
    if (access.disabled) access.value = 'restricted';
  };
  name.oninput = explain;
  source.onchange = () => {
    name.value = source.files[0]?.name || '';
    explain();
  };
  explain();
  detail.append(warning, consent('I have permission to store this original public sample. It contains no personal, confidential or managed Writ data.'));
}

function listFile(file, need) {
  const { sequence, id } = board;
  show('Review file listing', 'List file', async () => {
    const values = [title.value.trim(), description.value.trim()];
    if (values.some(v => !/^[ -~]+$/.test(v))) throw Error('Use printable letters, numbers and punctuation.');
    await send(sequence, ['LIST', file.place, file.version, file.scope, topic.value, ...values, amount.valueAsNumber,
      target.value, 'PUBLIC'], 'File listed. You can withdraw it under Selling.', '', 'file');
    afterListing(need);
  });
  detail.append(summary(file.path, (file.place === 's3' ? 'Linked Drive' : 'Personal Drive') + ' · v' + file.version + ' · ' + bytes(file.size)),
    facts([['SHA-256', file.digest], ['Paid to', board.members.get(id)]]));
  const title = input('Listing title', { value: file.name.slice(0, 56), maxLength: 56, required: true });
  const description = input('Description', { required: true, maxLength: 160, placeholder: 'What is in this file? Include units and date.' });
  const columns = el('div', 'cols');
  detail.append(columns);
  const topic = select('Topic', topics.map(t => [t, t]), columns);
  const target = select('Audience', [[0, 'All members'], ...[...board.members].filter(([slot]) => slot !== id)
    .map(([slot, name]) => [slot, 'Only ' + name])], columns);
  const amount = input('File price in credits · 0 to share free', {
    type: 'number', required: true, min: 0, max: 1000, step: 1, placeholder: '0 to 1,000'
  });
  if (need) forRequest(need, topic, target, amount);
  detail.append(el('p', '', 'This price covers one file revision. Local credits have no cash value. Your private currency drafts stay separate.'),
    consent('I have the right to offer this public sample and show its file name. It contains no personal or confidential data.'));
  title.focus();
  title.select();
}

function publish(feed, need) {
  const { sequence, id } = board;
  const isNew = !feed;
  let title, topic, description, amount, target, original;
  show(isNew ? 'Publish a feed' : 'Post an update', isNew ? 'Publish feed' : 'Post update', async () => {
    const values = isNew ? [title.value.trim(), description.value.trim()] : [];
    if (values.some(v => !/^[ -~]+$/.test(v))) throw Error('Use printable English letters, numbers or punctuation in the title and description.');
    const fields = isNew
      ? ['OPEN', topic.value, ...values, amount.valueAsNumber, target.value, 'PUBLIC']
      : ['POST', feed.id, feed.version, 'PUBLIC'];
    await send(sequence, fields, isNew ? 'Feed published.' : 'New version posted.', original || data.value);
    if (isNew) afterListing(need);
  });
  if (isNew) {
    detail.append(el('p', '', 'Choose who can collect this feed. The audience and price stay fixed for all updates.'));
    title = input('Feed title', { required: true, maxLength: 56, placeholder: 'e.g. Cedar Street bike docks' });
    description = input('Public description', { required: true, maxLength: 160, placeholder: 'What does each update contain?' });
    const columns = el('div', 'cols');
    detail.append(columns);
    topic = select('Topic', topics.map(t => [t, t]), columns);
    target = select('Audience', [[0, 'All members'], ...[...board.members].filter(([slot]) => slot !== id)
      .map(([slot, name]) => [slot, 'Only ' + name])], columns);
    amount = input('Credits per update · 0 to share free', { type: 'number', required: true, min: 0, max: 1000, step: 1, value: '0' });
    if (need) forRequest(need, topic, target, amount);
    title.focus();
  } else {
    detail.append(summary(feed.title, audience(feed) + ' · ' + price(feed.price) + ' per update · Next version ' + (feed.version + 1)));
    detail.append(el('p', '', 'Active orders will receive this update automatically. It replaces the current offer and keeps existing receipts intact.'));
  }
  const data = input(isNew ? 'First update' : 'New update', {
    rows: 4, required: true, maxLength: 4096, placeholder: 'Write an observation or paste a short CSV…'
  });
  const file = el('input');
  file.type = 'file';
  file.hidden = true;
  file.accept = '.txt,.csv,.json,.tsv,text/plain';
  const length = el('span');
  const measure = () => {
    const count = original?.length ?? encoder.encode(data.value).length;
    length.textContent = number(count) + ' / 4,096 bytes';
    data.setCustomValidity(count > 4096 ? 'Use at most 4,096 bytes.' : '');
  };
  data.oninput = () => { original = null; measure(); };
  file.onchange = async () => {
    const selected = file.files[0];
    if (!selected) return;
    try {
      if (selected.size < 1 || selected.size > 4096) throw Error();
      const contents = new Uint8Array(await selected.arrayBuffer());
      const text = new TextDecoder('utf-8', { fatal: true }).decode(contents);
      if (!text || text.includes('\0')) throw Error();
      data.value = text;
      original = contents;
      measure();
      $('error').hidden = true;
    } catch { problem('Choose a UTF-8 text file between 1 and 4,096 bytes.'); }
    file.value = '';
  };
  measure();
  detail.append(file, el('div', 'file-row', button('Load a text file', () => file.click(), 'plain'), length));
  const consent = el('input');
  consent.type = 'checkbox';
  consent.required = true;
  detail.append(el('label', 'permission', consent,
    'I have the right to share this original public sample. It contains no personal, confidential or managed Writ data.'));
  if (!isNew) data.focus();
}

function ask() {
  const { sequence, balance } = board;
  show('Post a bounty', 'Post bounty', async () => {
    const values = [title.value.trim(), description.value.trim()];
    if (values.some(v => !/^[ -~]+$/.test(v))) throw Error('Use printable English letters, numbers and punctuation.');
    await send(sequence, ['ASK', topic.value, ...values, amount.valueAsNumber, 'PUBLIC'], 'Bounty posted for up to 24 hours.');
    clearFilters();
    render();
  });
  const title = input('What do you need?', { required: true, maxLength: 56, placeholder: 'e.g. Bike station capacities' });
  const description = input('Public description', { required: true, maxLength: 160,
    placeholder: 'Include a location, date, units and file format.' });
  const columns = el('div', 'cols');
  detail.append(columns);
  const topic = select('Topic', topics.map(t => [t, t]), columns);
  const amount = input('Maximum credits', { type: 'number', min: 0, max: Math.min(1000, balance),
    step: 1, required: true, placeholder: '0 to ' + number(Math.min(1000, balance)) }, columns);
  const preview = el('div');
  amount.oninput = () => {
    const valid = amount.validity.valid;
    preview.replaceChildren(facts([['Available now', credits(balance)],
      ['Reserved for 24 hours', valid ? credits(amount.valueAsNumber) : 'Choose a limit'],
      ['Available after posting', valid ? credits(balance - amount.valueAsNumber) : '—']]));
    confirmButton.textContent = valid && amount.valueAsNumber ? 'Reserve ' + credits(amount.valueAsNumber) : 'Post bounty';
  };
  amount.oninput();
  detail.append(preview,
    el('p', '', 'Only you can choose a reply. You’ll pay its listed price and recover the difference. Cancel or let the request expire for a full refund. Each member can have three open bounties.'),
    consent('All members can see this request. I’m asking for a public sample without personal or confidential information.'));
  title.focus();
}

function endRequest(need, withdraw) {
  const { sequence } = board;
  const label = withdraw ? 'Cancel bounty' : 'Retract reply';
  show(label, label, () => send(sequence, [withdraw ? 'WITHDRAW' : 'RETRACT', need.id],
    withdraw ? 'Bounty canceled. Reserved credits returned.' : 'Reply retracted.'), true);
  detail.append(summary(need.title, withdraw ? 'This closes the request and returns ' + credits(need.ceiling) +
    ' to your available balance. No reply will be paid.' :
    'Your reply will disappear from this request. The listing will stay open in the market.'));
}

function suggest(need) {
  const { sequence, id } = board;
  const candidates = [...board.feeds.values()].filter(f => f.live && f.owner === id &&
    (!f.audience || f.audience === need.buyer) && f.price <= need.ceiling && f.topic === need.topic)
    .sort((a, b) => b.id - a.id);
  const existing = need.replies.find(r => r.seller === id);
  let selected;
  show(existing ? 'Change reply' : 'Reply to bounty', candidates.length ? 'Send reply' : '', async () => {
    const feed = candidates.find(f => f.id === +selected.value);
    if (existing?.listing === feed.id) throw Error('That listing is already your reply.');
    await send(sequence, ['ANSWER', need.id, feed.id, feed.version], 'Reply sent. The buyer chooses whether to award the bounty.');
  });
  detail.append(summary(need.title, need.detail),
    facts([['Requested by', board.members.get(need.buyer)], ['Topic', need.topic],
      ['Maximum', credits(need.ceiling)], ['Ends', timestamp(need.until)]]));
  if (candidates.length) {
    selected = select('Your matching listings', candidates.map(f => [f.id, f.title + ' · ' + price(f.price)]), detail);
    const preview = el('div');
    selected.onchange = () => {
      const feed = candidates.find(f => f.id === +selected.value);
      preview.replaceChildren(facts([['Offer', (feed.file?.name || 'Feed update') + ' · v' + feed.version],
        ['Audience', audience(feed)], ['Buyer pays', price(feed.price)]]));
    };
    selected.onchange();
    detail.append(preview, el('p', '', 'Only you and the buyer see your reply. You’re suggesting a listing. The buyer must approve the current version to pay you.' +
      (existing ? ' A new reply replaces your previous suggestion.' : '')));
  } else detail.append(el('p', '', 'You have no open listings that match this topic, budget and buyer. Create one to reply.'));
  detail.append(el('div', 'alternatives',
    button('List a file', () => pickFile('local', need), '', 'document'),
    button('Publish a feed', () => publish(null, need), '', 'signal')));
}

function award(need, feed) {
  const { sequence } = board;
  const paid = feed.price > 0;
  show('Review bounty award', paid ? 'Pay ' + credits(feed.price) : 'Accept free reply',
    () => send(sequence, ['AWARD', need.id, feed.id, feed.version, feed.price],
      'Bounty awarded. Open your inbox for the delivery.', '', 'file'));
  detail.append(summary(feed.title, feed.description),
    facts([['Bounty #' + need.id, need.title], ['Seller', board.members.get(feed.owner)],
      ['Offer', feed.file?.name || 'One feed update'], ['Version', 'v' + feed.version + ' · ' + bytes(feed.size)],
      ['Published', timestamp(feed.time)], ['Audience', audience(feed)], ['Reserved', credits(need.ceiling)],
      ['Paid to seller', price(feed.price)], ['Returned to you', credits(need.ceiling - feed.price)]]),
    el('p', '', 'This closes the bounty and delivers just this version to your inbox. Only this seller receives an award. Credits have no cash value.'));
}

function reviewReplies(need) {
  show('Choose a reply', '', null);
  detail.append(summary(need.title, need.detail),
    el('p', '', credits(need.ceiling) + ' reserved until ' + timestamp(need.until) + '. Review the current offer before confirming.'));
  const list = el('div', 'picker');
  for (const reply of need.replies) {
    const feed = board.feeds.get(reply.listing);
    const owned = feed.copy || board.sales.some(r => r.feed === feed.id && r.version === feed.version && r.buyer === board.id);
    const item = button('', () => award(need, feed), 'pick', feed.file ? 'document' : 'signal');
    const note = board.members.get(reply.seller) + ' · ' + (feed.file?.name || 'Feed') + ' · v' + feed.version + ' · ' + price(feed.price);
    item.append(el('span', '', el('strong', '', feed.title), el('small', '', note)),
      el('span', 'next', owned ? 'In inbox' : 'Review →'));
    item.disabled = owned;
    list.append(item);
  }
  detail.append(list);
}

function addPayments(feed) {
  const sequence = board.sequence;
  show('Add payment methods', 'Add to listing', () =>
    send(sequence, ['PRICE', feed.id, feed.version, channels.value, amount.value],
      'Payment methods added for this version.'));
  detail.append(summary(feed.title, 'v' + feed.version + ' · ' + audience(feed) + ' · ' + price(feed.price)));
  const channels = select('Also accept', [['both', 'x402 and invoices'], ['x402', 'x402 only'],
    ['invoice', 'Invoices only']], detail);
  const amount = input('Price in test USD · 0.01 to 100.00', { type: 'text', inputMode: 'decimal', placeholder: '1.05',
    pattern: '(0|[1-9][0-9]{0,2})(\\.[0-9]{1,2})?', maxLength: 6, required: true });
  detail.append(el('p', '', 'Members choose one method. Credits remain available. This price stays fixed for this version only.'),
    el('p', '', 'x402 uses a local test wallet. An invoice waits for the operator to confirm a test payment. No real money moves.'));
}

function myTicket(feed) {
  return [...board.tickets.values()].find(item =>
    item.buyer === board.id && item.feed === feed.id && item.version === feed.version);
}

function choosePayment(feed) {
  const sequence = board.sequence, { channels, cents } = feed.options;
  const choices = [['x402', 'x402 · Test wallet'], ['invoice', 'Invoice · Operator confirmation']]
    .filter(([value]) => channels === 'both' || channels === value);
  show('Other ways to pay', 'Continue', async () => {
    const channel = selected.value;
    const wallet = channel === 'x402' ? (await import('./checkout.js')).makeWallet() : null;
    await send(sequence, ['BILL', feed.id, feed.version, channel, cents, wallet?.address || '-'],
      wallet ? 'Review your checkout before signing.' : 'Invoice created. Track it in Activity.');
    const ticket = board && myTicket(feed);
    if (!ticket || ticket.channel !== channel || ticket.cents !== cents) return;
    if (wallet) wallets.set(ticket.id, wallet);
    reviewTicket(ticket);
  });
  detail.append(summary(feed.title, feed.description), facts([['Seller', board.members.get(feed.owner)],
    ['Item', (feed.file?.name || 'One update') + ' · v' + feed.version + ' · ' + bytes(feed.size)],
    ['Total', units(cents) + ' test USD']]));
  const selected = select('Payment method', choices, detail), hint = el('p');
  const update = () => {
    const token = selected.value === 'x402';
    confirmButton.textContent = token ? 'Review payment' : 'Request invoice';
    confirmButton.disabled = token && board.tokens < cents;
    if (confirmButton.disabled) {
      hint.textContent = 'Your test wallet has ' + units(board.tokens) + ' USD. Choose another method or pay with credits.';
      return;
    }
    hint.textContent = token
      ? 'You have ' + units(board.tokens) + ' test USD. Review the transfer on the next screen. The signing key lasts only in this tab.'
      : 'Your operator must confirm the test payment before delivery. The invoice expires in 24 hours or when this offer changes.';
  };
  selected.onchange = update;
  update();
  detail.append(hint, el('p', '', 'This pilot uses test funds only. Your credits stay unchanged.'));
}

function exportInvoice(ticket, entries) {
  const text = ['Writ Exchange · Pilot invoice #' + ticket.id, 'Test only. Do not send real money.', '',
    ...entries.map(entry => entry.join('\t')), 'Expires (UTC)\t' + new Date(ticket.until * 1000).toISOString(), ''].join('\n');
  const download = el('a');
  download.href = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  download.download = 'writ-invoice-' + ticket.id + '.txt';
  download.click();
  setTimeout(() => URL.revokeObjectURL(download.href), 1000);
}

function reviewTicket(ticket) {
  const feed = board.feeds.get(ticket.feed), sequence = board.sequence;
  const buying = ticket.buyer === board.id, wallet = wallets.get(ticket.id);
  const token = ticket.channel === 'x402';
  const title = token ? 'Review x402 payment' : 'Invoice #' + ticket.id;
  const canSign = token && wallet && ticket.cents <= board.tokens;
  show(title, canSign ? 'Sign & pay ' + units(ticket.cents) : '', canSign ? async () => {
    const { checkout } = await import('./checkout.js');
    const result = await checkout(tab, ticket, sequence, wallet);
    await refresh();
    const sale = board?.sales.find(s => s.id === ticket.id && s.transaction === result.transaction);
    if (!sale) throw Error('Payment submitted. Check your inbox for the verified receipt.');
    if (dialog.open) await receipt(sale, result.delivered);
  } : null);
  const entries = [['Listing #' + feed.id, feed.title], ['Item', (feed.file?.name || 'One update') + ' · v' + ticket.version],
    ['Buyer', board.members.get(ticket.buyer)], ['Seller', board.members.get(ticket.owner)],
    ['Total', units(ticket.cents) + ' test USD'], ['Expires', timestamp(ticket.until)],
    [token ? 'Destination' : 'Code', ticket.code]];
  detail.append(summary(token ? 'Local test wallet' : 'Awaiting confirmation', token
    ? units(board.tokens) + ' test USD available · ' + credits(board.balance) + ' unchanged'
    : 'Only the operator can confirm this test payment. Do not send money.'), facts(entries));
  if (token) {
    detail.append(el('p', '', wallet && !canSign
      ? 'Your balance no longer covers this transfer. Cancel this checkout to use another method.'
      : wallet
      ? 'Sign one transfer of Writ Test USD on the local test network. No bank or blockchain is contacted. You can recover the delivery in Inbox.'
      : 'The temporary signing key is gone. Cancel this checkout and start a new one in this tab.'));
  } else detail.append(button('Download invoice', () => exportInvoice(ticket, entries), '', 'download'));
  if (buying) detail.append(button(token ? 'Cancel checkout' : 'Cancel invoice', () => {
    if (submitted) return;
    show(token ? 'Cancel checkout' : 'Cancel invoice', 'Confirm cancellation',
      () => send(sequence, ['VOID', ticket.id], 'Canceled. No payment was made.'), true);
    detail.append(summary(feed.title, 'End the pending ' + method(ticket.channel) + ' request for ' + units(ticket.cents) + ' test USD.'));
  }, 'plain'));
}

function collect(feed) {
  const { sequence } = board;
  if (feed.file) {
    show(feed.price ? 'Review file purchase' : 'Collect a free file', feed.price ? 'Pay ' + credits(feed.price) : 'Collect file',
      () => send(sequence, ['TAKE', feed.id, feed.version, feed.price], 'File delivered to your inbox.', '', 'file'));
    detail.append(summary(feed.title, feed.description),
      facts([['File', feed.file.name], ['Revision', 'v' + feed.version + ' · ' + bytes(feed.size)],
        ['Seller', board.members.get(feed.owner)], ['Audience', audience(feed)],
        ['File price', price(feed.price)], ['Available', credits(board.balance)]]),
      el('p', '', 'Your inbox will receive this exact revision. New versions require a separate purchase. Local credits have no cash value.'));
    if (feed.options) detail.append(button('Other ways to pay', () => choosePayment(feed), '', 'wallet'));
    return;
  }
  show(feed.price ? 'Review purchase' : 'Collect a free update', feed.price ? 'Pay ' + credits(feed.price) : 'Collect update',
    () => send(sequence, ['BUY', feed.id, feed.version, feed.price], 'Delivered to your inbox.'));
  detail.append(summary(feed.title, feed.description),
    facts([['Publisher', board.members.get(feed.owner)], ['Version', feed.version + ' · ' + bytes(feed.size)],
      ['Posted', timestamp(feed.time)], ['Audience', audience(feed)], ['One update', price(feed.price)], ['Available', credits(board.balance)]]),
    el('p', '', 'This exact version goes to your inbox. Future updates require a separate order. Local credits have no cash value.'));
  if (feed.options) detail.append(button('Other ways to pay', () => choosePayment(feed), '', 'wallet'));
}

function follow(feed) {
  const { sequence } = board;
  show('Follow this feed', 'Start following', () =>
    send(sequence, ['FOLLOW', feed.id, feed.version, feed.price, quantity.valueAsNumber], 'Following future updates for up to 24 hours.'));
  detail.append(summary(feed.title, board.members.get(feed.owner) + ' · ' + price(feed.price) + ' per update'));
  const quantity = input('Number of future updates', { type: 'number', required: true, min: 1, max: 25, value: '5', step: 1 });
  const totals = el('div');
  quantity.oninput = () => {
    totals.replaceChildren(facts([['Time limit', '24 hours'], ['Maximum spend', quantity.validity.valid ?
      credits(feed.price * quantity.valueAsNumber) : 'Choose 1 to 25 updates'], ['Available', credits(board.balance)]]));
  };
  quantity.oninput();
  detail.append(totals, el('p', '', 'Only new versions are delivered. You pay when each arrives, even with this tab closed. No funds are reserved. The order stops at the limit, on cancellation, if funds run out or if the publisher closes the feed. No renewal.'));
  quantity.focus();
}

function stop(feed, owner) {
  const { sequence } = board;
  const label = feed.file ? 'Withdraw listing' : owner ? 'Close feed' : 'Stop following';
  show(label, label, () => send(sequence, owner ? ['CLOSE', feed.id, feed.version] : ['CANCEL', feed.id],
    feed.file ? 'Listing withdrawn.' : owner ? 'Feed closed.' : 'Order canceled.'), true);
  detail.append(summary(feed.title, feed.file ? 'New purchases will stop. The original file stays in your Drive.' :
    owner ? 'No more posts or purchases. All future orders on this feed will stop.' :
    'Your order will end now. No more automatic deliveries or charges.'),
    el('p', '', 'Copies already delivered stay in their buyers’ inboxes.'));
}

function connect(feed) {
  const { sequence } = board;
  show('Connect a source', 'Approve source', () => send(sequence,
    ['LINK', feed.id, feed.version, key.value, quantity.valueAsNumber, 'PUBLIC'], 'Source approved for up to one hour.'));
  const command = (portable ? './writ-exchange --source ' : 'node contrib/native-hosts/exchange/source.mjs ') + location.port + ' ' + feed.id;
  detail.append(summary(feed.title, audience(feed) + ' · ' + price(feed.price) + ' per update · Currently v' + feed.version),
    el('p', '', 'From the ' + (portable ? 'extracted app' : 'Writ project') + ' folder, run this command. Each complete line you supply becomes a public sample for this feed.'),
    el('pre', 'command', command));
  const key = input('Public key from your terminal', {
    required: true, spellcheck: false, autocomplete: 'off', pattern: '[0-9a-f]{64}',
    placeholder: 'Paste all 64 characters', title: 'Use the 64 lowercase hex characters printed by your source.'
  });
  const quantity = input('Maximum updates in the next hour', {
    type: 'number', required: true, min: 1, max: 25, step: 1, value: '5'
  });
  detail.append(el('p', '', 'Every line can trigger paid orders. Manual posting pauses until you disconnect, reach the limit or the hour ends.'));
  const consent = el('input');
  consent.type = 'checkbox';
  consent.required = true;
  detail.append(el('label', 'permission', consent,
    'I control this source and may share every line. It contains no personal, confidential or managed Writ data.'));
  key.focus();
}

function disconnect(feed, source) {
  const { sequence } = board;
  show('Disconnect source', 'Disconnect', () => send(sequence,
    ['UNLINK', feed.id, source.generation], 'Source disconnected. You can post manually.'), true);
  detail.append(summary(feed.title, 'Future signed posts from this approval will stop immediately.'),
    facts([['Updates left', source.left], ['Ends', timestamp(source.until)], ['Public key', el('span', 'hash', source.key)]]),
    el('p', '', 'The feed and orders stay open. Previously delivered copies stay in their buyers’ inboxes.'));
}

async function verifiedBytes(sale, delivered) {
  const body = delivered || await (await api('inbox/' + sale.id)).arrayBuffer();
  const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', body)),
    b => b.toString(16).padStart(2, '0')).join('');
  if (hash !== sale.digest || body.byteLength !== sale.size) throw Error('The delivery did not match its receipt.');
  return body;
}

async function receipt(sale, delivered) {
  const feed = board.feeds.get(sale.feed);
  const incoming = sale.buyer === board.id;
  show('Receipt #' + sale.id, '', null);
  detail.append(summary(feed.title, 'Version ' + sale.version + ' · ' + bytes(sale.size)),
    facts([['Publisher', board.members.get(sale.owner)], ['Buyer', board.members.get(sale.buyer)],
      ['Published', timestamp(sale.published)], ['Delivered', timestamp(sale.time)], ['Order', sale.bounty ? 'Bounty #' + sale.bounty :
        feed.file ? 'Single file' : sale.automatic ? 'Automatic' : 'Single update'],
      ['Amount', amountOf(sale)], ...(sale.channel ? [['Method', method(sale.channel)], ['Payment ID', sale.transaction]] : []),
      ['Origin', feed.file ? 'Writ Drive · ' + feed.file.name + ' · v' + sale.version : 'Feed ' + feed.id + ' · v' + sale.version],
      ['SHA-256', sale.digest]]));
  const signed = button('Save signed receipt', async () => {
    signed.disabled = true;
    try {
      const file = await (await api('receipts/' + sale.id)).blob();
      if (!detail.contains(signed)) return;
      const link = el('a');
      link.href = URL.createObjectURL(file);
      link.download = 'writ-receipt-' + sale.id + '.writ';
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    } catch {
      if (detail.contains(signed)) problem('Could not save this receipt. Check your connection and reopen it.');
    } finally { signed.disabled = false; }
  }, '', 'download');
  detail.append(signed, el('p', 'hint', 'Includes both member names. To verify the original file offline, ask the operator for the issuer fingerprint.'));
  if (!incoming) return;
  const output = el('p', '', 'Checking the delivered bytes…');
  detail.append(output);
  try {
    const body = await verifiedBytes(sale, delivered);
    if (!detail.contains(output)) return;
    receiptURL = URL.createObjectURL(new Blob([body], { type: 'application/octet-stream' }));
    const download = button(feed.file ? 'Download file' : 'Download update', () => {
      const link = el('a');
      link.href = receiptURL;
      const name = feed.file?.name;
      link.download = name ? name + (/\.(csv|tsv|txt|md|json|jsonl|geojson|parquet|png|jpe?g|webp|pdf)$/i.test(name) ? '' : '.bin') :
        'writ-feed-' + feed.id + '-v' + sale.version + '.txt';
      link.click();
    }, '', 'download');
    let preview;
    if (body.byteLength <= 65536) {
      try { preview = new TextDecoder('utf-8', { fatal: true }).decode(body); } catch {}
    }
    output.replaceWith(preview && !preview.includes('\0') ? el('pre', '', preview) :
      el('p', '', 'Verified against the receipt. Preview is available for small text files.'), download);
  } catch (error) {
    if (detail.contains(output)) output.textContent = error.message;
  }
}

function illustration(feed) {
  if (feed.topic === 'Mobility' && /ferry|harbor|boat/i.test(feed.title)) return 'Ferry';
  if (feed.topic === 'Mobility' && !feed.file && /route|station|street|dock/i.test(feed.title)) return 'Stations';
  if (feed.topic === 'Environment' && /solar/i.test(feed.title)) return 'Solar';
  if (feed.topic === 'Environment' && /tide|coast|ocean/i.test(feed.title)) return 'Tides';
  if (feed.topic === 'Markets' && /orchard|fruit|apple/i.test(feed.title)) return 'Orchard';
  return feed.topic;
}

function card(feed) {
  const own = feed.owner === board.id, order = board.orders.get(feed.id);
  const ticket = myTicket(feed);
  const source = board.sources.get(feed.id);
  const related = board.sales.filter(r => r.feed === feed.id);
  const collected = feed.copy ? board.sales.find(r => r.id === feed.copy && r.buyer === board.id) :
    related.find(r => r.buyer === board.id && r.version === feed.version);
  const banner = el('div', 'banner ' + feed.topic, icon(illustration(feed), 'art'), el('span', 'category', feed.topic));
  banner.append(el('span', 'closed', icon(feed.file ? 'document' : 'signal'), feed.live ? feed.file ? 'File' : 'Feed' : 'Closed'));
  const clock = el('time', '', relative(feed.time));
  clock.dataset.stamp = feed.time;
  clock.dateTime = new Date(feed.time * 1000).toISOString();
  clock.title = timestamp(feed.time);
  const owner = el('span', 'owner', avatar(feed.owner), board.members.get(feed.owner) + (own ? ' (you)' : ''));
  const info = el('div', 'facts', 'v' + feed.version + ' · ' + bytes(feed.size));
  if (feed.file) info.prepend(el('span', 'file-name', feed.file.name + ' · '));
  if (feed.audience) info.append(icon('lock'), el('span', '', audience(feed)));
  if (own || collected || order) info.append('· ' + price(feed.price));
  const actions = el('div', 'actions');
  if (own) {
    info.append(el('span', '', '· ' + related.length + ' delivered'));
    if (feed.options) info.append(el('span', 'payment-note',
      method(feed.options.channels) + ' · ' + units(feed.options.cents) + ' test USD'));
    if (feed.live && feed.file) actions.append(button('Withdraw listing', () => stop(feed, true)));
    else if (feed.live) {
      if (source) {
        info.append(el('span', 'live-source', icon('signal'), 'Source · ' + source.left + ' left · Ends ' + timestamp(source.until)));
        actions.append(button('Disconnect', () => disconnect(feed, source), 'primary'));
      } else actions.append(button('Post update', () => publish(feed), 'primary', 'plus'));
      actions.append(button('Close feed', () => stop(feed, true)));
    }
    else actions.append(button('View activity', () => { location.hash = 'activity'; }));
  } else {
    if (collected) actions.append(button(feed.file ? 'Open file' : 'Open update', () => receipt(collected), 'primary', 'check'));
    else if (ticket) actions.append(button(ticket.channel === 'invoice' ? 'View invoice' : 'Finish checkout',
      () => reviewTicket(ticket), 'primary'));
    else actions.append(button(feed.price ? 'Buy for ' + feed.price + ' cr' : 'Collect free', () => collect(feed), 'primary'));
    if (order) {
      info.append(el('span', '', order.left + ' left · Ends ' + timestamp(order.until)));
      actions.append(button('Stop following', () => stop(feed, false)));
    } else if (!feed.file) actions.append(button('Follow', () => follow(feed), '', 'signal'));
  }
  const copy = el('div', 'copy', el('div', 'byline', owner, clock), el('h2', '', feed.title),
    el('p', '', feed.description), info, actions);
  if (feed.options && !own && !collected && !ticket) {
    const alternative = button(method(feed.options.channels) + ' · ' + units(feed.options.cents) + ' test USD',
      () => choosePayment(feed), 'plain connect', 'wallet');
    alternative.setAttribute('aria-label', 'Other ways to pay');
    copy.insertBefore(alternative, actions);
  }
  if (own && feed.live && feed.price && !feed.options && page === 'publishing') {
    copy.append(button('Add payment methods', () => addPayments(feed), 'plain connect', 'wallet'));
  }
  if (own && !device && !feed.file && feed.live && !source && page === 'publishing') {
    copy.append(button('Connect source', () => connect(feed), 'plain connect', 'signal'));
  }
  return el('article', 'card', banner, copy);
}

function empty(title, description, action, handler) {
  return el('div', 'empty', el('h2', '', title), el('p', '', description), button(action, handler, 'primary'));
}

function renderFilters(choices) {
  const requests = page === 'bounties';
  $('choices').setAttribute('aria-label', requests ? 'Filter bounties' : 'Filter listings');
  $('search-text').placeholder = 'Search';
  $('search-text').setAttribute('aria-label', requests ? 'Search by request or buyer' : 'Search by title, seller or file name');
  $('choices').replaceChildren(...choices.map(item => {
    const b = button(item, () => {
      choice = item;
      renderList();
      $('choices').querySelector('[aria-pressed=true]').focus({ preventScroll: true });
    });
    b.setAttribute('aria-pressed', String(item === choice));
    return b;
  }));
}

function requestCard(need) {
  const own = need.buyer === board.id;
  const owner = el('span', 'owner', avatar(need.buyer), board.members.get(need.buyer) + (own ? ' (you)' : ''));
  const tag = el('span', 'limit', icon('wallet'), need.ceiling ? credits(need.ceiling) + ' reserved' : 'Free request');
  const copy = el('div', 'copy', el('div', 'byline', owner, tag),
    el('h2', '', need.title), el('p', '', need.detail),
    el('div', 'facts', need.topic + ' · #' + need.id + ' · Ends ' + timestamp(need.until)));
  const actions = el('div', 'actions');
  if (own) {
    const count = need.replies.length;
    if (count) actions.append(button('Review ' + count + (count === 1 ? ' reply' : ' replies'), () => reviewReplies(need), 'primary'));
    else actions.append(el('span', 'waiting', 'Awaiting replies'));
    actions.append(button('Cancel bounty', () => endRequest(need, true)));
  } else {
    const current = need.replies.find(r => r.seller === board.id);
    if (current) {
      copy.append(el('div', 'response', icon('check'), 'Your reply · ' + board.feeds.get(current.listing).title));
      actions.append(button('Change reply', () => suggest(need), 'primary'), button('Retract reply', () => endRequest(need, false)));
    } else actions.append(button('Reply to bounty', () => suggest(need), 'primary'));
  }
  copy.append(actions);
  return el('article', 'card request', copy);
}

function renderNeeds() {
  renderFilters(['All', 'Mine', 'Answered']);
  const query = $('search-text').value.toLowerCase().trim(), topic = $('topic').value;
  const filtered = [...board.needs.values()].filter(n =>
    (!topic || n.topic === topic) &&
    [n.title, n.detail, board.members.get(n.buyer), n.topic].some(t => t.toLowerCase().includes(query)) &&
    (choice === 'All' || (choice === 'Mine' && n.buyer === board.id) ||
      (choice === 'Answered' && n.replies.some(r => r.seller === board.id))));
  if (filtered.length) {
    $('list').replaceChildren(el('div', 'grid requests', ...filtered.map(requestCard)));
  } else if (!board.needs.size) {
    $('list').replaceChildren(empty('No open bounties', 'Share what you need and how much you can spend. Members can suggest a file or a feed.',
      'Create a request', ask));
  } else {
    $('list').replaceChildren(empty('No matching bounties', 'Try a different search or clear your filters.',
      'Clear filters', () => { clearFilters(); renderNeeds(); }));
  }
}

function renderList() {
  if (page === 'bounties') renderNeeds();
  else renderFeeds();
}

function renderFeeds() {
  const publishing = page === 'publishing';
  renderFilters(publishing ? ['All', 'Files', 'Feeds', 'Open', 'Closed'] : ['All', 'Files', 'Feeds', 'Free', 'Paid', 'Following']);
  const query = $('search-text').value.toLowerCase().trim(), topic = $('topic').value;
  const options = [...board.feeds.values()].filter(f => publishing ? f.owner === board.id : f.live);
  const filtered = options.filter(f =>
    (!topic || f.topic === topic) &&
    [f.title, f.description, board.members.get(f.owner), f.topic, f.file?.name || ''].some(t => t.toLowerCase().includes(query)) &&
    (choice === 'All' || (choice === 'Files' && f.file) || (choice === 'Feeds' && !f.file) ||
      (choice === 'Paid' && f.price > 0) || (choice === 'Free' && f.price === 0) ||
      (choice === 'Following' && board.orders.has(f.id)) || (choice === 'Open' && f.live) || (choice === 'Closed' && !f.live)));
  filtered.sort((a, b) => b.time - a.time || b.id - a.id);
  if (filtered.length) {
    $('list').replaceChildren(el('div', 'grid', ...filtered.map(card)));
  } else if (!options.length) {
    $('list').replaceChildren(empty(publishing ? 'No listings yet' : 'The market is open',
      'Offer a public sample file for free or choose a price in credits.',
      'Choose a file', () => pickFile()));
  } else {
    $('list').replaceChildren(empty(choice === 'Following' ? 'No matching orders' : 'No matching listings',
      'Try a different search or clear your filters.', 'Clear filters', () => { clearFilters(); renderFeeds(); }));
  }
}

function clearHistory() {
  historyFeed = 0;
  historyThrough = Infinity;
  readings.clear();
}

// Validate against the current session's issuer. The offline checker uses
// a separate operator pin so a shared file cannot vouch for its own issuer.
async function signedReading(feed, sale, body) {
  const { readingLine, signedParts } = await import('./reading.mjs');
  const proof = await (await api('receipts/' + sale.id)).text();
  const [, statement, key, signature] = signedParts(proof) || [];
  if (!statement || !statement.includes('\nAsset\tfeed\n')) throw Error('Missing signed reading.');
  const decode = hex => Uint8Array.from(hex.match(/../g), byte => parseInt(byte, 16));
  const raw = decode(key);
  const fingerprint = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', raw)),
    byte => byte.toString(16).padStart(2, '0')).join('');
  const publicKey = await crypto.subtle.importKey('raw', raw, 'Ed25519', false, ['verify']);
  if (fingerprint !== issuer || !statement.startsWith('WRIT-EXCHANGE-RECEIPT1\nIssuer\t' + issuer + '\n') ||
      !await crypto.subtle.verify('Ed25519', publicKey, decode(signature), new TextEncoder().encode(statement))) {
    throw Error('Invalid reading signature.');
  }
  const base64 = btoa(String.fromCharCode(...new Uint8Array(body)));
  const line = readingLine(proof, base64);
  if (line !== JSON.stringify({
    format: 'writ.exchange.reading.v1', receipt: sale.id, listing: feed.id, title: feed.title,
    version: sale.version, publisher: board.members.get(sale.owner), buyer: board.members.get(sale.buyer),
    audience: feed.audience ? board.members.get(feed.audience) : null,
    published: new Date(sale.published * 1000).toISOString(), delivered: new Date(sale.time * 1000).toISOString(),
    method: sale.channel || (sale.amount ? 'credits' : 'free'), amount: sale.amount,
    unit: sale.channel ? 'test-usd-cents' : 'credits', payment: sale.transaction || null,
    automatic: sale.automatic, bounty: sale.bounty || null,
    size: sale.size, sha256: sale.digest, base64, attestation: proof
  })) throw Error('The signed reading did not match the delivery.');
  return line;
}

// Export only the displayed buyer receipts with their exact verified
// bytes. Keep arbitrary binary and spreadsheet content out of CSV cells.
function exportReadings(feed, selected, data) {
  const lines = [...selected].reverse().map(sale => data.get(sale.id) + '\n');
  const link = el('a');
  link.download = 'writ-feed-' + feed.id + '-through-v' + selected[0].version + '.ndjson';
  link.href = URL.createObjectURL(new Blob(lines, { type: 'application/x-ndjson' }));
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

// No purchase or publication endpoint is used by the reader. A switch
// of member, feed or page detaches the view and stops its read loop.
async function showReadings(group, selected, download, status) {
  const data = new Map();
  const feed = board.feeds.get(historyFeed);
  for (const sale of selected) {
    if (!group.isConnected) return;
    const section = el('div', 'reading');
    const info = el('div', 'reading-label', el('strong', '', 'v' + sale.version),
      el('time', '', timestamp(sale.published)), el('span', '', amountOf(sale)),
      button('Receipt #' + sale.id, () => receipt(sale), 'plain'));
    section.append(info);
    group.append(section);
    const tag = sale.id + '/' + sale.size + '/' + sale.digest;
    try {
      const cached = readings.get(tag);
      const body = cached?.body || await verifiedBytes(sale);
      if (!group.isConnected) return;
      const line = cached?.line || await signedReading(feed, sale, body);
      if (!group.isConnected) return;
      readings.set(tag, { body, line });
      data.set(sale.id, line);
      let text;
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(body); } catch {}
      section.append(text && !text.includes('\0') ? el('pre', '', text) :
        el('p', '', 'Binary reading · ' + bytes(body.byteLength) + ' · Open the receipt to download.'));
    } catch {
      if (!group.isConnected) return;
      section.append(el('p', 'failed', 'Could not verify this reading.'),
        button('Retry', renderSales, 'plain'));
    }
  }
  if (!group.isConnected) return;
  if (data.size !== selected.length) {
    status.textContent = 'Export paused until every displayed reading can be verified.';
    return;
  }
  status.textContent = data.size === 1 ? '1 verified reading' : data.size + ' verified readings';
  download.disabled = false;
  download.onclick = () => exportReadings(feed, selected, data);
}

function historyView(list, sales) {
  const feeds = [...board.feeds.values()].filter(f => !f.file && (board.orders.has(f.id) ||
    sales.some(r => r.feed === f.id)));
  if (!feeds.some(f => f.id === historyFeed)) clearHistory();
  if (!feeds.length) return false;
  const controls = el('div', 'reader-controls');
  const selector = select('Inbox view', [[0, 'All deliveries'],
    ...feeds.map(f => [f.id, 'Feed #' + f.id + ' · ' + f.title])], controls);
  const change = (id, through = Infinity) => {
    clearHistory();
    historyFeed = id;
    historyThrough = through;
    renderSales();
    $('list').querySelector('select')?.focus({ preventScroll: true });
  };
  selector.value = String(historyFeed);
  selector.onchange = () => change(+selector.value);
  list.append(controls);
  if (!historyFeed) return false;
  const feed = board.feeds.get(historyFeed), order = board.orders.get(historyFeed);
  const all = sales.filter(r => r.feed === historyFeed).sort((a, b) => b.version - a.version);
  const selected = all.filter(r => r.version <= historyThrough).slice(0, 25);
  const info = el('div', 'reader-info', avatar(feed.owner),
    el('div', 'info', el('h2', '', feed.title), el('p', '', board.members.get(feed.owner) + ' · ' +
      (order ? order.left + ' updates left · Ends ' + timestamp(order.until) : 'No active order'))));
  if (order) info.append(button('Stop following', () => stop(feed, false)));
  else if (feed.live) info.append(button('Follow', () => follow(feed), '', 'signal'));
  const sheet = el('div', 'sheet readings', info);
  list.append(sheet);
  if (!selected.length) {
    sheet.append(el('p', 'waiting', 'Waiting for your first delivery. New readings will appear here.'));
    return true;
  }
  const group = el('div', 'samples'), download = button('Export NDJSON', () => {}, '', 'download');
  download.disabled = true;
  const status = el('p', '', 'Checking receipts…');
  status.setAttribute('role', 'status');
  const tools = el('div', 'reading-tools', status);
  controls.append(download);
  const start = all.indexOf(selected[0]);
  if (start > 0) tools.append(button('Newer', () => change(feed.id, start <= 25 ? Infinity : all[start - 25].version)));
  if (start + 25 < all.length) tools.append(button('Earlier', () => change(feed.id, all[start + 25].version)));
  sheet.append(tools, group, el('p', 'hint', 'Signed exports include both names. Ask the operator for the issuer fingerprint to check a file offline.'));
  const tags = new Set(selected.map(s => s.id + '/' + s.size + '/' + s.digest));
  for (const tag of readings.keys()) if (!tags.has(tag)) readings.delete(tag);
  showReadings(group, selected, download, status);
  return true;
}

function renderSales() {
  const history = page === 'activity';
  const sales = board.sales.filter(r => history || r.buyer === board.id);
  const list = $('list');
  list.replaceChildren();
  if (!history && historyView(list, sales)) return;
  if (history) {
    const total = (key, channel) => board.sales.reduce((sum, r) =>
      sum + (r[key] === board.id && r.channel === channel ? r.amount : 0), 0);
    const metric = (label, amount) => el('div', 'metric', label, el('strong', '', number(amount)));
    const held = [...board.needs.values()].reduce((sum, n) => sum + (n.buyer === board.id ? n.ceiling : 0), 0);
    list.append(el('div', 'stats', metric('Available credits', board.balance), metric('Reserved for bounties', held),
      metric('Credits earned', total('owner')), metric('Credits spent', total('buyer'))));
    list.append(el('div', 'wallet-totals', icon('wallet'), el('strong', '', 'Test wallet · ' + units(board.tokens) + ' USD'),
      el('span', '', 'Confirmed invoices · ' + units(total('owner', 'invoice')) + ' received · ' +
        units(total('buyer', 'invoice')) + ' paid')));
    if (board.tickets.size) {
      const pending = el('div', 'sheet pending');
      for (const ticket of board.tickets.values()) {
        const feed = board.feeds.get(ticket.feed), buying = ticket.buyer === board.id;
        const other = buying ? ticket.owner : ticket.buyer;
        const note = method(ticket.channel) + ' #' + ticket.id + (buying ? ' from ' : ' for ') + board.members.get(other);
        pending.append(el('div', 'row', avatar(other), el('div', 'info', el('h3', '', feed.title + ' · v' + ticket.version),
          el('p', '', note + ' · Ends ' + timestamp(ticket.until))), el('span', 'amount', units(ticket.cents) + ' test USD'),
          button(ticket.channel === 'invoice' ? 'View invoice' : 'Finish checkout', () => reviewTicket(ticket))));
      }
      list.append(el('h2', 'section-title', 'Pending'), pending);
      if (!sales.length) return;
      list.append(el('h2', 'section-title', 'Completed'));
    }
  }
  if (!sales.length) {
    list.append(empty(history ? 'No transactions yet' : 'Your inbox is empty',
      'Collect a free update or follow a feed to start receiving observations.',
      'Browse the market', () => { location.hash = 'market'; }));
    return;
  }
  const sheet = el('div', 'sheet');
  for (const sale of sales) {
    const feed = board.feeds.get(sale.feed);
    const received = sale.buyer === board.id;
    const other = received ? sale.owner : sale.buyer;
    const note = (received ? 'From ' : 'To ') + board.members.get(other) + ' · ' +
      timestamp(sale.time) + (sale.channel ? ' · ' + method(sale.channel) :
        sale.bounty ? ' · Bounty #' + sale.bounty : sale.automatic ? ' · Automatic' : '');
    const amount = (sale.amount ? (received ? '−' : '+') : '') + amountOf(sale);
    const action = button(history ? 'Receipt' : 'Open', () => receipt(sale));
    action.setAttribute('aria-label', (history ? 'Receipt for ' : 'Open ') + feed.title + ' v' + sale.version);
    sheet.append(el('div', 'row', avatar(other), el('div', 'info',
      el('h3', '', feed.title + ' · v' + sale.version), el('p', '', note)),
      el('span', 'amount' + (received ? '' : ' income'), amount), action));
  }
  list.append(sheet);
}
function render() {
  if (!board) return;
  const name = board.members.get(board.id);
  $('balance').replaceChildren(icon('wallet'), credits(board.balance));
  $('profile').replaceChildren(avatar(board.id), el('span', 'name', name), icon('down'));
  $('profile').title = name;
  const delivered = board.sales.filter(r => r.buyer === board.id).length;
  $('inbox-count').textContent = delivered ? number(delivered) : '';
  $('mode').textContent = (demo ? 'Demo · ' : '') + (device ? 'Private device' : 'Local credits');
  const [heading, description] = pages[page];
  $('heading').textContent = heading;
  $('description').textContent = description;
  document.title = heading + ' · Writ Exchange';
  for (const link of document.querySelectorAll('nav a')) {
    if (link.hash === '#' + page) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  const feeds = page === 'market' || page === 'publishing';
  const bounties = page === 'bounties';
  $('filters').hidden = $('tools').hidden = !(feeds || bounties);
  $('publish').hidden = $('sell').hidden = !feeds;
  $('new-bounty').hidden = !bounties;
  if (feeds || bounties) renderList();
  else renderSales();
  $('gate').hidden = true;
  $('desk').hidden = false;
}

function clearFilters() {
  choice = 'All';
  $('topic').value = $('search-text').value = '';
}
function route() {
  if (dialog.open) dialog.close();
  clearHistory();
  const name = location.hash.slice(1);
  page = Object.hasOwn(pages, name) ? name : 'market';
  clearFilters();
  render();
  $('heading').focus({ preventScroll: true });
  window.scrollTo(0, 0);
}
$('publish').onclick = () => publish();
$('sell').onclick = () => pickFile();
$('new-bounty').onclick = ask;
$('search-text').oninput = $('topic').onchange = renderList;
$('profile').onclick = () => {
  show('Member session', 'Sign out', async () => { await api('logout', 'exit'); leave(); });
  detail.append(summary(board.members.get(board.id), credits(board.balance) + ' available'),
    el('p', '', 'Test wallet · ' + units(board.tokens) + ' USD. No real funds or withdrawals.'),
    el('p', '', demo ? 'This local demo starts with fictional public observations. New posts and orders persist in the operator’s private directory.' :
      'This market is local to the operator’s device. Only share public data you have permission to distribute.'),
    el('p', '', 'Credits have no cash value. Signing out keeps orders, bounties and approved sources active until they end. A fresh link is required to sign back in.'));
};
window.addEventListener('hashchange', route);

async function start() {
  const key = location.hash.slice(1);
  if (/^[A-Za-z0-9_-]{43}$/.test(key)) {
    history.replaceState(null, '', '/#market');
    sessionStorage.removeItem('writ-session');
    tab = await (await api('session', key)).text();
    sessionStorage.setItem('writ-session', tab);
  } else tab = sessionStorage.getItem('writ-session');
  if (!tab) throw Error('Open your one-use member link from the local Writ Exchange launcher.');
  route();
  await refresh();
  const poll = () => {
    if (tab && !document.hidden && !submitted) refresh().catch(() => {});
  };
  setInterval(poll, 2500);
  document.addEventListener('visibilitychange', poll);
  window.addEventListener('focus', poll);
}
start().catch(error => { $('welcome').textContent = error.message; });
