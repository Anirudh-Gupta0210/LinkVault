(() => {
  'use strict';

  const form = document.querySelector('#link-form');
  const nameInput = document.querySelector('#link-name');
  const urlInput = document.querySelector('#link-url');
  const coverInput = document.querySelector('#link-cover-url');
  const coverFileInput = document.querySelector('#link-cover-file');
  const addButton = document.querySelector('#add-button');
  const searchInput = document.querySelector('#search-input');
  const domainFilter = document.querySelector('#domain-filter');
  const dateFilter = document.querySelector('#date-filter');
  const sortFilter = document.querySelector('#sort-filter');
  const clearFiltersButton = document.querySelector('#clear-filters');
  const installButton = document.querySelector('#install-button');
  const linksGrid = document.querySelector('#links-grid');
  const dailyPicks = document.querySelector('#daily-picks');
  const emptyState = document.querySelector('#empty-state');
  const emptyTitle = document.querySelector('#empty-title');
  const emptyCopy = document.querySelector('#empty-copy');
  const emptyAction = document.querySelector('#empty-action');
  const linkCount = document.querySelector('#link-count');
  const resultsLabel = document.querySelector('#results-label');
  const syncStatus = document.querySelector('#sync-status');
  const syncLabel = document.querySelector('#sync-label');
  const toastRegion = document.querySelector('#toast-region');

  let links = [];
  let client = null;
  let realtimeChannel = null;
  let loadFailed = false;
  let editingId = null;
  let deferredInstallPrompt = null;

  const today = new Date();
  document.querySelector('#footer-year').textContent = today.getFullYear();
  const dayStamp = document.querySelector('#day-stamp');
  dayStamp.dateTime = today.toISOString();
  dayStamp.textContent = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'short', day: 'numeric' }).format(today);

  function notify(message, isError = false) {
    const toast = document.createElement('div');
    toast.className = `toast${isError ? ' error' : ''}`;
    toast.textContent = message;
    toastRegion.append(toast);
    window.setTimeout(() => {
      toast.classList.add('hide');
      window.setTimeout(() => toast.remove(), 220);
    }, 3400);
  }

  function isInstalled() {
    return window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  }

  function isAppleMobile() {
    return /iphone|ipad|ipod/i.test(navigator.userAgent)
      || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  }

  if (isInstalled()) installButton.hidden = true;

  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    deferredInstallPrompt = event;
  });

  installButton.addEventListener('click', async () => {
    if (deferredInstallPrompt) {
      deferredInstallPrompt.prompt();
      const { outcome } = await deferredInstallPrompt.userChoice;
      deferredInstallPrompt = null;
      notify(outcome === 'accepted' ? 'LinkVault is being installed.' : 'You can install LinkVault later from the browser menu.');
      return;
    }

    if (isInstalled()) {
      installButton.hidden = true;
      notify('LinkVault is already installed.');
    } else if (isAppleMobile()) {
      notify('To add LinkVault on iPhone or iPad, tap Share, then Add to Home Screen.');
    } else {
      notify('Open your browser menu and choose Install app or Add to Home Screen.');
    }
  });

  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    installButton.hidden = true;
    notify('LinkVault was added to your device.');
  });

  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./service-worker.js', { scope: './' })
        .catch((error) => console.error('LinkVault offline support could not start:', error));
    });
  }

  function setStatus(message, state = '') {
    syncLabel.textContent = message;
    syncStatus.className = `sync-status ${state}`.trim();
  }

  function normalizeUrl(value) {
    const candidate = value.trim();
    if (!candidate) throw new Error('Enter a website URL.');
    const withProtocol = /^[a-zA-Z][a-zA-Z\d+.-]*:\/\//.test(candidate)
      ? candidate
      : `https://${candidate}`;
    let parsed;
    try { parsed = new URL(withProtocol); } catch { throw new Error('That URL doesn’t look right. Check it and try again.'); }
    if (!['http:', 'https:'].includes(parsed.protocol) || !parsed.hostname.includes('.')) {
      throw new Error('Enter a valid website address, like example.com.');
    }
    return parsed.href;
  }

  function domainOf(url) {
    try { return new URL(url).hostname.replace(/^www\./i, ''); } catch { return url; }
  }

  function faviconUrl(url) {
    try {
      const host = new URL(url).hostname;
      return `https://www.google.com/s2/favicons?domain=${encodeURIComponent(host)}&sz=64`;
    } catch { return ''; }
  }

  function escapeText(value) {
    const span = document.createElement('span');
    span.textContent = value;
    return span.innerHTML.replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function safeHref(value) {
    try {
      const parsed = new URL(value);
      return ['http:', 'https:'].includes(parsed.protocol) ? parsed.href : '#';
    } catch {
      return '#';
    }
  }

  async function uploadCover(file) {
    if (!file) return '';
    if (!file.type.startsWith('image/')) throw new Error('Choose an image file.');
    if (file.size > 5 * 1024 * 1024) throw new Error('Cover images must be 5 MB or smaller.');
    const extension = file.name.includes('.') ? file.name.split('.').pop().replace(/[^a-zA-Z0-9]/g, '').toLowerCase() : 'image';
    const filePath = `${crypto.randomUUID()}.${extension || 'image'}`;
    const { data, error } = await client.storage.from('game-covers').upload(filePath, file, {
      cacheControl: '31536000',
      contentType: file.type,
      upsert: false
    });
    if (error) throw error;
    return client.storage.from('game-covers').getPublicUrl(data.path).data.publicUrl;
  }

  function renderDailyPicks() {
    dailyPicks.replaceChildren();
    const picks = links.slice(0, 3);
    if (picks.length === 0) {
      dailyPicks.innerHTML = `
        <div class="daily-empty">
          <span class="daily-empty-tile">+</span>
          <div><strong>Your first pick is waiting.</strong><p>Save a link and it will appear here for the whole group. <a href="#add-link">Add a link ↗</a></p></div>
        </div>`;
      return;
    }

    picks.forEach((link, index) => {
      const favicon = faviconUrl(link.url);
      const coverUrl = link.cover_url ? safeHref(link.cover_url) : '';
      const previewUrl = coverUrl && coverUrl !== '#' ? coverUrl : favicon;
      const hasCover = Boolean(coverUrl && coverUrl !== '#');
      const card = document.createElement('a');
      card.className = `daily-card daily-card-${index + 1}`;
      card.href = safeHref(link.url);
      card.target = '_blank';
      card.rel = 'noopener noreferrer';
      card.setAttribute('aria-label', `Open ${link.name} in a new tab`);
      card.innerHTML = `
        <span class="daily-number">0${index + 1}</span>
        <span class="daily-thumb${hasCover ? ' has-cover' : ''}">${previewUrl ? `<img src="${escapeText(previewUrl)}" alt="" loading="lazy">` : ''}<span class="daily-initial" ${previewUrl ? 'hidden' : ''}>${escapeText((link.name || '?').trim().charAt(0).toUpperCase())}</span></span>
        <span class="daily-card-copy"><span class="daily-tag">RECENT FIND</span><strong>${escapeText(link.name)}</strong><small>${escapeText(domainOf(link.url))}</small></span>
        <span class="daily-arrow" aria-hidden="true">↗</span>`;
      const image = card.querySelector('img');
      if (image) image.addEventListener('error', () => { image.remove(); card.querySelector('.daily-initial').hidden = false; }, { once: true });
      dailyPicks.append(card);
    });
  }

  function updateDomainOptions() {
    const selected = domainFilter.value;
    const uniqueDomains = new Map();
    links.forEach((link) => {
      const label = domainOf(link.url);
      uniqueDomains.set(label.toLowerCase(), label);
    });

    domainFilter.replaceChildren(new Option('All domains', ''));
    [...uniqueDomains.entries()]
      .sort((a, b) => a[1].localeCompare(b[1]))
      .forEach(([value, label]) => domainFilter.add(new Option(label, value)));

    domainFilter.value = uniqueDomains.has(selected) ? selected : '';
  }

  function matchesDateFilter(link, filter) {
    if (!filter) return true;
    if (!link.created_at) return false;
    const created = new Date(link.created_at);
    if (Number.isNaN(created.getTime())) return false;
    const now = new Date();
    if (filter === 'today') {
      return created.getFullYear() === now.getFullYear()
        && created.getMonth() === now.getMonth()
        && created.getDate() === now.getDate();
    }
    const days = Number(filter);
    return created >= new Date(now.getTime() - days * 24 * 60 * 60 * 1000) && created <= now;
  }

  function render() {
    renderDailyPicks();
    updateDomainOptions();
    const query = searchInput.value.trim().toLowerCase();
    const selectedDomain = domainFilter.value;
    const selectedDate = dateFilter.value;
    const selectedSort = sortFilter.value;
    const hasFilters = Boolean(query || selectedDomain || selectedDate || selectedSort !== 'newest');
    const filtered = links.filter((link) => {
      const queryMatches = `${link.name} ${link.url}`.toLowerCase().includes(query);
      const domainMatches = !selectedDomain || domainOf(link.url).toLowerCase() === selectedDomain;
      return queryMatches && domainMatches && matchesDateFilter(link, selectedDate);
    });
    filtered.sort((a, b) => {
      if (selectedSort === 'name-asc') return a.name.localeCompare(b.name);
      if (selectedSort === 'name-desc') return b.name.localeCompare(a.name);
      const aTime = a.created_at ? new Date(a.created_at).getTime() : 0;
      const bTime = b.created_at ? new Date(b.created_at).getTime() : 0;
      return selectedSort === 'oldest' ? aTime - bTime : bTime - aTime;
    });
    linkCount.textContent = String(links.length);
    resultsLabel.textContent = hasFilters ? `Showing ${filtered.length} of ${links.length} links` : '';
    clearFiltersButton.hidden = !hasFilters;
    linksGrid.replaceChildren();

    filtered.forEach((link, index) => {
      const card = document.createElement('article');
      card.className = 'link-card';
      card.style.animationDelay = `${Math.min(index * 35, 280)}ms`;
      const favicon = faviconUrl(link.url);
      const coverUrl = link.cover_url ? safeHref(link.cover_url) : '';
      const hasCover = Boolean(coverUrl && coverUrl !== '#');
      const dateText = link.created_at
        ? new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(new Date(link.created_at))
        : 'Saved';
      const safeUrl = safeHref(link.url);
      const linkId = escapeText(String(link.id));

      if (String(link.id) === String(editingId)) {
        card.classList.add('is-editing');
        card.innerHTML = `
          <div class="edit-card-heading"><span class="section-kicker">EDIT SAVED LINK</span><button class="edit-cancel-x" type="button" data-action="cancel" data-id="${linkId}" aria-label="Cancel editing">×</button></div>
          <form class="edit-form" data-id="${linkId}">
            <label class="edit-field">Website name<input name="name" type="text" maxlength="100" value="${escapeText(link.name)}" required></label>
            <label class="edit-field">Website URL<input name="url" type="text" value="${escapeText(link.url)}" required></label>
            <label class="edit-field cover-field">Game cover image URL<input name="cover_url" type="url" value="${escapeText(link.cover_url || '')}" placeholder="Paste image URL"><span class="upload-or">or choose from your device</span><input name="cover_file" type="file" accept="image/*" aria-label="Choose a game cover image from your device"></label>
            <div class="edit-actions"><button class="save-edit" type="submit">Save changes</button><button class="cancel-edit" type="button" data-action="cancel" data-id="${linkId}">Cancel</button></div>
          </form>`;
        linksGrid.append(card);
        return;
      }

      card.innerHTML = `
        <div class="card-cover ${hasCover ? 'has-cover' : 'no-cover'}">
          ${hasCover ? `<img class="card-cover-image" src="${escapeText(coverUrl)}" alt="" loading="lazy">` : ''}
          <div class="card-cover-fallback" aria-hidden="true"><span class="cover-fallback-copy"><strong>${escapeText((link.name || '?').trim().charAt(0).toUpperCase())}</strong><small>DAILY PLAY</small></span><span class="cover-fallback-tiles"><i></i><i></i><i></i></span></div>
        </div>
        <div class="card-top">
          <span class="favicon-wrap">${favicon ? `<img src="${escapeText(favicon)}" alt="" loading="lazy">` : ''}<span class="favicon-fallback" ${favicon ? 'hidden' : ''}>${escapeText((link.name || '?').trim().charAt(0).toUpperCase())}</span></span>
          <div class="card-actions">
            <button class="icon-button edit" type="button" aria-label="Edit ${escapeText(link.name)}" title="Edit link" data-action="edit" data-id="${linkId}"><svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="m13.7 4.3 2 2m-9.9 9.9 2.9-.6 8.2-8.2a1.4 1.4 0 0 0-2-2l-8.2 8.2-.6 2.9ZM5 16.5h10" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
            <a class="icon-button open" href="${escapeText(safeUrl)}" target="_blank" rel="noopener noreferrer" aria-label="Open ${escapeText(link.name)} in a new tab" title="Open link"><svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M11.5 3.5h5v5m-.5-4.5-7 7" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/><path d="M15 10.5v4A1.5 1.5 0 0 1 13.5 16h-9A1.5 1.5 0 0 1 3 14.5v-9A1.5 1.5 0 0 1 4.5 4h4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg></a>
            <button class="icon-button delete" type="button" aria-label="Delete ${escapeText(link.name)}" title="Delete link" data-action="delete" data-id="${linkId}"><svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M4.5 6h11m-9.5 0 .7 10h7.6L15 6M8 6V4h4v2m-3 3v4m2-4v4" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
          </div>
        </div>
        <div class="card-copy"><h3 title="${escapeText(link.name)}">${escapeText(link.name)}</h3><span class="card-domain" title="${escapeText(link.url)}">${escapeText(domainOf(link.url))}</span></div>
        <div class="card-footer"><span>${escapeText(dateText)}</span><a class="visit-label" href="${escapeText(safeUrl)}" target="_blank" rel="noopener noreferrer">Visit site ↗</a></div>`;
      const coverImage = card.querySelector('.card-cover-image');
      if (coverImage) coverImage.addEventListener('error', () => {
        coverImage.remove();
        card.querySelector('.card-cover').classList.remove('has-cover');
        card.querySelector('.card-cover').classList.add('no-cover');
      }, { once: true });
      const faviconImage = card.querySelector('.favicon-wrap img');
      if (faviconImage) faviconImage.addEventListener('error', () => { faviconImage.remove(); card.querySelector('.favicon-fallback').hidden = false; }, { once: true });
      linksGrid.append(card);
    });

    const noLinks = links.length === 0;
    const noMatches = !noLinks && filtered.length === 0;
    emptyState.hidden = filtered.length !== 0;
    linksGrid.hidden = filtered.length === 0;
    if (noMatches) {
      emptyTitle.textContent = 'No matches yet.';
      emptyCopy.textContent = 'Try another search or adjust the filters to see more links.';
      emptyAction.hidden = true;
    } else if (noLinks && loadFailed) {
      emptyTitle.textContent = 'We couldn’t reach the vault.';
      emptyCopy.textContent = 'Check the Supabase settings in supabase.js and your connection, then refresh the page.';
      emptyAction.hidden = true;
    } else {
      emptyTitle.textContent = 'A fresh start.';
      emptyCopy.textContent = 'Your collection is waiting for its first good link. Add one above and it’ll be here for everyone.';
      emptyAction.hidden = false;
    }
  }

  async function loadLinks(showLoading = true) {
    if (showLoading) setStatus('Loading shared links', 'loading');
    const { data, error } = await client.from('links').select('*').order('created_at', { ascending: false });
    if (error) {
      loadFailed = true;
      setStatus('Could not sync · check setup', 'error');
      render();
      console.error('LinkVault fetch failed:', error.message);
      return;
    }
    loadFailed = false;
    links = data || [];
    setStatus('Everyone is in sync', 'connected');
    render();
  }

  function connectRealtime() {
    realtimeChannel = client.channel('public-links-changes')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'links' }, () => loadLinks(false))
      .subscribe((status) => {
        if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          setStatus('Live sync unavailable · refresh to update', 'error');
        }
      });
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!client) { notify('Connect Supabase first by adding your project details in supabase.js.', true); return; }
    const name = nameInput.value.trim();
    if (!name) { notify('Give this link a name so everyone can find it.', true); nameInput.focus(); return; }
    let url;
    try { url = normalizeUrl(urlInput.value); } catch (error) { notify(error.message, true); urlInput.focus(); return; }

    const rawCoverUrl = coverInput.value.trim();
    let coverUrl = '';
    if (rawCoverUrl) {
      try { coverUrl = normalizeUrl(rawCoverUrl); } catch (error) { notify(`Cover image: ${error.message}`, true); coverInput.focus(); return; }
    }
    addButton.disabled = true;
    addButton.querySelector('span').textContent = 'Saving…';
    const payload = { name, url };
    try {
      const uploadedCoverUrl = await uploadCover(coverFileInput.files[0]);
      if (uploadedCoverUrl) coverUrl = uploadedCoverUrl;
    } catch (error) {
      addButton.disabled = false;
      addButton.querySelector('span').textContent = 'Add link';
      notify(error.message.includes('Bucket not found') || error.message.includes('row-level security')
        ? 'Enable cover uploads with the Storage SQL in README.md, then try again.'
        : error.message || 'Could not upload the cover image.', true);
      return;
    }
    if (coverUrl) payload.cover_url = coverUrl;
    const { error } = await client.from('links').insert(payload);
    addButton.disabled = false;
    addButton.querySelector('span').textContent = 'Add link';
    if (error) {
      if (error.message.toLowerCase().includes('cover_url')) {
        notify('Run the cover art column SQL in README.md, then try again.', true);
        return;
      }
      notify(error.message.includes('row-level security') ? 'Supabase blocked this change. Check the public insert policy in README.md.' : 'Could not save this link. Check your connection and try again.', true);
      console.error('LinkVault insert failed:', error.message);
      return;
    }
    form.reset();
    nameInput.focus();
    notify('Link added to the shared vault.');
    await loadLinks(false);
  });

  searchInput.addEventListener('input', render);
  [domainFilter, dateFilter, sortFilter].forEach((filter) => filter.addEventListener('change', render));
  clearFiltersButton.addEventListener('click', () => {
    searchInput.value = '';
    domainFilter.value = '';
    dateFilter.value = '';
    sortFilter.value = 'newest';
    render();
  });
  document.addEventListener('keydown', (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault(); searchInput.focus(); searchInput.select();
    }
  });

  linksGrid.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-action]');
    if (!button) return;
    const link = links.find((item) => String(item.id) === button.dataset.id);
    if (!link) return;
    if (button.dataset.action === 'edit') {
      editingId = String(link.id);
      render();
      linksGrid.querySelector('.edit-form input[name="name"]')?.focus();
      return;
    }
    if (button.dataset.action === 'cancel') {
      editingId = null;
      render();
      return;
    }
    if (button.dataset.action === 'delete') {
      button.disabled = true;
      const { error } = await client.from('links').delete().eq('id', link.id);
      if (error) {
        button.disabled = false;
        notify('Could not delete this link. Check your connection and try again.', true);
        console.error('LinkVault delete failed:', error.message);
        return;
      }
      notify('Link removed from the shared vault.');
      await loadLinks(false);
    }
  });

  linksGrid.addEventListener('submit', async (event) => {
    const editForm = event.target.closest('.edit-form');
    if (!editForm) return;
    event.preventDefault();
    if (!client) { notify('Supabase is not connected. Check the project settings first.', true); return; }

    const link = links.find((item) => String(item.id) === editForm.dataset.id);
    if (!link) return;
    const name = editForm.elements.name.value.trim();
    if (!name) { notify('Website name can’t be empty.', true); editForm.elements.name.focus(); return; }
    let url;
    try { url = normalizeUrl(editForm.elements.url.value); } catch (error) { notify(error.message, true); editForm.elements.url.focus(); return; }

    const rawCoverUrl = editForm.elements.cover_url.value.trim();
    let coverUrl = '';
    if (rawCoverUrl) {
      try { coverUrl = normalizeUrl(rawCoverUrl); } catch (error) { notify(`Cover image: ${error.message}`, true); editForm.elements.cover_url.focus(); return; }
    }
    const saveButton = editForm.querySelector('.save-edit');
    saveButton.disabled = true;
    saveButton.textContent = 'Saving…';
    const payload = { name, url };
    try {
      const uploadedCoverUrl = await uploadCover(editForm.elements.cover_file.files[0]);
      if (uploadedCoverUrl) coverUrl = uploadedCoverUrl;
    } catch (error) {
      saveButton.disabled = false;
      saveButton.textContent = 'Save changes';
      notify(error.message.includes('Bucket not found') || error.message.includes('row-level security')
        ? 'Enable cover uploads with the Storage SQL in README.md, then try again.'
        : error.message || 'Could not upload the cover image.', true);
      return;
    }
    if ('cover_url' in link || coverUrl) payload.cover_url = coverUrl || null;
    const { error } = await client.from('links').update(payload).eq('id', link.id);
    if (error) {
      saveButton.disabled = false;
      saveButton.textContent = 'Save changes';
      const message = error.message.toLowerCase();
      const policyBlocked = message.includes('row-level security') || message.includes('permission denied');
      if (message.includes('cover_url')) {
        notify('Run the cover art column SQL in README.md, then try again.', true);
        return;
      }
      notify(policyBlocked ? 'Supabase is blocking edits. Run the update policy SQL from README.md.' : 'Could not update this link. Check your connection and try again.', true);
      console.error('LinkVault update failed:', error.message);
      return;
    }
    editingId = null;
    notify('Link updated in the shared vault.');
    await loadLinks(false);
  });

  const configReady = window.LINKVAULT_SUPABASE_URL && window.LINKVAULT_SUPABASE_ANON_KEY
    && !window.LINKVAULT_SUPABASE_URL.includes('YOUR_PROJECT_ID')
    && !window.LINKVAULT_SUPABASE_ANON_KEY.includes('YOUR_SUPABASE_');
  if (!window.supabase || !configReady) {
    setStatus('Supabase setup needed', 'error');
    loadFailed = true;
    render();
  } else {
    client = window.supabase.createClient(window.LINKVAULT_SUPABASE_URL, window.LINKVAULT_SUPABASE_ANON_KEY);
    loadLinks();
    connectRealtime();
  }
})();
