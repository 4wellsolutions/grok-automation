const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const EventEmitter = require('events');
const prompts = require('./prompts');

const BASE_DIR = path.join(__dirname, '..');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

class GrokGenerator extends EventEmitter {
    constructor() {
        super();
        this.running = false;
        this.config = null;
        this.promptQueue = [];
        this.queueLock = false;
        this.stats = { completed: 0, failed: 0, skipped: 0, total: 0 };
        this.fileStatus = new Map();
        this.startTime = null;
        this.workers = [];
        this.activeTabs = new Map(); // windowIdx-tabSlot -> tabData
    }

    getStatus() {
        const tabs = {};
        for (const [key, tab] of this.activeTabs) {
            tabs[key] = {
                status: tab.status,
                progress: tab.progress || '',
                filename: tab.filename,
                promptIndex: tab.promptIndex,
                elapsed: tab.startTime ? Math.floor((Date.now() - tab.startTime) / 1000) : 0
            };
        }
        return {
            running: this.running,
            stats: { ...this.stats },
            remaining: this.promptQueue.length,
            elapsed: this.startTime ? Date.now() - this.startTime : 0,
            config: this.config,
            tabs
        };
    }

    async start(settings) {
        if (this.running) throw new Error('Generator already running');

        this.config = {
            mode: settings.mode || 'Video',
            duration: settings.duration || '6s',
            resolution: settings.resolution || '480p',
            aspectRatio: settings.aspectRatio || '16:9',
            maxTabs: settings.maxTabs || 1,
            maxWorkers: settings.maxWorkers || 0,
            overwrite: settings.overwrite !== false,
            pollMs: 5000,
            timeoutSeconds: 300,
            downloadTimeout: 60000,
            userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36',
            grokUrl: 'https://grok.com/imagine'
        };

        // Ensure both output dirs exist
        for (const d of ['Videos', 'Images']) {
            const p = path.join(BASE_DIR, d);
            if (!fs.existsSync(p)) fs.mkdirSync(p, { recursive: true });
        }

        // Use queue from server (per-prompt config) instead of loading from files
        const allPrompts = settings.promptQueue || [];
        if (allPrompts.length === 0) {
            this.emit('log', { level: 'warn', message: 'No prompts in queue. Add prompts first.' });
            return;
        }

        this.promptQueue = allPrompts;
        this.stats = { completed: 0, failed: 0, skipped: 0, total: allPrompts.length };
        this.initFileTracking(allPrompts);

        const profiles = require('./profiles').getActiveProfiles();
        if (profiles.length === 0) {
            this.emit('log', { level: 'warn', message: 'No active profiles. Create profiles first.' });
            return;
        }

        this.running = true;
        this.startTime = Date.now();
        this.emit('started', { prompts: allPrompts.length, profiles: profiles.length, config: this.config });
        this.emit('log', { level: 'info', message: `Starting generation: ${allPrompts.length} prompts, ${profiles.length} profiles` });

        const maxConcurrency = this.config.maxWorkers > 0 ? this.config.maxWorkers : profiles.length;
        const profileQueue = [...profiles];

        const workerFn = async (workerId) => {
            while (profileQueue.length > 0 && this.running) {
                const profile = profileQueue.shift();
                if (!profile) break;
                this.emit('log', { level: 'info', message: `[Worker ${workerId}] Starting profile: ${profile.name}` });
                try {
                    await this.runOneWindow(profile, workerId);
                } catch (e) {
                    this.emit('log', { level: 'error', message: `[Worker ${workerId}] Error: ${e.message}` });
                }
            }
        };

        const workerPromises = [];
        const actualWorkers = Math.min(maxConcurrency, profiles.length);
        for (let i = 1; i <= actualWorkers; i++) {
            workerPromises.push(workerFn(i));
        }

        await Promise.allSettled(workerPromises);

        this.running = false;
        this.emit('finished', { ...this.stats, elapsed: Date.now() - this.startTime });
        this.emit('log', { level: 'info', message: `Finished: ${this.stats.completed}✅ ${this.stats.failed}❌ ${this.stats.skipped}⏭️` });
    }

    stop() {
        this.running = false;
        this.emit('log', { level: 'warn', message: 'Stop requested — finishing current tasks...' });
        this.emit('stopped', this.stats);
    }

    // ==========================================
    // INTERNAL METHODS
    // ==========================================

