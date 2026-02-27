const express = require('express');
const http = require('http');
const { WebSocketServer } = require('ws');
const path = require('path');
const fs = require('fs');
const multer = require('multer');

const profiles = require('./core/profiles');
const promptsManager = require('./core/prompts');
const GrokGenerator = require('./core/generator');

const app = express();
const server = http.createServer(app);
const wss = new WebSocketServer({ server });
const PORT = 3000;

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const upload = multer({ dest: path.join(__dirname, 'tmp') });

// Generator instance
const generator = new GrokGenerator();

// In-memory prompt queue (each item has text + per-prompt config)
let promptQueue = [];
const QUEUE_FILE = path.join(__dirname, 'prompt_queue.json');

// Load saved queue on startup
if (fs.existsSync(QUEUE_FILE)) {
    try { promptQueue = JSON.parse(fs.readFileSync(QUEUE_FILE, 'utf8')); } catch (e) { }
}

function saveQueue() {
    try { fs.writeFileSync(QUEUE_FILE, JSON.stringify(promptQueue, null, 2)); } catch (e) { }
}

const GALLERY_FILE = path.join(__dirname, 'gallery.json');
let galleryData = [];
if (fs.existsSync(GALLERY_FILE)) {
    try { galleryData = JSON.parse(fs.readFileSync(GALLERY_FILE, 'utf8')); } catch (e) { }
}
function saveGallery() {
    try { fs.writeFileSync(GALLERY_FILE, JSON.stringify(galleryData, null, 2)); } catch (e) { }
}

// Broadcast WebSocket
function broadcast(type, data) {
    const msg = JSON.stringify({ type, data, timestamp: Date.now() });
    wss.clients.forEach(client => {
        if (client.readyState === 1) client.send(msg);
    });
}

// Generator events
generator.on('log', d => broadcast('log', d));
generator.on('started', d => broadcast('started', d));
generator.on('finished', d => broadcast('finished', d));
generator.on('stopped', d => broadcast('stopped', d));
generator.on('completed', d => {
    galleryData.push({ ...d, timestamp: Date.now() });
    saveGallery();
    broadcast('completed', d);
});
generator.on('failed', d => broadcast('failed', d));
generator.on('skipped', d => broadcast('skipped', d));
generator.on('status-update', d => broadcast('status-update', d));
generator.on('queue-updated', () => saveQueue());

