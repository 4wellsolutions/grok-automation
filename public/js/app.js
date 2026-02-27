// ==========================================
// GROK IMAGINE — FRONTEND APP
// ==========================================

const state = {
    defaults: {
        mode: 'Video',
        duration: '6s',
        resolution: '480p',
        aspectRatio: '16:9',
        overwrite: true
    }
};

let ws = null;

// ==========================================
// WEBSOCKET
// ==========================================
function connectWS() {
    const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    ws = new WebSocket(`${protocol}//${location.host}`);
    ws.onopen = () => {
        document.querySelector('#wsStatus').innerHTML = '<span class="ws-dot connected"></span><span>Connected</span>';
    };
    ws.onclose = () => {
        document.querySelector('#wsStatus').innerHTML = '<span class="ws-dot disconnected"></span><span>Disconnected</span>';
        setTimeout(connectWS, 2000);
    };
    ws.onmessage = (event) => {
        const { type, data } = JSON.parse(event.data);
        switch (type) {
            case 'log': addLogEntry(data.level, data.message); break;
            case 'status-update': updateDashboard(data); break;
            case 'started':
                document.getElementById('startBtn').style.display = 'none';
                document.getElementById('stopBtn').style.display = '';
                document.getElementById('genStatusText').textContent = `Running: ${data.prompts} prompts, ${data.profiles} profiles`;
                break;
            case 'finished':
            case 'stopped':
                document.getElementById('startBtn').style.display = '';
                document.getElementById('stopBtn').style.display = 'none';
                document.getElementById('genStatusText').textContent = type === 'finished' ? 'Generation complete' : 'Stopped';
                break;
            case 'completed':
                addLogEntry('info', `✅ Completed: ${data.filename} #${data.promptIndex}`);
                refreshDashboard();
                break;
            case 'failed':
                addLogEntry('warn', `❌ Failed: ${data.filename} #${data.promptIndex}${data.reason ? ' (' + data.reason + ')' : ''}`);
                break;
        }
    };
}

// ==========================================
// API
// ==========================================
async function api(url, method = 'GET', body = null) {
    const opts = { method, headers: { 'Content-Type': 'application/json' } };
    if (body) opts.body = JSON.stringify(body);
    const res = await fetch(url, opts);
    return res.json();
}

// ==========================================
// NAVIGATION
// ==========================================
document.querySelectorAll('.nav-item').forEach(item => {
    item.addEventListener('click', (e) => {
        e.preventDefault();
        const page = item.dataset.page;
        document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
        item.classList.add('active');
        document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
        document.getElementById(`page-${page}`).classList.add('active');
        if (page === 'profiles') loadProfiles();
        if (page === 'prompts') loadPromptQueue();
        if (page === 'gallery') loadGallery();
        if (page === 'dashboard') refreshDashboard();
    });
});

// ==========================================
// DASHBOARD
// ==========================================
function updateDashboard(data) {
    if (data.stats) {
        document.getElementById('stat-total').textContent = data.stats.total || 0;
        document.getElementById('stat-completed').textContent = data.stats.completed || 0;
        document.getElementById('stat-failed').textContent = data.stats.failed || 0;
        document.getElementById('stat-remaining').textContent = data.remaining || 0;
    }
    const container = document.getElementById('workersContainer');
    const promptsContainer = document.getElementById('promptsWorkersContainer');
    const tabs = data.tabs || {};
    const keys = Object.keys(tabs);
    document.getElementById('workerCount').textContent = `${keys.length} active`;

    if (keys.length === 0) {
        container.innerHTML = '<div class="empty-state" style="grid-column: 1 / -1;">No active workers. Start generation to see progress here.</div>';
        if (promptsContainer) promptsContainer.innerHTML = '';
        return;
    }

    const htmlSnippet = keys.map(key => {
        const tab = tabs[key];
        const progressNum = tab.progress ? parseFloat(tab.progress) : (tab.status === 'complete' ? 100 : 0);

        return `
        <div class="grok-container-wrapper" style="max-width:480px;">
            <div class="grok-card">
                <div class="grok-card-bg"></div>
                ${tab.status === 'generating' ? `
                <div class="grok-pill">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 2v4m0 12v4M4.93 4.93l2.83 2.83m8.48 8.48l2.83 2.83M2 12h4m12 0h4M4.93 19.07l2.83-2.83m8.48-8.48l2.83-2.83"><animateTransform attributeName="transform" type="rotate" from="0 12 12" to="360 12 12" dur="2s" repeatCount="indefinite"/></path></svg>
                    Generating ${Math.round(progressNum)}%
                </div>` : `
                <div class="grok-pill" style="background:rgba(220,38,38,0.85);">${tab.status}</div>`}
            </div>
            <div class="grok-prompt-text">${tab.filename} #${tab.promptIndex}</div>
        </div>`;
    }).join('');

    container.innerHTML = htmlSnippet;
    if (promptsContainer) promptsContainer.innerHTML = htmlSnippet;
}