    initFileTracking(allPrompts) {
        this.fileStatus.clear();
        const counts = {};
        for (const p of allPrompts) {
            counts[p.filename] = (counts[p.filename] || 0) + 1;
        }
        for (const [fn, total] of Object.entries(counts)) {
            this.fileStatus.set(fn, { total, completed: 0, failed: 0, skipped: 0 });
        }
    }

    async getNextPrompt(profileName) {
        while (this.queueLock) await sleep(10);
        this.queueLock = true;

        try {
            for (let i = 0; i < this.promptQueue.length; i++) {
                const prompt = this.promptQueue[i];
                if (prompt.failedProfiles && prompt.failedProfiles.includes(profileName)) continue;

                if (!this.config.overwrite && this.checkOutputExists(prompt.source || prompt.filename, prompt.promptIndex, prompt.mode)) {
                    this.stats.skipped++;
                    const fn = prompt.source || prompt.filename || 'single';
                    const status = this.fileStatus.get(fn);
                    if (status) { status.skipped++; this.checkAndMoveFile(fn); }
                    this.promptQueue.splice(i, 1);
                    i--;
                    this.emit('skipped', { filename: fn, promptIndex: prompt.promptIndex });
                    this.emit('queue-updated');
                    this.emitStatusUpdate();
                    continue;
                }

                const selected = this.promptQueue.splice(i, 1)[0];
                this.emit('queue-updated');
                this.queueLock = false;
                return selected;
            }
        } catch (e) { }

        this.queueLock = false;
        return null;
    }

    checkOutputExists(filename, promptIndex, mode) {
        const ext = mode === 'Image' ? '.png' : '.mp4';
        const dir = mode === 'Image' ? path.join(BASE_DIR, 'Images') : path.join(BASE_DIR, 'Videos');
        return fs.existsSync(path.join(dir, filename || 'single', `${promptIndex}${ext}`));
    }

    checkAndMoveFile(filename) {
        const status = this.fileStatus.get(filename);
        if (!status) return;
        const processed = status.completed + status.failed + status.skipped;
        if (processed >= status.total) {
            const srcPath = path.join(prompts.PROMPTS_DIR, `${filename}.txt`);
            if (fs.existsSync(srcPath)) {
                const successDir = path.join(prompts.PROMPTS_DIR, 'success');
                if (!fs.existsSync(successDir)) fs.mkdirSync(successDir, { recursive: true });
                try { fs.renameSync(srcPath, path.join(successDir, `${filename}.txt`)); } catch (e) { }
            }
        }
    }

    emitStatusUpdate() {
        this.emit('status-update', this.getStatus());
    }

    // ==========================================
    // POPUP HANDLER
    // ==========================================
    async handlePopup(page) {
        try {
            const btns = [
                page.locator('button:has-text("Accept")').first(),
                page.locator('button:has-text("I agree")').first(),
                page.locator('button:has-text("Got it")').first(),
                page.locator('div[role="dialog"] button:has-text("Close")').first(),
            ];
            for (const btn of btns) {
                if (await btn.count() > 0 && await btn.isVisible()) {
                    await btn.click({ force: true });
                    await sleep(500);
                    return true;
                }
            }
        } catch (e) { }
        return false;
    }

