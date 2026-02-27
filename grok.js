const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");
const readlineSync = require('readline-sync');

// ==========================================
// 🛡️ GLOBAL CRASH PREVENTION 🛡️
// ==========================================
process.on('uncaughtException', (err) => {
  console.error(`\n🔥 [CRITICAL] Uncaught Exception: ${err.message}`);
});
process.on('unhandledRejection', (reason, promise) => {
  console.error(`\n🔥 [CRITICAL] Unhandled Rejection: ${reason.message || reason}`);
});

// ==========================================
// USER CONFIGURATION
// ==========================================
console.log('\n=== GROK IMAGINE GENERATOR ===\n');

const maxTabsInput = readlineSync.questionInt('How many tabs do you want to run in each window? ');
console.log(`\n▶️ Will run ${maxTabsInput} tabs per window.\n`);

// Generation Mode: Image or Video
console.log('Select Generation Mode:');
console.log('  1. Image');
console.log('  2. Video');
const genModeChoice = readlineSync.questionInt('\nEnter your choice (1 or 2): ');
let generationMode = 'Video';
if (genModeChoice === 1) {
  generationMode = 'Image';
  console.log('\n▶️ Selected: Image Generation\n');
} else {
  console.log('\n▶️ Selected: Video Generation\n');
}

// Video-specific options (only if Video mode selected)
let videoDuration = '6s';
let videoResolution = '480p';

if (generationMode === 'Video') {
  // Video Duration Selection
  console.log('Select Video Duration:');
  console.log('  1. 6 seconds');
  console.log('  2. 10 seconds');
  const durationChoice = readlineSync.questionInt('\nEnter your choice (1 or 2): ');
  if (durationChoice === 2) {
    videoDuration = '10s';
    console.log('\n▶️ Selected: 10 seconds\n');
  } else {
    console.log('\n▶️ Selected: 6 seconds\n');
  }

  // Resolution Selection
  console.log('Select Resolution:');
  console.log('  1. 480p');
  console.log('  2. 720p');
  const resolutionChoice = readlineSync.questionInt('\nEnter your choice (1 or 2): ');
  if (resolutionChoice === 2) {
    videoResolution = '720p';
    console.log('\n▶️ Selected: 720p\n');
  } else {
    console.log('\n▶️ Selected: 480p\n');
  }
}

// Aspect Ratio Selection (applies to both Image and Video)
console.log('Select Aspect Ratio:');
console.log('  1. 2:3 (Portrait)');
console.log('  2. 3:2 (Landscape)');
console.log('  3. 1:1 (Square)');
console.log('  4. 9:16 (Vertical)');
console.log('  5. 16:9 (Widescreen)');
const arChoice = readlineSync.questionInt('\nEnter your choice (1-5): ');
let aspectRatio = '16:9';
switch (arChoice) {
  case 1: aspectRatio = '2:3'; console.log('\n▶️ Selected: 2:3 (Portrait)\n'); break;
  case 2: aspectRatio = '3:2'; console.log('\n▶️ Selected: 3:2 (Landscape)\n'); break;
  case 3: aspectRatio = '1:1'; console.log('\n▶️ Selected: 1:1 (Square)\n'); break;
  case 4: aspectRatio = '9:16'; console.log('\n▶️ Selected: 9:16 (Vertical)\n'); break;
  case 5: aspectRatio = '16:9'; console.log('\n▶️ Selected: 16:9 (Widescreen)\n'); break;
  default: console.log('\n⚠️ Invalid choice. Defaulting to 16:9 (Widescreen)\n'); break;
}

// File Handling
console.log('File Handling:');
console.log('  1. Overwrite existing files');
console.log('  2. Skip existing files (resume mode)');
const overwriteChoice = readlineSync.questionInt('\nEnter your choice (1 or 2): ');
let overwriteMode = true;
if (overwriteChoice === 2) {
  overwriteMode = false;
  console.log('\n▶️ Will skip prompts with existing files\n');
} else {
  console.log('\n▶️ Will overwrite existing files\n');
}

// Worker count
console.log('Worker Windows:');
console.log('  0 = All profiles simultaneously');
console.log('  N = Limit to N profiles at a time');
const workerInput = readlineSync.questionInt('\nEnter number of worker windows (0 for all): ');
if (workerInput > 0) console.log(`\n▶️ Will run max ${workerInput} profiles at a time.\n`);
else console.log(`\n▶️ Will run all profiles simultaneously.\n`);

// ==========================================
// SYSTEM CONFIGURATION
// ==========================================
const BASE_DIR = "d:\\workspace\\grok";
const FILE_EXT = generationMode === 'Video' ? '.mp4' : '.png';

const CONFIG = {
  // === CRITICAL PATHS ===
  PROFILES_DIR: "d:\\workspace\\grok\\profiles",
  PROMPTS_DIR: "d:\\workspace\\grok\\prompts",
  DOWNLOAD_BASE_DIR: generationMode === 'Video'
    ? "d:\\workspace\\grok\\Videos"
    : "d:\\workspace\\grok\\Images",

  // === USER CHOICES ===
  GENERATION_MODE: generationMode,   // 'Image' or 'Video'
  MAX_TABS: maxTabsInput,
  VIDEO_DURATION: videoDuration,
  VIDEO_RESOLUTION: videoResolution,
  ASPECT_RATIO: aspectRatio,
  OVERWRITE_MODE: overwriteMode,
  MAX_WORKERS: workerInput,
  FILE_EXT: FILE_EXT,

  // === TIMING ===
  HEADLESS: false,
  POLL_MS: generationMode === 'Video' ? 5000 : 3000,
  TIMEOUT_SECONDS: generationMode === 'Video' ? 300 : 120,
  DOWNLOAD_TIMEOUT: 60000,
  INTERNET_CHECK_RETRY_DELAY: 30000,
  ACTION_RETRIES: 3,
  ACTION_RETRY_DELAY: 2000,
  USER_AGENT: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36',

  // === GROK URLS ===
  GROK_IMAGINE_URL: "https://grok.com/imagine",
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ==========================================
// GLOBAL STATE
// ==========================================
let SCRIPT_START_TIME = null;
let GLOBAL_PROMPT_QUEUE = [];
let GLOBAL_PROMPT_INDEX = 0;
const QUEUE_LOCK = { locked: false };
let TOTAL_COMPLETED = 0;
let TOTAL_FAILED = 0;
let TOTAL_SKIPPED = 0;
const PROMPT_FILE_STATUS = new Map();
let INTERNET_LAST_STATUS = true;

// ==========================================
// UTILITY FUNCTIONS
// ==========================================
function formatElapsedTime(milliseconds) {
  const totalSeconds = Math.floor(milliseconds / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  if (hours > 0) return `${hours}h ${minutes}m ${seconds}s`;
  if (minutes > 0) return `${minutes}m ${seconds}s`;
  return `${seconds}s`;
}

// ==========================================
// GENERIC RETRY WRAPPER
// ==========================================
async function executeWithRetry(fn, description, windowIdx, tabIndex, retries = CONFIG.ACTION_RETRIES) {
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      return await fn();
    } catch (e) {
      console.log(`⚠️ [Window ${windowIdx}] [Tab ${tabIndex}] ${description} failed (Attempt ${attempt}/${retries}): ${e.message}`);
      if (attempt === retries) throw e;
      await sleep(CONFIG.ACTION_RETRY_DELAY);
    }
  }
}