// ==========================================
// PROFILE ROUTES
// ==========================================
app.get('/api/profiles', (req, res) => {
    try { res.json(profiles.listProfiles()); }
    catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/profiles/launch', async (req, res) => {
    try {
        const { name } = req.body;
        if (!name) return res.status(400).json({ error: 'Profile name required' });
        const result = await profiles.launchBrowser(name);
        res.json({ success: true, ...result });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/profiles/save', async (req, res) => {
    try {
        const { name } = req.body;
        const result = await profiles.saveProfile(name);
        res.json({ success: true, ...result });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/profiles/close', async (req, res) => {
    try { await profiles.closeBrowser(); res.json({ success: true }); }
    catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/profiles/check', async (req, res) => {
    try {
        const { name } = req.body;
        if (!name) return res.status(400).json({ error: 'Profile name required' });
        const result = await profiles.checkProfileStatus(name);
        res.json(result);
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/profiles/toggle', (req, res) => {
    try {
        const { name, enable } = req.body;
        res.json(profiles.toggleProfile(name, enable));
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.delete('/api/profiles/:name', (req, res) => {
    try { profiles.deleteProfile(req.params.name); res.json({ success: true }); }
    catch (e) { res.status(500).json({ error: e.message }); }
});

// Profile import (for VPS — upload session .json)
app.post('/api/profiles/import', upload.single('file'), (req, res) => {
    try {
        const name = req.body.name;
        if (!name) return res.status(400).json({ error: 'Profile name required' });
        if (!req.file) return res.status(400).json({ error: 'JSON file required' });

        const content = fs.readFileSync(req.file.path, 'utf8');
        // Validate it's valid JSON
        JSON.parse(content);

        const destPath = path.join(__dirname, 'profiles', `${name}.json`);
        fs.copyFileSync(req.file.path, destPath);
        fs.unlinkSync(req.file.path);
        res.json({ success: true, name, path: destPath });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// ==========================================
// PROMPT QUEUE ROUTES (per-prompt config)
// ==========================================
app.get('/api/queue', (req, res) => {
    res.json(promptQueue);
});

// Add single prompt with config
app.post('/api/queue/add', (req, res) => {
    try {
        const { text, mode, aspectRatio, resolution, duration } = req.body;
        if (!text) return res.status(400).json({ error: 'Prompt text required' });

        promptQueue.push({
            text,
            source: 'single',
            promptIndex: promptQueue.length + 1,
            mode: mode || 'Video',
            aspectRatio: aspectRatio || '16:9',
            resolution: resolution || '480p',
            duration: duration || '6s',
            globalRetryCount: 0
        });
        saveQueue();
        res.json({ success: true, count: promptQueue.length });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

// Import prompts from file (with default config)
app.post('/api/queue/import', upload.single('file'), (req, res) => {
    try {
        if (!req.file) return res.status(400).json({ error: 'File required' });
        const content = fs.readFileSync(req.file.path, 'utf8');
        const filename = path.parse(req.file.originalname).name;

        // Also save to prompts dir for reference
        promptsManager.uploadPromptFile(req.file.originalname, content);

        const parsed = promptsManager.parsePromptContent(content);
        const defMode = req.body.defaultMode || 'Video';
        const defAspect = req.body.defaultAspectRatio || '16:9';
        const defResolution = req.body.defaultResolution || '480p';
        const defDuration = req.body.defaultDuration || '6s';

        parsed.forEach((text, i) => {
            promptQueue.push({
                text,
                source: filename,
                promptIndex: i + 1,
                mode: defMode,
                aspectRatio: defAspect,
                resolution: defResolution,
                duration: defDuration,
                globalRetryCount: 0
            });
        });

        fs.unlinkSync(req.file.path);
        saveQueue();
        res.json({ success: true, added: parsed.length, total: promptQueue.length });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

// Update single queue item field
app.post('/api/queue/update', (req, res) => {
    try {
        const { index, field, value } = req.body;
        if (index < 0 || index >= promptQueue.length) return res.status(400).json({ error: 'Invalid index' });
        if (['mode', 'aspectRatio', 'resolution', 'duration'].includes(field)) {
            promptQueue[index][field] = value;
            saveQueue();
        }
        res.json({ success: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

// Remove queue item
app.post('/api/queue/remove', (req, res) => {
    try {
        const { index } = req.body;
        if (index < 0 || index >= promptQueue.length) return res.status(400).json({ error: 'Invalid index' });
        promptQueue.splice(index, 1);
        saveQueue();
        res.json({ success: true, count: promptQueue.length });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

// ==========================================
// LEGACY PROMPT FILE ROUTES
// ==========================================
app.get('/api/prompts', (req, res) => {
    try { res.json(promptsManager.listPromptFiles()); }
    catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/prompts/:basename', (req, res) => {
    try {
        const data = promptsManager.getPromptFile(req.params.basename);
        if (!data) return res.status(404).json({ error: 'Not found' });
        res.json(data);
    } catch (e) { res.status(500).json({ error: e.message }); }
});

// ==========================================
// GENERATOR ROUTES
// ==========================================
app.get('/api/generate/status', (req, res) => {
    res.json(generator.getStatus());
});

app.post('/api/generate/start', async (req, res) => {
    try {
        if (generator.running) {
            return res.json({ success: true, message: 'Already running' });
        }
        if (promptQueue.length === 0) return res.status(400).json({ error: 'No prompts in queue' });
        const settings = req.body;
        // Pass queue to generator by reference so it can mutate it and add new dynamic items
        settings.promptQueue = promptQueue;
        res.json({ success: true, message: 'Generation starting...' });
        generator.start(settings).catch(e => {
            broadcast('log', { level: 'error', message: `Generator error: ${e.message}` });
        });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/generate/stop', (req, res) => {
    try { generator.stop(); res.json({ success: true }); }
    catch (e) { res.status(500).json({ error: e.message }); }
});

// ==========================================
// GALLERY ROUTES
// ==========================================
app.get('/api/gallery', (req, res) => {
    try {
        const sorted = [...galleryData].sort((a, b) => b.timestamp - a.timestamp);
        res.json(sorted);
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/gallery/file', (req, res) => {
    try {
        const relPath = req.query.path;
        if (!relPath) return res.status(400).send('Missing path parameter');

        const filePath = path.join(__dirname, relPath);
        // Basic directory traversal protection
        if (!filePath.startsWith(__dirname)) return res.status(403).send('Invalid path');

        if (!fs.existsSync(filePath)) return res.status(404).send('Not found');
        res.sendFile(filePath);
    } catch (e) { res.status(500).send(e.message); }
});

// ==========================================
// SPA FALLBACK
// ==========================================
app.use((req, res, next) => {
    if (!req.path.startsWith('/api/')) {
        res.sendFile(path.join(__dirname, 'public', 'index.html'));
    } else { next(); }
});

// ==========================================
// START SERVER
// ==========================================
server.listen(PORT, () => {
    console.log(`\n🚀 Grok Imagine Web App running at http://localhost:${PORT}\n`);
});