function renderCompletedCards(items) {
    const container = document.getElementById('completedContainer');
    const promptsContainer = document.getElementById('promptsCompletedContainer');

    if (!items || items.length === 0) {
        container.innerHTML = '<div class="empty-state" style="grid-column: 1 / -1;">No completed generations yet.</div>';
        if (promptsContainer) promptsContainer.innerHTML = '<div class="empty-state" style="grid-column: 1 / -1;">No completed generations yet.</div>';
        return;
    }

    // Dashboard gets newest 12
    const displayItems = items.slice(0, 12);
    // Prompts gets newest 10
    const promptsDisplayItems = items.slice(0, 10);

    const generateCardsHTML = (currItems) => currItems.map(item => {
        const mediaHtml = item.mode === 'Video'
            ? `<video src="${item.url}" controls muted preload="metadata"></video>`
            : `<img src="${item.url}">`;

        return `
        <div class="grok-container-wrapper" style="max-width:560px;">
            <div class="grok-video-wrapper">
                ${mediaHtml}
                <div class="grok-actions">
                    <button class="grok-action-btn" title="Download" onclick="forceDownload('${item.url}', '${item.filename}_${item.promptIndex}')">
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
                    </button>
                    <button class="grok-action-btn" title="Open Link" onclick="window.open('${item.url}', '_blank')">
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>
                    </button>
                </div>
            </div>
            <div class="grok-prompt-text">${item.filename} #${item.promptIndex} (${item.mode})</div>
            <div style="margin-top:8px; font-size:11px; word-break:break-all;">
                <a href="${item.url}" target="_blank" style="color:#2563eb; text-decoration:none;">🔗 ${item.url}</a>
            </div>
        </div>`;
    }).join('');

    container.innerHTML = generateCardsHTML(displayItems);
    if (promptsContainer) promptsContainer.innerHTML = generateCardsHTML(promptsDisplayItems);
}

async function forceDownload(url, filenameName) {
    try {
        const res = await fetch(url);
        const blob = await res.blob();
        const ext = res.headers.get('content-type').includes('video') ? '.mp4' : '.png';
        const blobUrl = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = blobUrl;
        a.download = filenameName + ext;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(blobUrl);
    } catch (e) {
        window.open(url, '_blank');
    }
}

async function refreshDashboard() {
    try { const data = await api('/api/generate/status'); updateDashboard(data); } catch (e) { }
    try { const gData = await api('/api/gallery'); renderCompletedCards(gData); } catch (e) { }
}

// ==========================================
// LOG
// ==========================================
function addLogEntry(level, message) {
    const container = document.getElementById('logContainer');
    const entry = document.createElement('div');
    entry.className = `log-entry ${level}`;
    entry.textContent = `[${new Date().toLocaleTimeString()}] ${message}`;
    container.appendChild(entry);
    container.scrollTop = container.scrollHeight;
    while (container.children.length > 200) container.removeChild(container.firstChild);
}

function clearLog() { document.getElementById('logContainer').innerHTML = ''; }

// ==========================================
// PROFILES
// ==========================================
function showProfileTab(tab) {
    document.getElementById('profileTab-browser').style.display = tab === 'browser' ? '' : 'none';
    document.getElementById('profileTab-import').style.display = tab === 'import' ? '' : 'none';
    document.getElementById('tab-browser').classList.toggle('active', tab === 'browser');
    document.getElementById('tab-import').classList.toggle('active', tab === 'import');
}

