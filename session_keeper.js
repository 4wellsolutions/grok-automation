const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const CONFIG = {
    PROFILES_DIR: "d:\\workspace\\grok\\profiles",
    USER_AGENT: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36',
    REFRESH_INTERVAL_HOURS: 6,
    GROK_URL: "https://grok.com/",
    GROK_IMAGINE_URL: "https://grok.com/imagine"
};

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

/**
 * Validates and refreshes a single Grok profile session
 */
async function refreshProfile(browser, profilePath, profileName) {
    console.log(`\n🔄 Refreshing: ${profileName}...`);

    try {
        const context = await browser.newContext({
            storageState: profilePath,
            userAgent: CONFIG.USER_AGENT,
            viewport: null
        });

        const page = await context.newPage();

        // Test Grok access first
        await page.goto(CONFIG.GROK_URL, { waitUntil: 'domcontentloaded', timeout: 30000 });
        await sleep(5000);

        // Check if logged in
        const hasLogin = await page.locator('a:has-text("Log in"), button:has-text("Log in"), a:has-text("Sign in")').count();

        if (hasLogin > 0) {
            console.log(`   ⚠️  ${profileName} is LOGGED OUT on Grok`);
            console.log(`   ❌ ${profileName} - Manual login required`);
            await context.close();
            return { success: false, needsLogin: true };
        }

        // Check for logged-in indicators
        const hasInput = await page.locator('div.tiptap.ProseMirror, div[contenteditable="true"], textarea').count();
        if (hasInput > 0) {
            console.log(`   ✅ ${profileName} - Grok Chat session active`);
        } else {
            console.log(`   ⚠️  ${profileName} - Grok Chat uncertain, checking Imagine...`);
        }

        // Also validate Grok Imagine access
        await page.goto(CONFIG.GROK_IMAGINE_URL, { waitUntil: 'domcontentloaded', timeout: 30000 });
        await sleep(3000);

        const hasImagineInput = await page.locator('div.tiptap.ProseMirror, div[contenteditable="true"]').count();
        if (hasImagineInput > 0) {
            console.log(`   ✅ ${profileName} - Grok Imagine session validated`);
        } else {
            console.log(`   ⚠️  ${profileName} - Grok Imagine access uncertain`);
        }

        // Save refreshed session state
        await context.storageState({ path: profilePath });
        console.log(`   💾 ${profileName} - Session saved`);

        await context.close();
        return { success: true, needsLogin: false };

    } catch (e) {
        console.log(`   ❌ ${profileName} - Error: ${e.message}`);
        return { success: false, needsLogin: false, error: e.message };
    }
}

/**
 * Main refresh loop
 */
async function keepSessionsAlive(runOnce = false) {
    console.log("🔐 Grok Session Keeper Started");
    console.log(`📋 Refresh Interval: ${CONFIG.REFRESH_INTERVAL_HOURS} hours`);

    if (!fs.existsSync(CONFIG.PROFILES_DIR)) {
        console.log("❌ Profiles directory not found.");
        return;
    }

    const browser = await chromium.launch({
        headless: true,
        channel: 'msedge',
        args: ["--disable-blink-features=AutomationControlled"]
    });

    while (true) {
        const files = fs.readdirSync(CONFIG.PROFILES_DIR).filter(f => f.endsWith('.json'));

        if (files.length === 0) {
            console.log("❌ No profiles found.");
            break;
        }

        console.log(`\n${'='.repeat(50)}`);
        console.log(`🕐 ${new Date().toLocaleString()}`);
        console.log(`📊 Refreshing ${files.length} profiles...`);
        console.log(`${'='.repeat(50)}`);

        const results = {
            success: 0,
            needsLogin: 0,
            errors: 0
        };

        for (const file of files) {
            const profileName = path.parse(file).name;
            const profilePath = path.join(CONFIG.PROFILES_DIR, file);

            const result = await refreshProfile(browser, profilePath, profileName);

            if (result.success) results.success++;
            else if (result.needsLogin) results.needsLogin++;
            else results.errors++;

            await sleep(2000);
        }

        console.log(`\n${'='.repeat(50)}`);
        console.log(`📈 Summary:`);
        console.log(`   ✅ Success: ${results.success}`);
        console.log(`   ⚠️  Needs Login: ${results.needsLogin}`);
        console.log(`   ❌ Errors: ${results.errors}`);
        console.log(`${'='.repeat(50)}\n`);

        if (runOnce) break;

        const waitMs = CONFIG.REFRESH_INTERVAL_HOURS * 60 * 60 * 1000;
        console.log(`⏰ Next refresh in ${CONFIG.REFRESH_INTERVAL_HOURS} hours...`);
        await sleep(waitMs);
    }

    await browser.close();
    console.log("\n✅ Grok Session Keeper Stopped");
}

// Run mode
const runOnce = process.argv.includes('--once');
keepSessionsAlive(runOnce);