    // ==========================================
    // CONFIGURE SETTINGS
    // ==========================================
    async configureGrokSettings(page, wIdx, tIdx, promptConfig) {
        const mode = promptConfig.mode || this.config.mode;
        const duration = promptConfig.duration || this.config.duration;
        const resolution = promptConfig.resolution || this.config.resolution;
        const aspectRatio = promptConfig.aspectRatio || this.config.aspectRatio;

        try {
            await this.handlePopup(page);

            let opened = false;
            const ariaBtn = page.locator('button[aria-label="Settings"]');
            if (await ariaBtn.count() > 0 && await ariaBtn.isVisible({ timeout: 5000 }).catch(() => false)) {
                await ariaBtn.click();
                opened = true;
            }
            if (!opened) {
                const fallback = page.locator('button').filter({ hasText: /Video|Image/ }).filter({ has: page.locator('svg') }).last();
                if (await fallback.count() > 0 && await fallback.isVisible({ timeout: 5000 }).catch(() => false)) {
                    await fallback.click();
                    opened = true;
                }
            }
            if (!opened) return;

            await sleep(1000);

            // Mode toggle (per-prompt)
            try {
                const modeBtn = page.locator('button[role="menuitemradio"]').filter({ hasText: mode }).first();
                if (await modeBtn.count() > 0 && await modeBtn.isVisible({ timeout: 3000 }).catch(() => false)) {
                    const checked = await modeBtn.getAttribute('aria-checked');
                    if (checked !== 'true') await modeBtn.click();
                    await sleep(500);
                }
            } catch (e) { }

            // Video-specific settings (per-prompt)
            if (mode === 'Video') {
                for (const label of [duration, resolution]) {
                    try {
                        const btn = page.locator(`button[aria-label="${label}"]`);
                        if (await btn.count() > 0 && await btn.isVisible({ timeout: 3000 }).catch(() => false)) {
                            await btn.click();
                            await sleep(300);
                        }
                    } catch (e) { }
                }
            }

            // Aspect ratio (per-prompt)
            try {
                const arBtn = page.locator(`button[aria-label="${aspectRatio}"]`);
                if (await arBtn.count() > 0 && await arBtn.isVisible({ timeout: 3000 }).catch(() => false)) {
                    await arBtn.click();
                    await sleep(300);
                }
            } catch (e) { }

            await page.keyboard.press('Escape').catch(() => { });
            await sleep(500);
        } catch (e) {
            this.emit('log', { level: 'warn', message: `[W${wIdx}][T${tIdx}] Settings warning: ${e.message}` });
        }
    }

    // ==========================================
    // SUBMIT PROMPT
    // ==========================================
    async submitPrompt(page, text, wIdx, tIdx) {
        await this.handlePopup(page);

        let filled = false;
        // Tiptap editor
        try {
            const editor = page.locator('div.tiptap.ProseMirror').first();
            if (await editor.count() > 0 && await editor.isVisible({ timeout: 10000 })) {
                await editor.click();
                await sleep(300);
                await page.keyboard.press('Control+a');
                await sleep(100);
                await page.keyboard.press('Backspace');
                await sleep(100);
                await page.keyboard.type(text, { delay: 5 });
                filled = true;
            }
        } catch (e) { }

        // Contenteditable fallback
        if (!filled) {
            try {
                const ce = page.locator('div[contenteditable="true"]').last();
                if (await ce.count() > 0) {
                    await ce.click({ timeout: 5000 });
                    await sleep(300);
                    await page.keyboard.press('Control+a');
                    await page.keyboard.press('Backspace');
                    await page.keyboard.type(text, { delay: 5 });
                    filled = true;
                }
            } catch (e) { }
        }

        if (!filled) throw new Error('No input element found');

        await sleep(500);

        // Submit
        let submitted = false;
        try {
            const submitBtn = page.locator('form button[type="submit"], button[aria-label="Submit"]').first();
            if (await submitBtn.count() > 0 && await submitBtn.isVisible({ timeout: 5000 }).catch(() => false)) {
                await submitBtn.click();
                submitted = true;
            }
        } catch (e) { }

        if (!submitted) {
            try {
                const allBtns = page.locator('button:has(svg)');
                const count = await allBtns.count();
                if (count > 0) { await allBtns.nth(count - 1).click({ timeout: 5000 }); submitted = true; }
            } catch (e) { }
        }

        if (!submitted) {
            await page.keyboard.press('Enter');
            submitted = true;
        }

        await sleep(2000);
    }