async function loadProfiles() {
    const data = await api('/api/profiles');
    const list = document.getElementById('profilesList');
    if (!data || data.length === 0) { list.innerHTML = '<div class="empty-state">No profiles yet. Create one above.</div>'; return; }
    list.innerHTML = data.map(p => `
    <div class="profile-item">
      <div>
        <span class="profile-name">${p.name}</span>
        <span class="profile-meta"> · ${(p.size / 1024).toFixed(1)} KB · ${new Date(p.modified).toLocaleDateString()}</span>
      </div>
      <div class="profile-actions">
        <span class="badge ${p.enabled ? 'badge-success' : 'badge-danger'}">${p.enabled ? 'Active' : 'Disabled'}</span>
        <button class="btn btn-sm btn-ghost" onclick="checkProfile('${p.name}')">Check</button>
        <button class="btn btn-sm btn-ghost" onclick="toggleProfileState('${p.name}', ${!p.enabled})">${p.enabled ? 'Disable' : 'Enable'}</button>
        <button class="btn btn-sm btn-ghost text-danger" onclick="deleteProfileItem('${p.name}')">Delete</button>
      </div>
    </div>`).join('');
}

async function launchProfile() {
    const name = document.getElementById('newProfileName').value.trim();
    if (!name) return alert('Enter a profile name');
    try {
        await api('/api/profiles/launch', 'POST', { name });
        document.getElementById('profileActions').style.display = 'flex';
        document.getElementById('profileStatus').textContent = 'Edge opened — log in to Grok, then click Save';
    } catch (e) { alert('Launch failed: ' + e.message); }
}

async function saveProfile() {
    const name = document.getElementById('newProfileName').value.trim();
    try {
        await api('/api/profiles/save', 'POST', { name });
        document.getElementById('profileStatus').textContent = '✅ Profile saved!';
        document.getElementById('profileStatus').className = 'text-success';
        loadProfiles();
    } catch (e) { alert('Save failed: ' + e.message); }
}

async function closeProfile() {
    await api('/api/profiles/close', 'POST');
    document.getElementById('profileActions').style.display = 'none';
    document.getElementById('profileStatus').textContent = '';
}

async function importProfile() {
    const name = document.getElementById('importProfileName').value.trim();
    const fileInput = document.getElementById('importProfileFile');
    if (!name) return alert('Enter a profile name');
    if (!fileInput.files.length) return alert('Select a .json file');

    const formData = new FormData();
    formData.append('name', name);
    formData.append('file', fileInput.files[0]);
    try {
        const res = await fetch('/api/profiles/import', { method: 'POST', body: formData });
        const data = await res.json();
        if (data.success) { alert('✅ Profile imported!'); loadProfiles(); }
        else alert('Import failed: ' + (data.error || 'Unknown'));
    } catch (e) { alert('Import failed: ' + e.message); }
}

async function checkProfile(name) {
    const result = await api('/api/profiles/check', 'POST', { name });
    alert(`${name}: ${result.status}`);
}

async function toggleProfileState(name, enable) {
    await api('/api/profiles/toggle', 'POST', { name, enable });
    loadProfiles();
}

async function deleteProfileItem(name) {
    if (!confirm(`Delete profile "${name}"?`)) return;
    await api(`/api/profiles/${name}`, 'DELETE');
    loadProfiles();
}

// ==========================================
// PROMPTS — SINGLE + FILE + QUEUE
// ==========================================
async function addSinglePrompt() {
    const text = document.getElementById('singlePromptText').value.trim();
    if (!text) return alert('Enter prompt text');

    const promptData = {
        text,
        mode: document.getElementById('sp-mode').value,
        aspectRatio: document.getElementById('sp-aspect').value,
        resolution: document.getElementById('sp-resolution').value,
        duration: document.getElementById('sp-duration').value
    };

    await api('/api/queue/add', 'POST', promptData);
    document.getElementById('singlePromptText').value = '';
    loadPromptQueue();
    autoStartGeneration();
}

