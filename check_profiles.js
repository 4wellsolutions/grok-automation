const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const CONFIG = {
    PROFILES_DIR: "d:\\workspace\\grok\\profiles",
    URL: "https://grok.com/",
    USER_AGENT: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36'
};

async function checkProfiles() {
    console.log("🔍 Checking Grok Profile Status...");

    if (!fs.existsSync(CONFIG.PROFILES_DIR)) {
        console.log("❌ Profiles directory not found.");
        return;
    }

    const files = fs.readdirSync(CONFIG.PROFILES_DIR).filter(f => f.endsWith('.json'));
    if (files.length === 0) {
        console.log("❌ No profiles found.");
        return;
    }

    const browser = await chromium.launch({ headless: true, channel: 'msedge' });

    console.log(`\nFound ${files.length} profiles. Testing Grok login status...\n`);
    console.log("----------------------------------------");

    for (const file of files) {
        const profileName = path.parse(file).name;
        const profilePath = path.join(CONFIG.PROFILES_DIR, file);
        let status = "❓ Unknown";

        try {
            const context = await browser.newContext({
                storageState: profilePath,
                userAgent: CONFIG.USER_AGENT
            });
            const page = await context.newPage();

            // Go to Grok
            await page.goto(CONFIG.URL, { waitUntil: 'domcontentloaded', timeout: 30000 });
            await new Promise(r => setTimeout(r, 5000));

            // Check for Grok login indicators
            try {
                const hasInput = await page.locator('div.tiptap.ProseMirror, div[contenteditable="true"], textarea').count();
                const hasLogin = await page.locator('a:has-text("Log in"), button:has-text("Log in"), a:has-text("Sign in")').count();

                if (hasInput > 0 && hasLogin === 0) {
                    status = "✅ LOGGED IN";
                } else if (hasLogin > 0) {
                    status = "❌ LOGGED OUT";
                } else {
                    status = "⚠️  UNCERTAIN (No clear indicator)";
                }
            } catch (e) {
                status = "⚠️  UNCERTAIN (Timeout/Error)";
            }

            await context.close();
        } catch (e) {
            status = `❌ ERROR: ${e.message}`;
        }

        console.log(`User: ${profileName.padEnd(20)} | Status: ${status}`);
    }

    console.log("----------------------------------------");
    await browser.close();
    console.log("\nDone.");
}

checkProfiles();