    // ==========================================
    // STATUS DETECTION
    // ==========================================
    async getGenerationStatus(page, mode) {
        try {
            mode = mode || this.config.mode;
            return await page.evaluate((mode) => {
                const result = { status: 'pending', progress: '' };

                if (mode === 'Video') {
                    const sdVideo = document.querySelector('video#sd-video');
                    if (sdVideo) {
                        const src = sdVideo.getAttribute('src') || '';
                        if (src.includes('assets.grok.com') && src.includes('generated_video.mp4')) {
                            const style = sdVideo.getAttribute('style') || '';
                            if (!style.includes('visibility: hidden')) {
                                result.status = 'complete';
                                result.videoUrl = src;
                                return result;
                            }
                        }
                    }
                    const dlBtn = document.querySelector('button[aria-label="Download"]');
                    if (dlBtn) {
                        const vid = document.querySelector('video#sd-video');
                        if (vid && vid.src && vid.src.includes('assets.grok.com')) {
                            result.status = 'complete';
                            result.videoUrl = vid.src;
                            return result;
                        }
                    }
                }

                if (mode === 'Image') {
                    const imgs = document.querySelectorAll('img');
                    for (let i = imgs.length - 1; i >= 0; i--) {
                        const img = imgs[i];
                        const src = img.src || '';
                        if (src.includes('assets.grok.com') && (src.includes('generated') || src.includes('preview'))) {
                            const rect = img.getBoundingClientRect();
                            if (rect.width > 150 && rect.height > 150) {
                                result.status = 'complete';
                                result.imageUrl = src;
                                return result;
                            }
                        }
                    }
                    const dlBtn = document.querySelector('button[aria-label="Download"]');
                    if (dlBtn) { result.status = 'complete'; return result; }
                }

                const allText = document.body.innerText || '';
                if (/failed to generate|unable to generate|something went wrong|violated.*policy|content policy/i.test(allText)) {
                    result.status = 'failed';
                    return result;
                }

                const progressBars = document.querySelectorAll('[class*="progress"], [role="progressbar"]');
                for (const bar of progressBars) {
                    const style = bar.getAttribute('style') || '';
                    const m = style.match(/width:\s*([\d.]+)%/);
                    if (m) { result.progress = m[1] + '%'; result.status = 'generating'; return result; }
                }

                const pctMatch = allText.match(/(\d{1,3})\s*%/);
                if (pctMatch && parseInt(pctMatch[1]) <= 100) {
                    result.progress = pctMatch[1] + '%';
                    result.status = 'generating';
                    return result;
                }

                if (window.location.pathname !== '/imagine' && window.location.pathname.length > '/imagine'.length) {
                    result.status = 'generating';
                    return result;
                }

                return result;
            }, mode);
        } catch (e) {
            return { status: 'error', progress: '' };
        }
    }