async function loadPromptQueue() {
    const data = await api('/api/queue');
    const list = document.getElementById('promptQueueList');
    const countEl = document.getElementById('promptQueueCount');

    if (!data || data.length === 0) {
        list.innerHTML = '<div class="empty-state">No prompts in queue. Add a prompt above or import a file.</div>';
        countEl.textContent = '0 prompts';
        return;
    }

    countEl.textContent = `${data.length} prompts`;

    list.innerHTML = data.map((p, i) => `
    <div class="prompt-item">
      <div class="prompt-info">
        <span class="prompt-name">${p.source || 'single'} ${p.promptIndex ? '#' + p.promptIndex : '#' + (i + 1)}</span>
        <span class="prompt-text-preview">${escapeHtml(p.text.substring(0, 120))}${p.text.length > 120 ? '...' : ''}</span>
        <div class="prompt-config-badges">
          <span class="config-badge">${p.mode || 'Video'}</span>
          <span class="config-badge">${p.aspectRatio || '16:9'}</span>
          <span class="config-badge">${p.resolution || '480p'}</span>
          <span class="config-badge">${p.duration || '6s'}</span>
        </div>
      </div>
      <div style="display:flex;gap:6px;align-items:center;">
        <select onchange="updateQueueItem(${i},'aspectRatio',this.value)" style="padding:4px 6px;font-size:11px;border:1px solid #e2e5ea;border-radius:4px;background:#fff;">
          ${['16:9', '9:16', '1:1', '3:2', '2:3'].map(v => `<option value="${v}" ${p.aspectRatio === v ? 'selected' : ''}>${v}</option>`).join('')}
        </select>
        <select onchange="updateQueueItem(${i},'resolution',this.value)" style="padding:4px 6px;font-size:11px;border:1px solid #e2e5ea;border-radius:4px;background:#fff;">
          ${['480p', '720p'].map(v => `<option value="${v}" ${p.resolution === v ? 'selected' : ''}>${v}</option>`).join('')}
        </select>
        <button class="btn btn-sm btn-ghost text-danger" onclick="removeQueueItem(${i})">✕</button>
      </div>
    </div>`).join('');
}

async function updateQueueItem(index, field, value) {
    await api('/api/queue/update', 'POST', { index, field, value });
}

async function removeQueueItem(index) {
    await api('/api/queue/remove', 'POST', { index });
    loadPromptQueue();
}

function escapeHtml(str) {
    return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// File upload
const uploadZone = document.getElementById('uploadZone');
const fileInput = document.getElementById('fileInput');
uploadZone.addEventListener('click', () => fileInput.click());
uploadZone.addEventListener('dragover', (e) => { e.preventDefault(); uploadZone.classList.add('dragover'); });
uploadZone.addEventListener('dragleave', () => uploadZone.classList.remove('dragover'));
uploadZone.addEventListener('drop', async (e) => {
    e.preventDefault(); uploadZone.classList.remove('dragover');
    for (const file of e.dataTransfer.files) await uploadPromptFile(file);
    loadPromptQueue();
    autoStartGeneration();
});
fileInput.addEventListener('change', async () => {
    for (const file of fileInput.files) await uploadPromptFile(file);
    fileInput.value = '';
    loadPromptQueue();
    autoStartGeneration();
});

async function uploadPromptFile(file) {
    const formData = new FormData();
    formData.append('file', file);
    // Pass defaults for file-imported prompts
    formData.append('defaultMode', state.defaults.mode);
    formData.append('defaultAspectRatio', state.defaults.aspectRatio);
    formData.append('defaultResolution', state.defaults.resolution);
    formData.append('defaultDuration', state.defaults.duration);
    await fetch('/api/queue/import', { method: 'POST', body: formData });
}

// ==========================================
// GENERATE
// ==========================================
function toggleSetting(btn, key) {
    const group = btn.parentElement;
    group.querySelectorAll('.btn-toggle').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    let value = btn.dataset.value;
    if (value === 'true') value = true;
    if (value === 'false') value = false;
    state.defaults[key] = value;
}

async function autoStartGeneration() {
    const settings = {
        ...state.defaults,
        maxTabs: parseInt(document.getElementById('maxTabs').value) || 1,
        maxWorkers: parseInt(document.getElementById('maxWorkers').value) || 0
    };
    try {
        const res = await fetch('/api/generate/start', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(settings)
        });
        const data = await res.json();
        if (data.success && data.message === 'Generation starting...') {
            document.getElementById('startBtn').style.display = 'none';
            document.getElementById('stopBtn').style.display = '';
            document.getElementById('genStatusText').textContent = 'Starting...';
        }
    } catch (e) { console.warn('Auto start failed: ', e); }
}

