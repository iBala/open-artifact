/* Shared mockup shell: icon sprite + sidebar.
   Usage: <aside class="sidebar" data-active="prd" data-drop="clients"></aside>
          <script src="shell.js"></script>  (at the end of <body>) */
(function () {
  const S = (d, extra = '') => `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" ${extra}>${d}</svg>`;
  const sprite = {
    search: '<circle cx="8.8" cy="8.8" r="5.3"/><path d="m12.8 12.8 4 4"/>',
    home: '<path d="M3.5 9 10 3.5 16.5 9v7.5h-4.3v-5H7.8v5H3.5z"/>',
    inbox: '<path d="M2.8 11 5 5h10l2.2 6v4.5H2.8z"/><path d="M2.8 11h4.4l.8 1.8h4l.8-1.8h4.4"/>',
    doc: '<path d="M5 2.8h6.5L15.5 7v10.2H5z"/><path d="M11.3 2.8V7.2h4.2"/>',
    html: '<path d="m7 6-4 4 4 4M13 6l4 4-4 4M11 4.5l-2 11"/>',
    sheet: '<rect x="3.5" y="3.5" width="13" height="13" rx="1.2"/><path d="M3.5 7.8h13M3.5 12.2h13M8 3.5v13"/>',
    folder: '<path d="M2.8 5.5c0-.8.6-1.4 1.4-1.4h3.4l1.7 1.9h6.5c.8 0 1.4.6 1.4 1.4v7.2c0 .8-.6 1.4-1.4 1.4H4.2c-.8 0-1.4-.6-1.4-1.4z"/>',
    plus: '<path d="M10 4v12M4 10h12"/>',
    template: '<rect x="3" y="3" width="6" height="6" rx="1"/><rect x="11" y="3" width="6" height="6" rx="1"/><rect x="3" y="11" width="6" height="6" rx="1"/><rect x="11" y="11" width="6" height="6" rx="1"/>',
    import: '<path d="M10 3v9M6.5 8.5 10 12l3.5-3.5M4 14.5v2h12v-2"/>',
    trash: '<path d="M4 6h12M8 6V4h4v2M5.5 6l.8 10.5h7.4L14.5 6"/>',
    star: '<path d="m10 2.8 2.2 4.6 5 .6-3.7 3.5.9 5-4.4-2.4-4.4 2.4.9-5L2.8 8l5-.6z"/>',
    more: '<circle cx="4.5" cy="10" r="1.2" fill="currentColor" stroke="none"/><circle cx="10" cy="10" r="1.2" fill="currentColor" stroke="none"/><circle cx="15.5" cy="10" r="1.2" fill="currentColor" stroke="none"/>',
    caret: '<path d="m8 5.5 4.5 4.5L8 14.5"/>',
    chev: '<path d="M5.5 8 10 12.5 14.5 8"/>',
    comment: '<path d="M3.5 4.5h13v9h-7l-3.5 3v-3H3.5z"/>',
    pencil: '<path d="M12.8 3.8 16.2 7.2 7.5 15.9H4.1v-3.4z"/><path d="m11 5.6 3.4 3.4"/>',
    suggest: '<path d="M12.8 3.8 16.2 7.2 7.5 15.9H4.1v-3.4z"/><path d="M13.5 16h3"/>',
    eye: '<path d="M2.5 10s2.8-5 7.5-5 7.5 5 7.5 5-2.8 5-7.5 5-7.5-5-7.5-5z"/><circle cx="10" cy="10" r="2.2"/>',
    sparkle: '<path d="M10 2.5 11.6 8.4 17.5 10l-5.9 1.6L10 17.5l-1.6-5.9L2.5 10l5.9-1.6z"/>',
    grip: '<circle cx="7.5" cy="5" r="1.1" fill="currentColor" stroke="none"/><circle cx="12.5" cy="5" r="1.1" fill="currentColor" stroke="none"/><circle cx="7.5" cy="10" r="1.1" fill="currentColor" stroke="none"/><circle cx="12.5" cy="10" r="1.1" fill="currentColor" stroke="none"/><circle cx="7.5" cy="15" r="1.1" fill="currentColor" stroke="none"/><circle cx="12.5" cy="15" r="1.1" fill="currentColor" stroke="none"/>',
    check: '<path d="m4.5 10.5 3.5 3.5 7.5-8"/>',
    x: '<path d="m5 5 10 10M15 5 5 15"/>',
    link: '<path d="M8.5 11.5a3 3 0 0 0 4.2 0l2.6-2.6a3 3 0 0 0-4.2-4.2l-1 1"/><path d="M11.5 8.5a3 3 0 0 0-4.2 0l-2.6 2.6a3 3 0 0 0 4.2 4.2l1-1"/>',
    bold: '<path d="M6 4h5a3 3 0 0 1 0 6H6zM6 10h6a3 3 0 0 1 0 6H6z" stroke-width="1.8"/>',
    italic: '<path d="M12 4H8.5M11.5 16H8M11 4l-2 12"/>',
    underline: '<path d="M6 4v5.5a4 4 0 0 0 8 0V4M5 17h10"/>',
    strike: '<path d="M4 10h12M13.5 6.5C13 5 11.7 4 10 4 8 4 6.5 5 6.5 6.8M6.5 13.5C7 15 8.3 16 10 16c2 0 3.5-1 3.5-2.8"/>',
    code: '<path d="m7 6-4 4 4 4M13 6l4 4-4 4"/>',
    color: '<path d="m6 15 4-11 4 11M7.4 11.2h5.2"/>',
    agent: '<rect x="3" y="5.5" width="14" height="11" rx="3"/><path d="M10 5.5V3"/><circle cx="10" cy="2.6" r="1.1" fill="currentColor" stroke="none"/><circle cx="7.5" cy="11" r="1.3" fill="currentColor" stroke="none"/><circle cx="12.5" cy="11" r="1.3" fill="currentColor" stroke="none"/>',
    share: '<path d="M10 12.5V3M6.5 6.5 10 3l3.5 3.5M4.5 10v6.5h11V10"/>',
    download: '<path d="M10 3v9.5M6.5 9 10 12.5 13.5 9M4.5 16.5h11"/>',
    globe: '<circle cx="10" cy="10" r="7"/><path d="M3 10h14M10 3c2 2.2 2.8 4.6 2.8 7S12 14.8 10 17c-2-2.2-2.8-4.6-2.8-7S8 5.2 10 3z"/>',
    clock: '<circle cx="10" cy="10" r="7"/><path d="M10 6v4l2.5 2"/>',
    lock: '<rect x="4.5" y="9" width="11" height="8" rx="1.5"/><path d="M7 9V6.5a3 3 0 0 1 6 0V9"/>',
    send: '<path d="M3.5 10 16.5 4l-4 12.5-3-5.2z"/><path d="m9.5 11.3 7-7.3"/>',
    image: '<rect x="3" y="4" width="14" height="12" rx="1.5"/><circle cx="7.5" cy="8.5" r="1.4"/><path d="m3.5 14.5 4.2-4 3 2.8 2-1.8 3.8 3.5"/>',
    video: '<rect x="2.8" y="5" width="10.5" height="10" rx="1.5"/><path d="m13.3 8.5 4-2.3v7.6l-4-2.3"/>',
    table: '<rect x="3" y="4" width="14" height="12" rx="1.2"/><path d="M3 8h14M3 12h14M8 4v12"/>',
    list: '<path d="M8 5.5h9M8 10h9M8 14.5h9"/><circle cx="4.2" cy="5.5" r=".9" fill="currentColor" stroke="none"/><circle cx="4.2" cy="10" r=".9" fill="currentColor" stroke="none"/><circle cx="4.2" cy="14.5" r=".9" fill="currentColor" stroke="none"/>',
    numlist: '<path d="M8.5 5.5h8.5M8.5 10h8.5M8.5 14.5h8.5M3.5 4.5l1-.7v3.4M3.4 9.2c.3-.5 1.8-.6 1.8.3 0 .8-1.8 1.4-1.8 2h2"/>',
    todo: '<rect x="3.5" y="3.5" width="13" height="13" rx="2.5"/><path d="m6.8 10.2 2.2 2.2 4.3-4.8"/>',
    toggle: '<path d="m6 6.5 3.5 3.5L6 13.5" fill="currentColor"/><path d="M12 10h5"/>',
    quote: '<path d="M4 4v12M8 7h8M8 11h8M8 15h5"/>',
    callout: '<rect x="3" y="4" width="14" height="12" rx="2"/><path d="M7 8.5h6M7 11.5h4"/>',
    divider: '<path d="M3 10h14"/>',
    math: '<path d="M4 4h12M4 4l6 6-6 6h12"/>',
    toc: '<path d="M4 5h12M7 10h9M7 15h9"/>',
    columns: '<rect x="3" y="4" width="14" height="12" rx="1.2"/><path d="M10 4v12"/>',
    embed: '<rect x="3" y="4" width="14" height="12" rx="1.5"/><path d="m8 8-2 2 2 2M12 8l2 2-2 2"/>',
    bookmark: '<path d="M5.5 3.5h9v13L10 13l-4.5 3.5z"/>',
    file: '<path d="M11.5 3H6a1.5 1.5 0 0 0-1.5 1.5v11A1.5 1.5 0 0 0 6 17h8a1.5 1.5 0 0 0 1.5-1.5V7z"/><path d="M11.5 3v4h4"/>',
    diagram: '<rect x="3" y="3" width="5" height="4" rx="1"/><rect x="12" y="13" width="5" height="4" rx="1"/><rect x="12" y="3" width="5" height="4" rx="1"/><path d="M8 5h4M14.5 7v6"/>',
    emoji: '<circle cx="10" cy="10" r="7"/><path d="M7 11.8c.7 1 1.7 1.6 3 1.6s2.3-.6 3-1.6"/><circle cx="7.6" cy="8" r=".8" fill="currentColor" stroke="none"/><circle cx="12.4" cy="8" r=".8" fill="currentColor" stroke="none"/>',
    at: '<circle cx="10" cy="10" r="3"/><path d="M13 10v1.3a2 2 0 0 0 4 0V10a7 7 0 1 0-2.8 5.6"/>',
    calendar: '<rect x="3" y="4.5" width="14" height="12" rx="1.5"/><path d="M3 8.5h14M7 3v3M13 3v3"/>',
    audio: '<path d="M8 14.5V5l8-1.5v9.5"/><circle cx="6" cy="14.5" r="2"/><circle cx="14" cy="13" r="2"/>',
    sub: '<path d="M5 2.8h6.5L15.5 7v10.2H5z"/><path d="M8 10h5M8 13h3"/>',
    gdoc: '<path d="M5 2.8h6.5L15.5 7v10.2H5z" fill="#4285F4" stroke="#4285F4"/><path d="M8 10h5M8 12.5h5M8 15h3" stroke="#fff"/>',
    word: '<rect x="3" y="3" width="14" height="14" rx="2" fill="#2B579A" stroke="#2B579A"/><path d="m6 7 1.3 6L10 8l2.7 5L14 7" stroke="#fff" stroke-width="1.4"/>',
    md: '<rect x="2.5" y="5" width="15" height="10" rx="1.5"/><path d="M5.5 12.5v-5l2 2.5 2-2.5v5M14.5 7.5v5M12.8 10.8l1.7 1.7 1.7-1.7"/>',
    pdf: '<path d="M11.5 3H6a1.5 1.5 0 0 0-1.5 1.5v11A1.5 1.5 0 0 0 6 17h8a1.5 1.5 0 0 0 1.5-1.5V7z" fill="#E5483F" stroke="#E5483F"/><text x="10" y="14.2" font-size="4.6" font-weight="700" text-anchor="middle" fill="#fff" stroke="none" font-family="Inter, sans-serif">PDF</text>',
    upload: '<path d="M10 13V3.5M6.5 7 10 3.5 13.5 7M4 12.5v4h12v-4"/>',
    copy: '<rect x="6.5" y="6.5" width="10" height="10" rx="1.5"/><path d="M13.5 6.5V4.8c0-.7-.6-1.3-1.3-1.3H4.8c-.7 0-1.3.6-1.3 1.3v7.4c0 .7.6 1.3 1.3 1.3h1.7"/>',
    settings: '<circle cx="10" cy="10" r="2.5"/><path d="M10 2.8v2M10 15.2v2M17.2 10h-2M4.8 10h-2M15 5l-1.4 1.4M6.4 13.6 5 15M15 15l-1.4-1.4M6.4 6.4 5 5"/>',
    history: '<path d="M3.5 10a6.5 6.5 0 1 0 2-4.7"/><path d="M3.5 3.5v3h3M10 6.5V10l2.5 1.5"/>',
    reaction: '<circle cx="9" cy="10" r="6"/><path d="M6.5 11.5c.6.8 1.4 1.2 2.5 1.2s1.9-.4 2.5-1.2"/><path d="M16 2.5v4M14 4.5h4"/>',
    filter: '<path d="M3.5 5h13M6 10h8M8.5 15h3"/>',
    mail: '<rect x="3" y="4.5" width="14" height="11" rx="1.5"/><path d="m3.5 5.5 6.5 5 6.5-5"/>',
  };

  const filled = {
    'home-f': '<path d="M9.3 2.7a1 1 0 0 1 1.4 0l6.6 6.1c.4.4.1 1.1-.5 1.1H16v6.1c0 .6-.4 1-1 1h-3v-4.5H8V17H5c-.6 0-1-.4-1-1V9.9h-.8c-.6 0-.9-.7-.5-1.1z"/>',
    'search-f': '<path fill-rule="evenodd" d="M8.5 2.5a6 6 0 0 1 4.8 9.6l3.9 3.9-1.4 1.4-3.9-3.9A6 6 0 1 1 8.5 2.5zm0 2.2a3.8 3.8 0 1 0 0 7.6 3.8 3.8 0 0 0 0-7.6z"/>',
    'star-f': '<path d="m10 2.3 2.3 4.9 5.3.6-3.9 3.7 1 5.3L10 14.2l-4.7 2.6 1-5.3-3.9-3.7 5.3-.6z"/>',
    'template-f': '<circle cx="6.3" cy="6.3" r="3.3"/><path d="M13.7 2.8 17.5 9.5h-7.6z"/><rect x="3" y="11.3" width="6.6" height="6" rx="1.2"/><rect x="11" y="11.3" width="6.6" height="6" rx="1.2"/>',
    'inbox-f': '<path d="M4.6 3.5h10.8c.5 0 .9.3 1 .7l1.6 6.3v5.5c0 .6-.4 1-1 1H3c-.6 0-1-.4-1-1v-5.5l1.6-6.3c.1-.4.5-.7 1-.7zm-.2 7h3.2l.9 1.8h3l.9-1.8h3.2l-1.2-4.8H5.6z"/>',
    'trash-f': '<path d="M7.5 2.5h5l.6 1.5H17v2H3V4h3.9zM4.5 7h11l-.8 9.3c-.1.7-.6 1.2-1.3 1.2H6.6c-.7 0-1.2-.5-1.3-1.2z"/>',
    'archive-f': '<rect x="2.5" y="3" width="15" height="4" rx="1"/><path d="M3.5 8h13v7.8c0 .7-.5 1.2-1.2 1.2H4.7c-.7 0-1.2-.5-1.2-1.2zm4 2.2v1.6h5v-1.6z"/>',
    'settings-f': '<path fill-rule="evenodd" d="M8.6 2h2.8l.4 2.2 1.3.7 2.1-.8 1.4 2.4-1.7 1.5v1.5l1.7 1.5-1.4 2.4-2.1-.8-1.3.7-.4 2.2H8.6l-.4-2.2-1.3-.7-2.1.8-1.4-2.4 1.7-1.5V8l-1.7-1.5 1.4-2.4 2.1.8 1.3-.7zM10 7.3a2.7 2.7 0 1 0 0 5.4 2.7 2.7 0 0 0 0-5.4z"/>',
    'import-f': '<path d="M9 2.5h2v7.6l2.6-2.6 1.4 1.4-5 5-5-5 1.4-1.4L9 10.1z"/><path d="M3 13h2v2.5h10V13h2v3.5c0 .6-.4 1-1 1H4c-.6 0-1-.4-1-1z"/>',
    'pencil-f': '<path d="m13.3 2.6 4.1 4.1-9.7 9.7-4.6.5.5-4.6z"/>',
    'plus-f': '<path d="M9 3.5h2V9h5.5v2H11v5.5H9V11H3.5V9H9z"/>',
    'flag-f': '<path d="M4 2.5h1.8v.9h9.5l-2 3.9 2 3.9H5.8V17.5H4z"/>',
    'users-f': '<circle cx="7.2" cy="6.3" r="3"/><path d="M1.8 16c0-3 2.4-5.2 5.4-5.2s5.4 2.2 5.4 5.2z"/><circle cx="14" cy="7" r="2.4"/><path d="M13.6 10.9c2.6 0 4.6 1.9 4.6 4.6V16h-4.3c0-2-.4-3.5-1.6-4.9z"/>',
    'coin-f': '<path fill-rule="evenodd" d="M10 2.5a7.5 7.5 0 1 1 0 15 7.5 7.5 0 0 1 0-15zm.9 3.3H9.1v1.1C7.8 7.2 7 8.1 7 9.2c0 1.4 1.1 1.9 2.6 2.3 1 .2 1.4.5 1.4.9s-.4.7-1.1.7c-.8 0-1.5-.3-2-.8l-.9 1.3c.5.5 1.3.8 2.1.9v1.1h1.8v-1.2c1.3-.3 2-1.2 2-2.2 0-1.5-1.1-2-2.6-2.3-1-.2-1.4-.4-1.4-.8 0-.4.4-.6 1-.6.6 0 1.2.2 1.7.6l.9-1.3c-.5-.4-1-.7-1.6-.8z"/>',
    'code-f': '<path d="M6.6 4.6 8 6 4 10l4 4-1.4 1.4L1.2 10zM13.4 4.6 12 6l4 4-4 4 1.4 1.4 5.4-5.4z"/>',
    'book-f': '<path d="M4 2.5h11.5v12H5.2c-.4 0-.7.3-.7.7s.3.8.7.8h10.3v1.5H5.2C3.9 17.5 3 16.5 3 15.2V3.5c0-.6.4-1 1-1z"/>',
  };
  const svgs = Object.entries(filled).map(([k, v]) => `<symbol id="i-${k}" viewBox="0 0 20 20" fill="currentColor">${v}</symbol>`).join('') + Object.entries(sprite).map(([k, v]) => `<symbol id="i-${k}" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${v}</symbol>`).join('');
  document.body.insertAdjacentHTML('afterbegin', `<svg width="0" height="0" style="position:absolute" aria-hidden="true">${svgs}</svg>`);

  const I = (n, cls = 'ico') => `<svg class="${cls}"><use href="#i-${n}"/></svg>`;
  window.I = I;

  const side = document.querySelector('aside.sidebar[data-active]');
  if (!side) return;
  const active = side.dataset.active;
  const drop = side.dataset.drop;
  const r = (id, icon, label, opts = {}) => {
    const cls = ['row', opts.indent ? 'indent-' + opts.indent : '', id === active ? 'active' : '', id === drop ? 'drop-target' : ''].join(' ');
    const car = opts.caret === undefined ? '' : `<svg class="caret ${opts.caret ? 'open' : ''}"><use href="#i-caret"/></svg>`;
    const ic = !icon ? '' : icon.startsWith('e:') ? `<span class="emoji">${icon.slice(2)}</span>` : I(icon, 'ico' + (opts.tint ? ' ' + opts.tint : ''));
    return `<div class="${cls}">${car}${ic}<span class="label">${label}</span>${opts.right || ''}</div>`;
  };
  side.innerHTML = `
    <div class="ws"><span class="ws-mark">A</span><span class="ws-name">Acme, Inc<small>Bala P</small></span>${I('chev')}</div>
    ${r('home', 'home-f', 'Home')}
    ${r('search', 'search-f', 'Search', { right: '<span class="kbd">⌘K</span>' })}
    ${r('inbox', 'inbox-f', 'Inbox', { right: '<span class="badge">3</span>' })}
    ${r('starred', 'star-f', 'Starred')}
    ${r('templates', 'template-f', 'Templates')}
    <div class="side-label"><span>Folders</span>${I('plus')}</div>
    ${r('f-q1', 'flag-f', 'Q1 launch', { tint: 'c-purple' })}
    ${r('prd', '', 'Smart Reorder PRD', { indent: 1, caret: true })}
    ${r('research', '', 'Customer interviews', { indent: 2 })}
    ${r('metrics', '', 'Success metrics', { indent: 2 })}
    ${r('pricing', '', 'Pricing page', { indent: 1, right: '<span class="meta">HTML</span>' })}
    ${r('wordspec', '', 'Supplier API spec', { indent: 1 })}
    ${r('clients', 'users-f', 'Clients', { tint: 'c-green' })}
    ${r('finance', 'coin-f', 'Finance', { tint: 'c-orange' })}
    ${r('eng', 'code-f', 'Engineering', { tint: 'c-blue' })}
    ${r('handbook', 'book-f', 'Handbook', { tint: 'c-red', right: '<span class="meta">Shared</span>' })}
    ${r('newfolder', 'plus-f', 'New folder…')}
    <div class="side-foot">
      ${r('import', 'import-f', 'Import')}
      ${r('trash', 'trash-f', 'Trash')}
      ${r('settings', 'settings-f', 'Settings')}
    </div>`;
})();