    // ==========================================
    // EXTRACT OUTPUT URL
    // ==========================================
    async extractOutput(page, wIdx, tIdx, promptData) {
        try {
            if (page.isClosed()) return null;
            const mode = promptData.mode || this.config.mode;
            const filename = promptData.source || promptData.filename || 'single';
            const promptIndex = promptData.promptIndex;
            const ext = mode === 'Image' ? '.png' : '.mp4';
            let targetUrl = null;

            if (mode === 'Video') {
                targetUrl = await page.evaluate(() => {
                    const sd = document.querySelector('video#sd-video');
                    if (sd) {
                        const src = sd.getAttribute('src') || '';
                        if (src.includes('assets.grok.com') && src.includes('generated_video.mp4')) return src;
                    }
                    const vids = document.querySelectorAll('video');
                    for (let i = vids.length - 1; i >= 0; i--) {
                        if (vids[i].src && vids[i].src.includes('assets.grok.com')) return vids[i].src;
                    }
                    return null;
                });

                if (!targetUrl) {
                    await sleep(3000);
                    targetUrl = await page.evaluate(() => {
                        const sd = document.querySelector('video#sd-video');
                        return sd && sd.src && sd.src.includes('assets.grok.com') ? sd.src : null;
                    });
                }
            } else if (mode === 'Image') {
                targetUrl = await page.evaluate(() => {
                    const imgs = document.querySelectorAll('img');
                    for (let i = imgs.length - 1; i >= 0; i--) {
                        const src = imgs[i].src || '';
                        if (src.includes('assets.grok.com') && (src.includes('generated') || src.includes('preview'))) {
                            const rect = imgs[i].getBoundingClientRect();
                            if (rect.width > 150 && rect.height > 150) return src;
                        }
                    }
                    return null;
                });
            }

            if (targetUrl) {
                this.emit('log', { level: 'info', message: `[W${wIdx}][T${tIdx}] Downloading ${mode} from: ${targetUrl.substring(0, 50)}...` });

                const now = new Date();
                const yyyy = now.getFullYear().toString();
                const mm = String(now.getMonth() + 1).padStart(2, '0');
                const dd = String(now.getDate()).padStart(2, '0');
                const hh = String(now.getHours()).padStart(2, '0');

                const baseFolder = mode === 'Image' ? 'Images' : 'Videos';
                const relPath = path.posix.join(baseFolder, yyyy, mm, dd, hh);
                const fullDir = path.join(BASE_DIR, relPath);

                if (!fs.existsSync(fullDir)) {
                    fs.mkdirSync(fullDir, { recursive: true });
                }

                const outFilename = `${filename}_${promptIndex}_${now.getTime()}${ext}`;
                const fullPath = path.join(fullDir, outFilename);
                let downloaded = false;

                // 1. Try Native Playwright Download first (Most Reliable for large videos)
                try {
                    const downloadBtn = page.locator('button[aria-label="Download"]').first();
                    if (await downloadBtn.count() > 0 && await downloadBtn.isVisible({ timeout: 5000 }).catch(() => false)) {
                        this.emit('log', { level: 'info', message: `[W${wIdx}][T${tIdx}] Clicking Download button natively...` });
                        const downloadPromise = page.waitForEvent('download', { timeout: 120000 }).catch(() => null);
                        await downloadBtn.click();
                        const download = await downloadPromise;
                        if (download) {
                            await download.saveAs(fullPath);
                            downloaded = true;
                        }
                    }
                } catch (e) {
                    this.emit('log', { level: 'warn', message: `[W${wIdx}][T${tIdx}] Native download failed: ${e.message}` });
                }

                // 2. Fallback to API Fetch (Converted to blob URL click to prevent Node CDP crash with huge videos)
                if (!downloaded) {
                    try {
                        this.emit('log', { level: 'info', message: `[W${wIdx}][T${tIdx}] Forcing blob download injection...` });
                        const downloadPromise = page.waitForEvent('download', { timeout: 120000 }).catch(() => null);

                        await page.evaluate(async (url) => {
                            const res = await fetch(url);
                            if (!res.ok) throw new Error('HTTP ' + res.status);
                            const blob = await res.blob();
                            const blobUrl = URL.createObjectURL(blob);
                            const a = document.createElement('a');
                            a.style.display = 'none';
                            a.href = blobUrl;
                            a.download = 'generated_media';
                            document.body.appendChild(a);
                            a.click();
                            setTimeout(() => {
                                document.body.removeChild(a);
                                URL.revokeObjectURL(blobUrl);
                            }, 5000); // give time for download to initiate
                        }, targetUrl);

                        const download = await downloadPromise;
                        if (download) {
                            await download.saveAs(fullPath);
                            downloaded = true;
                        } else {
                            this.emit('log', { level: 'warn', message: `[W${wIdx}][T${tIdx}] Blob download event never fired` });
                        }
                    } catch (e) {
                        this.emit('log', { level: 'error', message: `[W${wIdx}][T${tIdx}] Fallback fetch failed: ${e.message}` });
                    }
                }

                if (downloaded) {
                    const serverPath = path.posix.join(baseFolder, yyyy, mm, dd, hh, outFilename);
                    this.emit('log', { level: 'info', message: `[W${wIdx}][T${tIdx}] Saved to ${serverPath}` });
                    return `/api/gallery/file?path=${encodeURIComponent(serverPath)}`;
                }
            }

            return null;
        } catch (e) {
            this.emit('log', { level: 'error', message: `[W${wIdx}][T${tIdx}] Extraction error: ${e.message}` });
            return null;
        }
    }

    // ==========================================
    // WINDOW RUNNER
    // ==========================================
    async runOneWindow(profile, windowIdx) {
        let browser;
        try {
            browser = await chromium.launch({
                headless: false,
                channel: 'msedge',
                args: ['--start-maximized', '--disable-blink-features=AutomationControlled', '--no-first-run', '--no-default-browser-check'],
                ignoreDefaultArgs: ['--enable-automation']
            });

            const context = await browser.newContext({
                storageState: profile.path,
                viewport: null,
                userAgent: this.config.userAgent
            });

            const anchor = await context.newPage();
            await anchor.goto('about:blank');

            // Tab workers
            const tabPromises = [];
            for (let t = 1; t <= this.config.maxTabs; t++) {
                tabPromises.push(this.tabWorker(context, profile.name, windowIdx, t));
            }
            await Promise.all(tabPromises);

            await browser.close();
        } catch (e) {
            this.emit('log', { level: 'error', message: `[W${windowIdx}] Critical: ${e.message}` });
            if (browser) await browser.close().catch(() => { });
        }
    }