async function startGeneration() {
    const settings = {
        ...state.defaults,
        maxTabs: parseInt(document.getElementById('maxTabs').value) || 1,
        maxWorkers: parseInt(document.getElementById('maxWorkers').value) || 0
    };
    try {
        await api('/api/generate/start', 'POST', settings);
        document.getElementById('startBtn').style.display = 'none';
        document.getElementById('stopBtn').style.display = '';
        document.getElementById('genStatusText').textContent = 'Starting...';
        // Switch to dashboard
        document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
        document.querySelector('[data-page="dashboard"]').classList.add('active');
        document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
        document.getElementById('page-dashboard').classList.add('active');
    } catch (e) { alert('Start failed: ' + e.message); }
}

async function stopGeneration() {
    await api('/api/generate/stop', 'POST');
    document.getElementById('genStatusText').textContent = 'Stopping...';
}

// ==========================================
// GALLERY
// ==========================================
async function loadGallery() {
    let data = await api('/api/gallery');
    const grid = document.getElementById('galleryGrid');
    const title = document.getElementById('galleryCountHeader');

    // Filters
    const fMode = document.getElementById('filterMode').value;
    const fAspect = document.getElementById('filterAspect').value;
    const fRes = document.getElementById('filterRes').value;
    const fDur = document.getElementById('filterDur').value;

    if (fMode !== 'All') data = data.filter(i => i.mode === fMode);
    if (fAspect !== 'All') data = data.filter(i => i.aspectRatio === fAspect);
    if (fRes !== 'All') data = data.filter(i => i.resolution === fRes);
    if (fDur !== 'All') data = data.filter(i => i.duration === fDur);

    title.textContent = `Generated Files (${data.length})`;

    if (!data || data.length === 0) {
        grid.innerHTML = '<div class="empty-state" style="grid-column: 1 / -1;">No generated files match your filters.</div>';
        return;
    }

    // Reuse the exact same gorgeous Grok cards from the dashboard instead of the old thumbnails
    grid.innerHTML = data.map(item => {
        const mediaHtml = item.mode === 'Video'
            ? `<video src="${item.url}" controls muted preload="metadata"></video>`
            : `<img src="${item.url}">`;

        return `
        <div class="grok-container-wrapper" style="max-width:560px;">
            <div class="grok-video-wrapper">
                ${mediaHtml}
                <div class="grok-actions">
                    <button class="grok-action-btn" title="Download" onclick="forceDownload('${item.url}', '${item.filename}_${item.promptIndex}')">
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
                    </button>
                    <button class="grok-action-btn" title="Open Link" onclick="window.open('${item.url}', '_blank')">
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>
                    </button>
                </div>
            </div>
            <div class="grok-prompt-text">${item.filename} #${item.promptIndex} (${item.mode})</div>
            <div style="margin-top:8px; font-size:11px; color:#6b7280;">
                ${new Date(item.timestamp).toLocaleString()}<br>
                Res: ${item.resolution || 'N/A'} | AR: ${item.aspectRatio || 'N/A'} | Dur: ${item.duration || 'N/A'}
            </div>
            <div style="margin-top:4px; font-size:11px; word-break:break-all;">
                <a href="${item.url}" target="_blank" style="color:#2563eb; text-decoration:none;">🔗 ${item.url}</a>
            </div>
        </div>`;
    }).join('');
}

// ==========================================
// INIT
// ==========================================
connectWS();
refreshDashboard();