// ==========================================
// INTERNET CONNECTIVITY
// ==========================================
async function checkInternetConnection(windowIdx = null, tabIndex = null) {
  const prefix = windowIdx !== null ? `[Window ${windowIdx}]${tabIndex !== null ? ` [Tab ${tabIndex}]` : ''} ` : '';

  while (true) {
    try {
      const dns = require('dns');
      await new Promise((resolve, reject) => {
        dns.lookup('grok.com', (err) => {
          if (err) reject(err);
          else resolve();
        });
      });

      if (!INTERNET_LAST_STATUS) {
        console.log(`\n✅ ${prefix}Internet connection restored!`);
        INTERNET_LAST_STATUS = true;
      }
      return true;
    } catch (e) {
      INTERNET_LAST_STATUS = false;
      console.log(`\n⚠️ ${prefix}No internet! Retrying in ${CONFIG.INTERNET_CHECK_RETRY_DELAY / 1000}s...`);
      await sleep(CONFIG.INTERNET_CHECK_RETRY_DELAY);
    }
  }
}

// ==========================================
// FILE & PROMPT MANAGEMENT
// ==========================================
function initializePromptFileTracking(prompts) {
  const fileCounts = {};
  for (const p of prompts) {
    if (!fileCounts[p.filename]) fileCounts[p.filename] = 0;
    fileCounts[p.filename]++;
  }

  for (const [filename, total] of Object.entries(fileCounts)) {
    PROMPT_FILE_STATUS.set(filename, {
      total,
      completed: 0,
      failed: 0,
      skipped: 0
    });
  }

  console.log(`\n📊 File tracking initialized for ${Object.keys(fileCounts).length} files`);
}

function checkAndMovePromptFile(filename) {
  const status = PROMPT_FILE_STATUS.get(filename);
  if (!status) return;

  const processed = status.completed + status.failed + status.skipped;
  if (processed >= status.total) {
    console.log(`\n📁 All prompts from "${filename}" processed (${status.completed}✅ ${status.failed}❌ ${status.skipped}⏭️)`);

    const srcPath = path.join(CONFIG.PROMPTS_DIR, `${filename}.txt`);
    if (fs.existsSync(srcPath)) {
      const successDir = path.join(CONFIG.PROMPTS_DIR, 'success');
      if (!fs.existsSync(successDir)) fs.mkdirSync(successDir, { recursive: true });
      const destPath = path.join(successDir, `${filename}.txt`);
      try {
        fs.renameSync(srcPath, destPath);
        console.log(`   ✅ Moved to: ${destPath}`);
      } catch (e) {
        console.log(`   ⚠️ Could not move file: ${e.message}`);
      }
    }
  }
}

function logFailedPromptToFiles(tabData) {
  const failDir = path.join(CONFIG.PROMPTS_DIR, 'fail');
  if (!fs.existsSync(failDir)) fs.mkdirSync(failDir, { recursive: true });
  writePromptFail(path.join(failDir, `${tabData.filename}_fail.txt`), tabData);
}

function writePromptFail(filePath, tabData) {
  const entry = `\n--- FAILED ---\nFile: ${tabData.filename}\nPrompt #${tabData.promptIndex}\nTime: ${new Date().toISOString()}\nRetries: ${tabData.globalRetryCount || 0}\nPrompt: ${tabData.promptText}\n---\n`;
  fs.appendFileSync(filePath, entry);
}

function getDownloadDir(filename) {
  return path.join(CONFIG.DOWNLOAD_BASE_DIR, filename);
}