    async tabWorker(context, profileName, wIdx, tIdx) {
        let reusable = null;

        while (this.running) {
            const prompt = await this.getNextPrompt(profileName);
            if (!prompt) break;

            const tabKey = `${wIdx}-${tIdx}`;
            const promptSource = prompt.source || prompt.filename || 'single';
            this.emit('log', { level: 'info', message: `[W${wIdx}][T${tIdx}] Loading: ${promptSource} #${prompt.promptIndex} [${prompt.mode || 'Video'} ${prompt.aspectRatio || '16:9'} ${prompt.resolution || '480p'}]` });

            let page;
            try {
                page = reusable && !reusable.isClosed() ? reusable : await context.newPage();
                await page.goto(this.config.grokUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
                await sleep(3000);
                await this.handlePopup(page);
                await this.configureGrokSettings(page, wIdx, tIdx, prompt);
                await this.submitPrompt(page, prompt.text, wIdx, tIdx);
            } catch (e) {
                this.emit('log', { level: 'error', message: `[W${wIdx}][T${tIdx}] Setup failed: ${e.message}` });
                reusable = null;
                if (prompt.globalRetryCount < 3) {
                    prompt.globalRetryCount++;
                    prompt.failedProfiles = prompt.failedProfiles || [];
                    if (!prompt.failedProfiles.includes(profileName)) prompt.failedProfiles.push(profileName);
                    this.promptQueue.push(prompt);
                }
                await sleep(2000);
                continue;
            }

            const tabData = {
                status: 'pending', progress: '', filename: promptSource,
                promptIndex: prompt.promptIndex, startTime: Date.now(),
                lastProgressTime: Date.now(), page, mode: prompt.mode
            };
            this.activeTabs.set(tabKey, tabData);
            this.emitStatusUpdate();

            // Poll until done
            let finalStatus = 'pending';
            while (this.running) {
                await sleep(this.config.pollMs);
                try {
                    if (!page.isClosed()) {
                        await this.handlePopup(page);
                        const result = await this.getGenerationStatus(page, prompt.mode);
                        tabData.status = result.status;
                        tabData.progress = result.progress || '';
                        this.emitStatusUpdate();
                    } else {
                        tabData.status = 'error';
                        reusable = null;
                    }
                } catch (e) {
                    tabData.status = 'error';
                }

                if (tabData.status === 'generating' || tabData.status === 'complete') {
                    tabData.lastProgressTime = Date.now();
                }

                const elapsed = (Date.now() - (tabData.lastProgressTime || tabData.startTime)) / 1000;
                const timeout = tabData.status === 'generating' ? this.config.timeoutSeconds * 2 : this.config.timeoutSeconds;
                if (elapsed > timeout && tabData.status !== 'complete') tabData.status = 'failed';

                if (['complete', 'failed', 'error'].includes(tabData.status)) {
                    finalStatus = tabData.status;
                    break;
                }
            }

            // Handle result
            if (finalStatus === 'complete') {
                const outputUrl = await this.extractOutput(page, wIdx, tIdx, prompt);
                if (outputUrl) {
                    this.stats.completed++;
                    const s = this.fileStatus.get(promptSource);
                    if (s) { s.completed++; this.checkAndMoveFile(promptSource); }
                    this.emit('completed', { filename: promptSource, promptIndex: prompt.promptIndex, url: outputUrl, mode: prompt.mode });
                } else {
                    this.stats.failed++;
                    const s = this.fileStatus.get(promptSource);
                    if (s) { s.failed++; this.checkAndMoveFile(promptSource); }
                    this.emit('failed', { filename: promptSource, promptIndex: prompt.promptIndex, reason: 'Failed to extract URL' });
                }
                reusable = page;
            } else {
                this.stats.failed++;
                const s = this.fileStatus.get(promptSource);
                if (s) { s.failed++; this.checkAndMoveFile(promptSource); }
                this.emit('failed', { filename: promptSource, promptIndex: prompt.promptIndex, reason: finalStatus });
                reusable = page && !page.isClosed() ? page : null;

                if (prompt.globalRetryCount < 3) {
                    prompt.globalRetryCount++;
                    prompt.failedProfiles = prompt.failedProfiles || [];
                    if (!prompt.failedProfiles.includes(profileName)) prompt.failedProfiles.push(profileName);
                    this.promptQueue.push(prompt);
                }
            }

            this.activeTabs.delete(tabKey);
            this.emitStatusUpdate();
        }

        if (reusable && !reusable.isClosed()) await reusable.close().catch(() => { });
    }
}

module.exports = GrokGenerator;
