const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const BASE_DIR = path.join(__dirname, '..');
const PROFILES_DIR = path.join(BASE_DIR, 'profiles');
const DISABLED_DIR = path.join(PROFILES_DIR, 'disabled');
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36';
const EDGE_PATH = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';

if (!fs.existsSync(PROFILES_DIR)) fs.mkdirSync(PROFILES_DIR, { recursive: true });
if (!fs.existsSync(DISABLED_DIR)) fs.mkdirSync(DISABLED_DIR, { recursive: true });

// Active browser state (one at a time for login)
let activeBrowser = null;
let activeContext = null;
let activePage = null;
let activeProfileName = null;

function listProfiles() {
    const active = fs.readdirSync(PROFILES_DIR)
        .filter(f => f.endsWith('.json'))
        .map(f => ({
            name: path.parse(f).name,
            path: path.join(PROFILES_DIR, f),
            enabled: true,
            size: fs.statSync(path.join(PROFILES_DIR, f)).size,
            modified: fs.statSync(path.join(PROFILES_DIR, f)).mtime
        }));

    const disabled = fs.readdirSync(DISABLED_DIR)
        .filter(f => f.endsWith('.json'))
        .map(f => ({
            name: path.parse(f).name,
            path: path.join(DISABLED_DIR, f),
            enabled: false,
            size: fs.statSync(path.join(DISABLED_DIR, f)).size,
            modified: fs.statSync(path.join(DISABLED_DIR, f)).mtime
        }));

    return [...active, ...disabled];
}

function getActiveProfiles() {
    return fs.readdirSync(PROFILES_DIR)
        .filter(f => f.endsWith('.json'))
        .map(f => ({
            name: path.parse(f).name,
            path: path.join(PROFILES_DIR, f)
        }));
}

async function launchBrowser(profileName) {
    if (activeBrowser) {
        try { await activeBrowser.close(); } catch (e) { }
        activeBrowser = null; activeContext = null; activePage = null;
    }

    // Kill lingering Edge debug instances
    try {
        require('child_process').execSync('taskkill /F /IM msedge.exe 2>nul', { stdio: 'ignore' });
    } catch (e) { }
    await new Promise(r => setTimeout(r, 1000));

    activeProfileName = profileName;

    const tempProfileDir = path.join(BASE_DIR, 'edge_profiles', profileName);
    if (!fs.existsSync(tempProfileDir)) fs.mkdirSync(tempProfileDir, { recursive: true });

    const DEBUG_PORT = 9222;
    const { spawn } = require('child_process');
    const edgeProcess = spawn(EDGE_PATH, [
        `--remote-debugging-port=${DEBUG_PORT}`,
        `--user-data-dir=${tempProfileDir}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--start-maximized',
        'https://grok.com/'
    ], { detached: true, stdio: 'ignore' });
    edgeProcess.unref();

    await new Promise(r => setTimeout(r, 3000));

    activeBrowser = await chromium.connectOverCDP(`http://localhost:${DEBUG_PORT}`);
    activeContext = activeBrowser.contexts()[0];
    activePage = activeContext.pages()[0];

    return { pid: edgeProcess.pid, port: DEBUG_PORT };
}

async function saveProfile(profileName) {
    if (!activeContext) throw new Error('No active browser session');
    const name = profileName || activeProfileName;
    if (!name) throw new Error('No profile name');

    const filePath = path.join(PROFILES_DIR, `${name}.json`);
    await activeContext.storageState({ path: filePath });
    return { name, path: filePath };
}

async function closeBrowser() {
    if (activeBrowser) {
        try { await activeBrowser.close(); } catch (e) { }
        activeBrowser = null; activeContext = null; activePage = null; activeProfileName = null;
    }
    try {
        require('child_process').execSync('taskkill /F /IM msedge.exe 2>nul', { stdio: 'ignore' });
    } catch (e) { }
}

async function checkProfileStatus(profileName) {
    let browser = null;
    try {
        browser = await chromium.launch({ headless: true, channel: 'msedge' });
        const filePath = path.join(PROFILES_DIR, `${profileName}.json`);
        if (!fs.existsSync(filePath)) {
            const disPath = path.join(DISABLED_DIR, `${profileName}.json`);
            if (!fs.existsSync(disPath)) return { status: 'MISSING' };
        }

        const actualPath = fs.existsSync(path.join(PROFILES_DIR, `${profileName}.json`))
            ? path.join(PROFILES_DIR, `${profileName}.json`)
            : path.join(DISABLED_DIR, `${profileName}.json`);

        const context = await browser.newContext({
            storageState: actualPath,
            userAgent: USER_AGENT
        });
        const page = await context.newPage();
        await page.goto('https://grok.com/', { waitUntil: 'domcontentloaded', timeout: 30000 });
        await new Promise(r => setTimeout(r, 3000));

        const isLoggedIn = await page.evaluate(() => {
            const editor = document.querySelector('div.tiptap.ProseMirror');
            const loginBtns = document.querySelectorAll('a[href*="sign-in"], button:has-text("Log in")');
            return editor !== null && loginBtns.length === 0;
        });

        await browser.close();
        return { status: isLoggedIn ? 'LOGGED_IN' : 'LOGGED_OUT' };
    } catch (e) {
        if (browser) await browser.close().catch(() => { });
        return { status: 'ERROR', message: e.message };
    }
}

function toggleProfile(profileName, enable) {
    const srcDir = enable ? DISABLED_DIR : PROFILES_DIR;
    const destDir = enable ? PROFILES_DIR : DISABLED_DIR;
    const srcPath = path.join(srcDir, `${profileName}.json`);
    const destPath = path.join(destDir, `${profileName}.json`);

    if (!fs.existsSync(srcPath)) throw new Error(`Profile not found in ${enable ? 'disabled' : 'active'}`);
    fs.renameSync(srcPath, destPath);
    return { name: profileName, enabled: enable };
}

function deleteProfile(profileName) {
    const activePath = path.join(PROFILES_DIR, `${profileName}.json`);
    const disabledPath = path.join(DISABLED_DIR, `${profileName}.json`);
    if (fs.existsSync(activePath)) fs.unlinkSync(activePath);
    else if (fs.existsSync(disabledPath)) fs.unlinkSync(disabledPath);
    else throw new Error('Profile not found');
}

module.exports = {
    PROFILES_DIR,
    listProfiles,
    getActiveProfiles,
    launchBrowser,
    saveProfile,
    closeBrowser,
    checkProfileStatus,
    toggleProfile,
    deleteProfile
};