function ensureDownloadDirExists(filename) {
  const dir = getDownloadDir(filename);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function checkIfOutputExists(filename, promptIndex) {
  const outputPath = path.join(getDownloadDir(filename), `${promptIndex}${CONFIG.FILE_EXT}`);
  return fs.existsSync(outputPath);
}

// ==========================================
// PROMPT LOADING
// ==========================================
function loadAllPromptsFromFiles() {
  console.log(`\n📂 Loading prompts from: ${CONFIG.PROMPTS_DIR}`);

  if (!fs.existsSync(CONFIG.PROMPTS_DIR)) {
    fs.mkdirSync(CONFIG.PROMPTS_DIR, { recursive: true });
    return [];
  }

  const files = fs.readdirSync(CONFIG.PROMPTS_DIR)
    .filter((f) => f.endsWith(".txt") && !f.includes("fail") && !f.includes("success"))
    .sort();

  const allPrompts = [];

  for (const file of files) {
    const baseName = path.parse(file).name;
    const filePath = path.join(CONFIG.PROMPTS_DIR, file);
    const content = fs.readFileSync(filePath, "utf8");

    let prompts = [];

    // === SCENE-BASED DETECTION ===
    const isSceneBased = /^Scene\s+\d+\s*[—–-]/m.test(content);

    if (isSceneBased) {
      const sceneBlocks = content.split(/(?=^Scene\s+\d+\s*[—–-])/m);
      prompts = sceneBlocks
        .map(block => block.trim())
        .filter(block => block.length > 0 && /^Scene\s+\d+/i.test(block));
      console.log(`   📎 Scene-based format detected: ${prompts.length} scenes`);
    }
    // === NUMBERED LIST DETECTION ===
    else if (/^\d+\.\s/m.test(content)) {
      const lines = content.split(/\r?\n/);
      let currentPrompt = "";

      lines.forEach(line => {
        const trimmed = line.trim();
        if (trimmed.includes('---')) return;

        if (/^\d+\.\s/.test(trimmed)) {
          if (currentPrompt) prompts.push(currentPrompt);
          currentPrompt = trimmed.replace(/^\d+\.\s/, "").trim();
        } else if (trimmed.length > 0 && !trimmed.includes('=======')) {
          currentPrompt += " " + trimmed;
        }
      });
      if (currentPrompt) prompts.push(currentPrompt);
    }
    else {
      // === BLOCK PARAGRAPHS ===
      let blocks = content.split(/\n\s*\n/);
      prompts = blocks.map(p => p.trim())
        .filter(p => p.length > 0 && !p.includes('=======') && !p.includes('---'));

      if (prompts.length === 0 && content.trim().length > 0 && !content.includes('=======') && !content.includes('---')) {
        prompts = [content.trim()];
      }
    }

    prompts.forEach((text, index) => {
      allPrompts.push({
        filename: baseName,
        promptIndex: index + 1,
        text: text,
        globalRetryCount: 0
      });
    });
    console.log(`   ✓ ${file}: ${prompts.length} prompts`);
  }
  console.log(`\n✅ Total: ${allPrompts.length} prompt(s) from ${files.length} file(s)`);
  return allPrompts;
}

// ==========================================
// QUEUE MANAGEMENT
// ==========================================
async function getNextPrompt(requestingProfileName) {
  while (QUEUE_LOCK.locked) await sleep(10);
  QUEUE_LOCK.locked = true;

  try {
    for (let i = 0; i < GLOBAL_PROMPT_QUEUE.length; i++) {
      const prompt = GLOBAL_PROMPT_QUEUE[i];

      if (prompt.failedProfiles && prompt.failedProfiles.includes(requestingProfileName)) {
        continue;
      }

      if (!CONFIG.OVERWRITE_MODE && checkIfOutputExists(prompt.filename, prompt.promptIndex)) {
        console.log(`\n⏭️ SKIPPED: ${prompt.filename} #${prompt.promptIndex} (Output exists)`);
        TOTAL_SKIPPED++;
        const status = PROMPT_FILE_STATUS.get(prompt.filename);
        if (status) { status.skipped++; checkAndMovePromptFile(prompt.filename); }
        GLOBAL_PROMPT_QUEUE.splice(i, 1);
        i--;
        continue;
      }

      const selectedPrompt = GLOBAL_PROMPT_QUEUE.splice(i, 1)[0];
      QUEUE_LOCK.locked = false;
      const trackId = `${selectedPrompt.filename}-${selectedPrompt.promptIndex}`;
      return { prompt: selectedPrompt, globalIndex: trackId };
    }
  } catch (e) {
    console.log(`⚠️ Error in getNextPrompt: ${e.message}`);
  }

  QUEUE_LOCK.locked = false;
  return null;
}

function getRemainingPrompts() {
  return GLOBAL_PROMPT_QUEUE.length;
}

// ==========================================
// PROFILE MANAGEMENT
// ==========================================
function loadAllProfiles() {
  console.log("\n👤 Loading profiles...");
  if (!fs.existsSync(CONFIG.PROFILES_DIR)) {
    fs.mkdirSync(CONFIG.PROFILES_DIR, { recursive: true });
    console.log(`❌ Profile dir not found: ${CONFIG.PROFILES_DIR}`);
    throw new Error(`Profile dir not found`);
  }
  const files = fs.readdirSync(CONFIG.PROFILES_DIR).filter(f => f.endsWith('.json')).sort();
  if (files.length === 0) throw new Error(`No .json profiles in ${CONFIG.PROFILES_DIR}`);

  const profiles = [];
  for (const file of files) {
    profiles.push({
      name: path.parse(file).name,
      path: path.join(CONFIG.PROFILES_DIR, file)
    });
  }
  console.log(`✅ Loaded ${profiles.length} profiles.`);
  return profiles;
}

// ==========================================
// GROK POPUP/DIALOG HANDLER
// ==========================================
async function handlePopup(page) {
  try {
    const popupButtons = [
      page.locator('button:has-text("Accept")').first(),
      page.locator('button:has-text("I agree")').first(),
      page.locator('button:has-text("Agree")').first(),
      page.locator('button:has-text("Got it")').first(),
      page.locator('button:has-text("Continue")').first(),
      page.locator('div[role="dialog"] button:has-text("Close")').first(),
    ];

    for (const btn of popupButtons) {
      if (await btn.count() > 0 && await btn.isVisible()) {
        console.log('⚠️ [POPUP] Dismissing dialog...');
        await btn.click({ force: true });
        await sleep(500);
        return true;
      }
    }
  } catch (e) { }
  return false;
}

// ==========================================
// BROWSER ACTIONS
// ==========================================
async function openNewTab(context, tabIndex, windowIdx) {
  await checkInternetConnection(windowIdx, tabIndex);
  console.log(`\n🌐 [Window ${windowIdx}] [Tab ${tabIndex}] Opening new tab...`);
  const page = await context.newPage();
  return page;
}

async function navigateToGrokImagine(page, tabIndex, windowIdx) {
  await checkInternetConnection(windowIdx, tabIndex);
  console.log(`🌐 [Window ${windowIdx}] [Tab ${tabIndex}] Navigating to Grok Imagine...`);
  await page.goto(CONFIG.GROK_IMAGINE_URL, { waitUntil: "domcontentloaded", timeout: 60000 });
  await sleep(3000);
  await handlePopup(page);
}

// ==========================================
// GROK SETTINGS CONFIGURATION
// ==========================================
async function configureGrokSettings(page, tabIndex, windowIdx) {
  try {
    console.log(`🔧 [Window ${windowIdx}] [Tab ${tabIndex}] Configuring Grok settings (${CONFIG.GENERATION_MODE} mode)...`);
    await handlePopup(page);

    // Open settings dropdown
    let settingsOpened = false;

    // Try aria-label based selector
    const ariaSettingsBtn = page.locator('button[aria-label="Settings"]');
    if (await ariaSettingsBtn.count() > 0 && await ariaSettingsBtn.isVisible({ timeout: 5000 }).catch(() => false)) {
      await ariaSettingsBtn.click();
      settingsOpened = true;
      console.log(`🔧 [Window ${windowIdx}] [Tab ${tabIndex}] Settings opened via aria-label`);
    }

    // Fallback: click the Video/Image button near the input
    if (!settingsOpened) {
      try {
        const settingsBtn = page.locator('button').filter({ hasText: /Video|Image/ }).filter({
          has: page.locator('svg')
        }).last();
        if (await settingsBtn.count() > 0 && await settingsBtn.isVisible({ timeout: 5000 }).catch(() => false)) {
          await settingsBtn.click();
          settingsOpened = true;
          console.log(`🔧 [Window ${windowIdx}] [Tab ${tabIndex}] Settings opened via text match`);
        }
      } catch (e) {
        console.log(`⚠️ [Window ${windowIdx}] [Tab ${tabIndex}] Settings button fallback failed: ${e.message}`);
      }
    }

    if (!settingsOpened) {
      console.log(`⚠️ [Window ${windowIdx}] [Tab ${tabIndex}] Could not open settings dropdown`);
      return;
    }

    await sleep(1000);

    // 1. Select generation mode (Image or Video)
    try {
      const modeToggle = page.locator('button[role="menuitemradio"]').filter({ hasText: CONFIG.GENERATION_MODE }).first();
      if (await modeToggle.count() > 0 && await modeToggle.isVisible({ timeout: 3000 }).catch(() => false)) {
        const isSelected = await modeToggle.getAttribute('aria-checked');
        if (isSelected !== 'true') {
          await modeToggle.click();
          console.log(`✅ [Window ${windowIdx}] [Tab ${tabIndex}] Switched to ${CONFIG.GENERATION_MODE} mode`);
          await sleep(500);
        } else {
          console.log(`✅ [Window ${windowIdx}] [Tab ${tabIndex}] Already in ${CONFIG.GENERATION_MODE} mode`);
        }
      }
    } catch (e) {
      console.log(`⚠️ [Window ${windowIdx}] [Tab ${tabIndex}] Mode toggle warning: ${e.message}`);
    }

    // 2. Video-specific: Duration
    if (CONFIG.GENERATION_MODE === 'Video') {
      try {
        const durationBtn = page.locator(`button[aria-label="${CONFIG.VIDEO_DURATION}"]`);
        if (await durationBtn.count() > 0 && await durationBtn.isVisible({ timeout: 3000 }).catch(() => false)) {
          await durationBtn.click();
          console.log(`✅ [Window ${windowIdx}] [Tab ${tabIndex}] Duration: ${CONFIG.VIDEO_DURATION}`);
          await sleep(300);
        }
      } catch (e) {
        console.log(`⚠️ [Window ${windowIdx}] [Tab ${tabIndex}] Duration warning: ${e.message}`);
      }

      // 3. Video-specific: Resolution
      try {
        const resBtn = page.locator(`button[aria-label="${CONFIG.VIDEO_RESOLUTION}"]`);
        if (await resBtn.count() > 0 && await resBtn.isVisible({ timeout: 3000 }).catch(() => false)) {
          await resBtn.click();
          console.log(`✅ [Window ${windowIdx}] [Tab ${tabIndex}] Resolution: ${CONFIG.VIDEO_RESOLUTION}`);
          await sleep(300);
        }
      } catch (e) {
        console.log(`⚠️ [Window ${windowIdx}] [Tab ${tabIndex}] Resolution warning: ${e.message}`);
      }
    }

    // 4. Aspect Ratio (applies to both Image and Video)
    try {
      const arBtn = page.locator(`button[aria-label="${CONFIG.ASPECT_RATIO}"]`);
      if (await arBtn.count() > 0 && await arBtn.isVisible({ timeout: 3000 }).catch(() => false)) {
        await arBtn.click();
        console.log(`✅ [Window ${windowIdx}] [Tab ${tabIndex}] Aspect ratio: ${CONFIG.ASPECT_RATIO}`);
        await sleep(300);
      }
    } catch (e) {
      console.log(`⚠️ [Window ${windowIdx}] [Tab ${tabIndex}] Aspect ratio warning: ${e.message}`);
    }

    // Close settings
    await page.keyboard.press('Escape').catch(() => { });
    await sleep(500);
    await handlePopup(page);
    console.log(`✅ [Window ${windowIdx}] [Tab ${tabIndex}] Settings configured`);
  } catch (e) {
    console.log(`\n⚠️ [Window ${windowIdx}] [Tab ${tabIndex}] Settings warning: ${e.message}`);
  }
}

// ==========================================
// GROK PROMPT SUBMISSION
// ==========================================
async function submitPromptToGrok(page, rawPromptText, tabIndex, windowIdx) {
  await checkInternetConnection(windowIdx, tabIndex);
  await handlePopup(page);

  console.log(`📝 [Window ${windowIdx}] [Tab ${tabIndex}] Submitting prompt to Grok Imagine...`);

  let inputFilled = false;

  // Approach 1: Tiptap/ProseMirror editor (Grok's primary input)
  try {
    const tiptapEditor = page.locator('div.tiptap.ProseMirror').first();
    if (await tiptapEditor.count() > 0 && await tiptapEditor.isVisible({ timeout: 10000 })) {
      await tiptapEditor.click();
      await sleep(300);
      await page.keyboard.press('Control+a');
      await sleep(100);
      await page.keyboard.press('Backspace');
      await sleep(100);
      await page.keyboard.type(rawPromptText, { delay: 5 });
      inputFilled = true;
      console.log(`✅ [Window ${windowIdx}] [Tab ${tabIndex}] Prompt typed via Tiptap editor`);
    }
  } catch (e) {
    console.log(`⚠️ [Window ${windowIdx}] [Tab ${tabIndex}] Tiptap failed: ${e.message}`);
  }

  // Approach 2: Generic contenteditable
  if (!inputFilled) {
    try {
      const contentEditable = page.locator('div[contenteditable="true"]').last();
      if (await contentEditable.count() > 0) {
        await contentEditable.click({ timeout: 5000 });
        await sleep(300);
        await page.keyboard.press('Control+a');
        await sleep(100);
        await page.keyboard.press('Backspace');
        await sleep(100);
        await page.keyboard.type(rawPromptText, { delay: 5 });
        inputFilled = true;
        console.log(`✅ [Window ${windowIdx}] [Tab ${tabIndex}] Prompt typed via contenteditable`);
      }
    } catch (e) {
      console.log(`⚠️ [Window ${windowIdx}] [Tab ${tabIndex}] Contenteditable failed: ${e.message}`);
    }
  }

  // Approach 3: Textarea fallback
  if (!inputFilled) {
    try {
      const textarea = page.locator('textarea').first();
      if (await textarea.count() > 0) {
        await textarea.click({ timeout: 5000 });
        await sleep(300);
        await textarea.fill(rawPromptText);
        inputFilled = true;
        console.log(`✅ [Window ${windowIdx}] [Tab ${tabIndex}] Prompt filled via textarea`);
      }
    } catch (e) {
      console.log(`⚠️ [Window ${windowIdx}] [Tab ${tabIndex}] Textarea failed: ${e.message}`);
    }
  }

  // Approach 4: Click placeholder then type
  if (!inputFilled) {
    try {
      const placeholder = page.locator('text="Type to imagine"').first();
      if (await placeholder.count() > 0) {
        await placeholder.click({ timeout: 5000 });
        await sleep(300);
        await page.keyboard.type(rawPromptText, { delay: 5 });
        inputFilled = true;
        console.log(`✅ [Window ${windowIdx}] [Tab ${tabIndex}] Prompt typed after placeholder click`);
      }
    } catch (e) {
      console.log(`⚠️ [Window ${windowIdx}] [Tab ${tabIndex}] Placeholder click failed: ${e.message}`);
    }
  }

  if (!inputFilled) {
    throw new Error('Could not fill prompt — no input element found');
  }

  await sleep(500);

  // Click Submit button
  let submitted = false;

  // Try form submit / aria-label
  try {
    const submitBtn = page.locator('form button[type="submit"], button[aria-label="Submit"]').first();
    if (await submitBtn.count() > 0 && await submitBtn.isVisible({ timeout: 5000 }).catch(() => false)) {
      await submitBtn.click();
      submitted = true;
      console.log(`✅ [Window ${windowIdx}] [Tab ${tabIndex}] Clicked submit button`);
    }
  } catch (e) { }

  // Fallback: last SVG button (arrow icon)
  if (!submitted) {
    try {
      const allButtons = page.locator('button:has(svg)');
      const count = await allButtons.count();
      if (count > 0) {
        const lastBtn = allButtons.nth(count - 1);
        await lastBtn.click({ timeout: 5000 });
        submitted = true;
        console.log(`✅ [Window ${windowIdx}] [Tab ${tabIndex}] Clicked submit (last SVG button)`);
      }
    } catch (e) { }
  }

  // Fallback: Enter key
  if (!submitted) {
    try {
      await page.keyboard.press('Enter');
      submitted = true;
      console.log(`✅ [Window ${windowIdx}] [Tab ${tabIndex}] Submitted via Enter key`);
    } catch (e) { }
  }

  if (!submitted) {
    throw new Error('Could not submit prompt — no submit button found');
  }

  console.log(`📤 [Window ${windowIdx}] [Tab ${tabIndex}] Prompt submitted! (${CONFIG.GENERATION_MODE} mode)`);
  await sleep(2000);
}

// ==========================================
// STATUS DETECTION (Works for both Image & Video)
// ==========================================
async function getGenerationStatus(page) {
  try {
    const mode = CONFIG.GENERATION_MODE;
    return await page.evaluate((mode) => {
      const result = { status: 'pending', progress: '' };

      // --- VIDEO DETECTION ---
      if (mode === 'Video') {
        // Look specifically for Grok's video player: video#sd-video with assets.grok.com URL
        const sdVideo = document.querySelector('video#sd-video');
        if (sdVideo) {
          const src = sdVideo.getAttribute('src') || '';
          // Video is complete ONLY when src contains the actual generated video URL
          if (src.includes('assets.grok.com') && src.includes('generated_video.mp4')) {
            const style = sdVideo.getAttribute('style') || '';
            // Must also be visible (not hidden)
            if (!style.includes('visibility: hidden')) {
              result.status = 'complete';
              result.videoUrl = src;
              return result;
            }
          }
        }

        // Also check for Download button as confirmation
        const downloadBtn = document.querySelector('button[aria-label="Download"]');
        if (downloadBtn) {
          // Download button exists — double-check video src
          const vid = document.querySelector('video#sd-video');
          if (vid && vid.src && vid.src.includes('assets.grok.com')) {
            result.status = 'complete';
            result.videoUrl = vid.src;
            return result;
          }
        }
      }

      // --- IMAGE DETECTION ---
      if (mode === 'Image') {
        // Look for generated images hosted on assets.grok.com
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

        // Check for Download button
        const downloadBtn = document.querySelector('button[aria-label="Download"]');
        if (downloadBtn) {
          result.status = 'complete';
          return result;
        }
      }

      // Check for error/policy violation messages
      const allText = document.body.innerText || '';
      if (/failed to generate|unable to generate|something went wrong|violated.*policy|content policy/i.test(allText)) {
        result.status = 'failed';
        return result;
      }

      // Check for real progress percentage (Grok shows % during generation)
      const progressBars = document.querySelectorAll('[class*="progress"], [role="progressbar"]');
      for (const bar of progressBars) {
        const style = bar.getAttribute('style') || '';
        const widthMatch = style.match(/width:\s*([\d.]+)%/);
        if (widthMatch) {
          result.progress = widthMatch[1] + '%';
          result.status = 'generating';
          return result;
        }
      }

      // Check for text-based percentage
      const percentMatch = allText.match(/(\d{1,3})\s*%/);
      if (percentMatch && parseInt(percentMatch[1]) <= 100) {
        result.progress = percentMatch[1] + '%';
        result.status = 'generating';
        return result;
      }

      // If URL changed from /imagine (prompt was submitted), it's generating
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
// DOWNLOAD (Supports both Image & Video)
// ==========================================
async function downloadCompletedOutput(page, tabIndex, windowIdx, filename, promptIndex) {
  try {
    await checkInternetConnection(windowIdx, tabIndex);
    await handlePopup(page);

    if (page.isClosed()) return false;

    const fileExt = CONFIG.FILE_EXT;
    const outputType = CONFIG.GENERATION_MODE;
    console.log(`\n⬇️ [Window ${windowIdx}] [Tab ${tabIndex}] Downloading ${outputType}...`);

    const destDir = ensureDownloadDirExists(filename);
    const downloadPath = path.join(destDir, `${promptIndex}${fileExt}`);

    // ====== VIDEO DOWNLOAD ======
    if (outputType === 'Video') {
      // Get the real video URL from video#sd-video (assets.grok.com)
      let videoSrc = await page.evaluate(() => {
        const sdVideo = document.querySelector('video#sd-video');
        if (sdVideo) {
          const src = sdVideo.getAttribute('src') || '';
          if (src.includes('assets.grok.com') && src.includes('generated_video.mp4')) {
            return src;
          }
        }
        // Fallback: any video with assets.grok.com src
        const videos = document.querySelectorAll('video');
        for (let i = videos.length - 1; i >= 0; i--) {
          const v = videos[i];
          if (v.src && v.src.includes('assets.grok.com')) return v.src;
        }
        return null;
      });

      if (!videoSrc) {
        console.log(`⚠️ [Window ${windowIdx}] [Tab ${tabIndex}] No valid video URL found yet. Waiting...`);
        // Wait a bit more and retry
        await sleep(5000);
        videoSrc = await page.evaluate(() => {
          const sdVideo = document.querySelector('video#sd-video');
          if (sdVideo && sdVideo.src && sdVideo.src.includes('assets.grok.com')) return sdVideo.src;
          return null;
        });
      }

      if (videoSrc) {
        console.log(`📥 [Window ${windowIdx}] [Tab ${tabIndex}] Video URL: ${videoSrc.substring(0, 80)}...`);
        try {
          const buffer = await page.evaluate(async (url) => {
            const response = await fetch(url);
            if (!response.ok) throw new Error('HTTP ' + response.status);
            const blob = await response.blob();
            const arrayBuffer = await blob.arrayBuffer();
            return Array.from(new Uint8Array(arrayBuffer));
          }, videoSrc);

          if (buffer.length < 10000) {
            console.log(`⚠️ [Window ${windowIdx}] [Tab ${tabIndex}] File too small (${buffer.length} bytes), likely broken. Skipping.`);
            return false;
          }

          fs.writeFileSync(downloadPath, Buffer.from(buffer));
          const fileSize = fs.statSync(downloadPath).size;
          console.log(`✅ [Window ${windowIdx}] [Tab ${tabIndex}] Saved: ${filename}/${promptIndex}${fileExt} (${(fileSize / 1024 / 1024).toFixed(2)} MB)`);
          return true;
        } catch (fetchErr) {
          console.log(`⚠️ [Window ${windowIdx}] [Tab ${tabIndex}] Video fetch failed: ${fetchErr.message}`);
        }
      }

      // Fallback: Click the Download button (aria-label="Download")
      try {
        const downloadBtn = page.locator('button[aria-label="Download"]').first();
        if (await downloadBtn.count() > 0 && await downloadBtn.isVisible({ timeout: 5000 }).catch(() => false)) {
          console.log(`📥 [Window ${windowIdx}] [Tab ${tabIndex}] Clicking Download button...`);
          const downloadPromise = page.waitForEvent('download', { timeout: CONFIG.DOWNLOAD_TIMEOUT }).catch(() => null);
          await downloadBtn.click();
          const download = await downloadPromise;
          if (download) {
            await download.saveAs(downloadPath);
            const fileSize = fs.statSync(downloadPath).size;
            console.log(`✅ [Window ${windowIdx}] [Tab ${tabIndex}] Saved via button: ${filename}/${promptIndex}${fileExt} (${(fileSize / 1024 / 1024).toFixed(2)} MB)`);
            return true;
          }
        }
      } catch (e) {
        console.log(`⚠️ [Window ${windowIdx}] [Tab ${tabIndex}] Download button failed: ${e.message}`);
      }
    }

    // ====== IMAGE DOWNLOAD ======
    if (outputType === 'Image') {
      // Find generated image from assets.grok.com
      let imageSrc = await page.evaluate(() => {
        const imgs = document.querySelectorAll('img');
        for (let i = imgs.length - 1; i >= 0; i--) {
          const img = imgs[i];
          const src = img.src || '';
          if (src.includes('assets.grok.com') && (src.includes('generated') || src.includes('preview'))) {
            const rect = img.getBoundingClientRect();
            if (rect.width > 150 && rect.height > 150) return src;
          }
        }
        return null;
      });

      if (imageSrc) {
        console.log(`📥 [Window ${windowIdx}] [Tab ${tabIndex}] Image URL: ${imageSrc.substring(0, 80)}...`);
        try {
          const buffer = await page.evaluate(async (url) => {
            const response = await fetch(url);
            if (!response.ok) throw new Error('HTTP ' + response.status);
            const blob = await response.blob();
            const arrayBuffer = await blob.arrayBuffer();
            return Array.from(new Uint8Array(arrayBuffer));
          }, imageSrc);

          if (buffer.length < 5000) {
            console.log(`⚠️ [Window ${windowIdx}] [Tab ${tabIndex}] File too small (${buffer.length} bytes), likely broken. Skipping.`);
            return false;
          }

          fs.writeFileSync(downloadPath, Buffer.from(buffer));
          const fileSize = fs.statSync(downloadPath).size;
          console.log(`✅ [Window ${windowIdx}] [Tab ${tabIndex}] Saved: ${filename}/${promptIndex}${fileExt} (${(fileSize / 1024).toFixed(0)} KB)`);
          return true;
        } catch (fetchErr) {
          console.log(`⚠️ [Window ${windowIdx}] [Tab ${tabIndex}] Image fetch failed: ${fetchErr.message}`);
        }
      }

      // Fallback: Click Download button
      try {
        const downloadBtn = page.locator('button[aria-label="Download"]').first();
        if (await downloadBtn.count() > 0 && await downloadBtn.isVisible({ timeout: 5000 }).catch(() => false)) {
          const downloadPromise = page.waitForEvent('download', { timeout: CONFIG.DOWNLOAD_TIMEOUT }).catch(() => null);
          await downloadBtn.click();
          const download = await downloadPromise;
          if (download) {
            await download.saveAs(downloadPath);
            console.log(`✅ [Window ${windowIdx}] [Tab ${tabIndex}] Saved via button: ${filename}/${promptIndex}${fileExt}`);
            return true;
          }
        }
      } catch (e) {
        console.log(`⚠️ [Window ${windowIdx}] [Tab ${tabIndex}] Download button failed: ${e.message}`);
      }
    }

    console.log(`⚠️ [Window ${windowIdx}] [Tab ${tabIndex}] Download failed — no valid output found.`);
    return false;
  } catch (e) {
    console.log(`⚠️ [Window ${windowIdx}] [Tab ${tabIndex}] Download error: ${e.message}`);
    return false;
  }
}

// ==========================================
// LIFECYCLE MANAGEMENT
// ==========================================
function formatStatusLine(activeTabs, windowIdx) {
  const statusParts = [];
  for (const [tabIndex, tabData] of activeTabs) {
    const elapsed = Math.floor((Date.now() - tabData.startTime) / 1000);
    const emoji = tabData.status === "complete" ? "✅" :
      tabData.status === "failed" ? "❌" :
        tabData.status === "error" ? "⚠️" : "⏳";
    const progressStr = tabData.progress ? ` ${tabData.progress}` : '';
    statusParts.push(`T${tabIndex}[#${tabData.globalIndex}|${emoji}${tabData.status}${progressStr}|${elapsed}s]`);
  }
  const remaining = getRemainingPrompts();
  const progressBar = `✅${TOTAL_COMPLETED} ❌${TOTAL_FAILED} ⏭️${TOTAL_SKIPPED} ⏳${remaining}`;
  const totalElapsed = formatElapsedTime(Date.now() - SCRIPT_START_TIME);
  return `\n📊 [W${windowIdx}] ${statusParts.join(" | ")} | ${progressBar} | ⏱️ ${totalElapsed}`;
}

async function setupNewTabWithPrompt(context, promptData, tabIndex, windowIdx, globalIndex, profileName, existingPage = null) {
  try {
    console.log(`\n${"=".repeat(60)}`);
    console.log(`📋 [Window ${windowIdx}] [Tab ${tabIndex}] Setting up prompt #${globalIndex}`);
    console.log(`📋 [Window ${windowIdx}] [Tab ${tabIndex}] Source: ${promptData.filename}, Prompt #${promptData.promptIndex}`);
    if (promptData.globalRetryCount > 0) {
      console.log(`🔄 Retry Attempt: ${promptData.globalRetryCount}`);
    }

    let page;
    if (existingPage && !existingPage.isClosed()) {
      console.log(`♻️ [Window ${windowIdx}] [Tab ${tabIndex}] Reusing tab...`);
      page = existingPage;
      await executeWithRetry(() => navigateToGrokImagine(page, tabIndex, windowIdx), "Navigate to Imagine", windowIdx, tabIndex);
      await executeWithRetry(() => configureGrokSettings(page, tabIndex, windowIdx), "Configure Settings", windowIdx, tabIndex);
      await executeWithRetry(() => submitPromptToGrok(page, promptData.text, tabIndex, windowIdx), "Submit Prompt", windowIdx, tabIndex);
    } else {
      console.log(`🆕 [Window ${windowIdx}] [Tab ${tabIndex}] Creating new tab...`);
      page = await executeWithRetry(() => openNewTab(context, tabIndex, windowIdx), "Open New Tab", windowIdx, tabIndex);
      await executeWithRetry(() => navigateToGrokImagine(page, tabIndex, windowIdx), "Navigate to Imagine", windowIdx, tabIndex);
      await executeWithRetry(() => configureGrokSettings(page, tabIndex, windowIdx), "Configure Settings", windowIdx, tabIndex);
      await executeWithRetry(() => submitPromptToGrok(page, promptData.text, tabIndex, windowIdx), "Submit Prompt", windowIdx, tabIndex);
    }

    console.log(`✅ [Window ${windowIdx}] [Tab ${tabIndex}] Setup complete & generating...`);
    console.log(`${"=".repeat(60)}`);

    return {
      page,
      promptText: promptData.text,
      filename: promptData.filename,
      promptIndex: promptData.promptIndex,
      globalIndex: globalIndex,
      startTime: Date.now(),
      lastProgressTime: Date.now(),
      status: "pending",
      profileName,
      globalRetryCount: promptData.globalRetryCount || 0
    };
  } catch (e) {
    console.log(`❌ [Window ${windowIdx}] [Tab ${tabIndex}] Setup failed: ${e.message}`);
    if (!existingPage && context.pages().length > tabIndex) {
      try { context.pages()[tabIndex]?.close(); } catch (ex) { }
    }
    return null;
  }
}

async function closeTabAndCleanup(tabData, tabIndex, windowIdx) {
  try {
    console.log(`\n🔄 [Window ${windowIdx}] [Tab ${tabIndex}] Closing tab...`);
    if (tabData && tabData.page && !tabData.page.isClosed()) {
      await tabData.page.close();
    }
  } catch (e) { }
}

// ==========================================
// WINDOW RUNNER
// ==========================================
async function runOneWindow(profile, windowIdx) {
  try {
    console.log(`\n🌐 [Window ${windowIdx}] Launching browser for Profile: ${profile.name}...`);

    const browser = await chromium.launch({
      headless: CONFIG.HEADLESS,
      channel: 'msedge',
      args: [
        "--start-maximized",
        "--disable-blink-features=AutomationControlled",
        "--no-first-run",
        "--no-default-browser-check"
      ],
      ignoreDefaultArgs: ["--enable-automation"]
    });

    const context = await browser.newContext({
      storageState: profile.path,
      viewport: null,
      userAgent: CONFIG.USER_AGENT
    });

    // ⚓ ANCHOR TAB
    const anchorPage = await context.newPage();
    await anchorPage.goto('about:blank');
    console.log(`⚓ [Window ${windowIdx}] Anchor tab opened.`);

    const activeTabs = new Map();

    const statusInterval = setInterval(() => {
      if (activeTabs.size > 0) {
        process.stdout.write(`\r${formatStatusLine(activeTabs, windowIdx)}`);
      }
    }, CONFIG.POLL_MS);

    // ==========================================
    // PER-TAB INDEPENDENT WORKER
    // ==========================================
    async function tabWorker(tabSlot) {
      console.log(`🔧 [Window ${windowIdx}] [Tab ${tabSlot}] Worker started`);
      let reusablePage = null;

      while (true) {
        await checkInternetConnection(windowIdx, tabSlot);
        const next = await getNextPrompt(profile.name);
        if (!next) {
          console.log(`📭 [Window ${windowIdx}] [Tab ${tabSlot}] No more prompts. Worker exiting.`);
          break;
        }

        console.log(`\n🆕 [Window ${windowIdx}] [Tab ${tabSlot}] Loading: ${next.prompt.filename} #${next.prompt.promptIndex}`);
        const tab = await setupNewTabWithPrompt(context, next.prompt, tabSlot, windowIdx, next.globalIndex, profile.name, reusablePage);

        if (!tab) {
          console.log(`❌ [Window ${windowIdx}] [Tab ${tabSlot}] Setup failed, re-queuing...`);
          reusablePage = null;
          const retries = next.prompt.globalRetryCount || 0;
          if (retries < 3) {
            reQueuePrompt({
              filename: next.prompt.filename,
              promptIndex: next.prompt.promptIndex,
              promptText: next.prompt.text,
              globalRetryCount: retries,
              failedProfiles: next.prompt.failedProfiles,
              profileName: profile.name
            }, windowIdx);
          }
          await sleep(2000);
          continue;
        }

        activeTabs.set(tabSlot, tab);

        // Monitor until done
        let finalStatus = 'pending';
        while (true) {
          await sleep(CONFIG.POLL_MS);

          try {
            await checkInternetConnection(windowIdx, tabSlot);
            if (tab.page && !tab.page.isClosed()) {
              await handlePopup(tab.page);
              const result = await getGenerationStatus(tab.page);
              tab.status = result.status;
              tab.progress = result.progress || '';
              if (tab.progress) {
                process.stdout.write(`\r⏳ [Window ${windowIdx}] [Tab ${tabSlot}] Generating... ${tab.progress}   `);
              }
            } else {
              tab.status = 'error';
              reusablePage = null;
            }
          } catch (e) {
            tab.status = 'error';
          }

          if (tab.status !== 'error' && tab.status !== 'failed') {
            if (tab.status === 'generating' || tab.status === 'complete') {
              tab.lastProgressTime = Date.now();
            }
          }

          const timeSinceProgress = (Date.now() - (tab.lastProgressTime || tab.startTime)) / 1000;
          const dynamicTimeout = (tab.status === 'generating') ? (CONFIG.TIMEOUT_SECONDS * 2) : CONFIG.TIMEOUT_SECONDS;

          if (timeSinceProgress > dynamicTimeout && tab.status !== 'complete') {
            console.log(`⏰ [Window ${windowIdx}] [Tab ${tabSlot}] TIMEOUT (${Math.round(timeSinceProgress)}s)`);
            tab.status = 'failed';
          }

          if (tab.status === 'complete' || tab.status === 'failed' || tab.status === 'error') {
            finalStatus = tab.status;
            break;
          }
        }

        // Handle result
        if (finalStatus === 'complete') {
          try {
            await handleCompletedOutput(tab, tabSlot, windowIdx);
            reusablePage = tab.page;
          } catch (e) {
            console.log(`⚠️ [Window ${windowIdx}] [Tab ${tabSlot}] Download error: ${e.message}`);
            reusablePage = tab.page;
          }
        } else {
          console.log(`\n⚠️ [Window ${windowIdx}] [Tab ${tabSlot}] ${finalStatus.toUpperCase()} detected.`);
          reusablePage = (tab.page && !tab.page.isClosed()) ? tab.page : null;

          const currentGlobalRetries = tab.globalRetryCount || 0;
          if (currentGlobalRetries < 3) {
            reQueuePrompt({
              filename: tab.filename,
              promptIndex: tab.promptIndex,
              promptText: tab.promptText,
              globalRetryCount: currentGlobalRetries,
              failedProfiles: tab.failedProfiles,
              profileName: profile.name
            }, windowIdx);
          }
        }

        activeTabs.delete(tabSlot);
      }

      if (reusablePage && !reusablePage.isClosed()) {
        try { await reusablePage.close(); } catch (e) { }
      }
      console.log(`🏁 [Window ${windowIdx}] [Tab ${tabSlot}] Worker finished`);
    }

    // Spawn workers
    const tabWorkers = [];
    for (let i = 1; i <= CONFIG.MAX_TABS; i++) {
      tabWorkers.push(tabWorker(i));
    }
    await Promise.all(tabWorkers);

    clearInterval(statusInterval);
    await browser.close();
    console.log(`\n✅ [Window ${windowIdx}] Window processing complete.`);
  } catch (error) {
    console.error(`\n❌ [Window ${windowIdx}] CRITICAL ERROR: ${error.message}`);
  }
}

// ==========================================
// COMPLETE/FAIL HANDLERS
// ==========================================
async function handleCompletedOutput(tabData, tabIndex, windowIdx) {
  console.log(`\n${"=".repeat(60)}`);
  console.log(`🎉 [Window ${windowIdx}] [Tab ${tabIndex}] ${CONFIG.GENERATION_MODE.toUpperCase()} COMPLETE!`);

  let downloaded = await downloadCompletedOutput(
    tabData.page, tabIndex, windowIdx,
    tabData.filename, tabData.promptIndex
  );

  if (downloaded) {
    TOTAL_COMPLETED++;
    if (TOTAL_COMPLETED > 0 && TOTAL_COMPLETED % 5 === 0) {
      await cleanSiteData(tabData.page);
    }
    const status = PROMPT_FILE_STATUS.get(tabData.filename);
    if (status) { status.completed++; checkAndMovePromptFile(tabData.filename); }
    console.log(`♻️ [Window ${windowIdx}] [Tab ${tabIndex}] Tab kept open for reuse`);
    return true;
  } else {
    TOTAL_FAILED++;
    const status = PROMPT_FILE_STATUS.get(tabData.filename);
    if (status) { status.failed++; checkAndMovePromptFile(tabData.filename); }
    console.log(`♻️ [Window ${windowIdx}] [Tab ${tabIndex}] Tab kept open for reuse`);
    return false;
  }
}

async function handleFailedOutput(tabData, tabIndex, windowIdx) {
  console.log(`\n❌ [Window ${windowIdx}] [Tab ${tabIndex}] GENERATION FAILED (Max Retries)`);
  TOTAL_FAILED++;
  logFailedPromptToFiles(tabData);
  const status = PROMPT_FILE_STATUS.get(tabData.filename);
  if (status) { status.failed++; checkAndMovePromptFile(tabData.filename); }
  await closeTabAndCleanup(tabData, tabIndex, windowIdx);
}

function reQueuePrompt(tabData, windowIdx) {
  console.log(`🔄 [Window ${windowIdx}] Re-queuing prompt... (Retry: ${(tabData.globalRetryCount || 0) + 1}/3)`);

  const failedProfiles = tabData.failedProfiles || [];
  if (!failedProfiles.includes(tabData.profileName)) {
    failedProfiles.push(tabData.profileName);
  }

  GLOBAL_PROMPT_QUEUE.push({
    filename: tabData.filename,
    promptIndex: tabData.promptIndex,
    text: tabData.promptText,
    globalRetryCount: (tabData.globalRetryCount || 0) + 1,
    failedProfiles: failedProfiles
  });
}

async function cleanSiteData(page) {
  try {
    console.log("   🧹 [Cleanup] Clearing Site Data (Cookies Preserved)...");
    const client = await page.context().newCDPSession(page);
    await client.send('Storage.clearDataForOrigin', {
      origin: page.url(),
      storageTypes: 'appcache,cache_storage,file_systems,indexeddb,local_storage,shader_cache,websql,service_workers'
    });
  } catch (e) {
    console.log(`   ⚠️ Cleanup Failed: ${e.message}`);
  }
}

// ==========================================
// MAIN ENTRY POINT
// ==========================================
async function main() {
  try {
    SCRIPT_START_TIME = Date.now();
    console.log("\n" + "=".repeat(60));
    console.log(`🔧 GROK ${CONFIG.GENERATION_MODE.toUpperCase()} GENERATOR (PROFILE MODE)`);
    console.log("=".repeat(60));

    if (!fs.existsSync(CONFIG.DOWNLOAD_BASE_DIR)) fs.mkdirSync(CONFIG.DOWNLOAD_BASE_DIR, { recursive: true });

    const prompts = loadAllPromptsFromFiles();
    if (prompts.length === 0) { console.log("⚠️ No prompts found. Exiting."); return; }

    initializePromptFileTracking(prompts);
    GLOBAL_PROMPT_QUEUE = prompts;

    // Profile loading
    let profiles = fs.readdirSync(CONFIG.PROFILES_DIR)
      .filter(f => f.endsWith('.json'))
      .map(f => ({
        name: path.parse(f).name,
        path: path.join(CONFIG.PROFILES_DIR, f)
      }));

    if (profiles.length === 0) {
      console.log("⚠️ No profiles found. Run manage_profiles.js first to create Grok profiles.");
      return;
    }

    console.log(`\n🚀 Launching ${CONFIG.GENERATION_MODE} generation... (Profiles: ${profiles.length})`);

    // Worker pool
    const maxConcurrency = CONFIG.MAX_WORKERS > 0 ? CONFIG.MAX_WORKERS : profiles.length;
    const profileQueue = [...profiles];

    async function worker(workerId) {
      while (profileQueue.length > 0) {
        const profile = profileQueue.shift();
        if (!profile) break;

        console.log(`\n👷 [Worker ${workerId}] Starting: ${profile.name}`);
        try {
          await runOneWindow(profile, workerId);
        } catch (e) {
          console.error(`❌ [Worker ${workerId}] Error: ${e.message}`);
        }
        console.log(`✅ [Worker ${workerId}] Finished: ${profile.name}`);
      }
    }

    const workers = [];
    const actualWorkers = Math.min(maxConcurrency, profiles.length);
    for (let i = 1; i <= actualWorkers; i++) {
      workers.push(worker(i));
    }

    await Promise.allSettled(workers);

    const totalTime = Date.now() - SCRIPT_START_TIME;
    console.log("\n" + "=".repeat(60));
    console.log(`📊 FINAL: ${TOTAL_COMPLETED} Completed | ${TOTAL_FAILED} Failed | ${TOTAL_SKIPPED} Skipped`);
    console.log(`⏱️ Total Time: ${formatElapsedTime(totalTime)}`);
    console.log("=".repeat(60));
    console.log("\n👋 Done.");
  } catch (e) {
    console.error("\n❌ FATAL ERROR:", e);
  }
}

main();
