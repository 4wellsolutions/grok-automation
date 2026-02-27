const fs = require('fs');
const path = require('path');

const PROMPTS_DIR = path.join(__dirname, '..', 'prompts');

// Ensure directory exists
if (!fs.existsSync(PROMPTS_DIR)) fs.mkdirSync(PROMPTS_DIR, { recursive: true });

function listPromptFiles() {
    const files = fs.readdirSync(PROMPTS_DIR)
        .filter(f => f.endsWith('.txt') && !f.includes('fail') && !f.includes('success'))
        .sort();

    return files.map(f => {
        const filePath = path.join(PROMPTS_DIR, f);
        const stats = fs.statSync(filePath);
        const content = fs.readFileSync(filePath, 'utf8');
        const prompts = parsePromptContent(content);
        return {
            filename: f,
            basename: path.parse(f).name,
            size: stats.size,
            modified: stats.mtime,
            promptCount: prompts.length
        };
    });
}

function parsePromptContent(content) {
    let prompts = [];

    // Scene-based
    const isSceneBased = /^Scene\s+\d+\s*[—–-]/m.test(content);
    if (isSceneBased) {
        const sceneBlocks = content.split(/(?=^Scene\s+\d+\s*[—–-])/m);
        prompts = sceneBlocks
            .map(block => block.trim())
            .filter(block => block.length > 0 && /^Scene\s+\d+/i.test(block));
        return prompts;
    }

    // Numbered list
    if (/^\d+\.\s/m.test(content)) {
        const lines = content.split(/\r?\n/);
        let currentPrompt = '';
        lines.forEach(line => {
            const trimmed = line.trim();
            if (trimmed.includes('---')) return;
            if (/^\d+\.\s/.test(trimmed)) {
                if (currentPrompt) prompts.push(currentPrompt);
                currentPrompt = trimmed.replace(/^\d+\.\s/, '').trim();
            } else if (trimmed.length > 0 && !trimmed.includes('=======')) {
                currentPrompt += ' ' + trimmed;
            }
        });
        if (currentPrompt) prompts.push(currentPrompt);
        return prompts;
    }

    // Block paragraphs
    let blocks = content.split(/\n\s*\n/);
    prompts = blocks.map(p => p.trim())
        .filter(p => p.length > 0 && !p.includes('=======') && !p.includes('---'));
    if (prompts.length === 0 && content.trim().length > 0) {
        prompts = [content.trim()];
    }
    return prompts;
}

function getPromptFile(basename) {
    const filePath = path.join(PROMPTS_DIR, `${basename}.txt`);
    if (!fs.existsSync(filePath)) return null;
    const content = fs.readFileSync(filePath, 'utf8');
    const prompts = parsePromptContent(content);
    return { basename, content, prompts };
}

function uploadPromptFile(filename, content) {
    if (!filename.endsWith('.txt')) filename += '.txt';
    const filePath = path.join(PROMPTS_DIR, filename);
    fs.writeFileSync(filePath, content, 'utf8');
    return { filename, path: filePath };
}

function deletePromptFile(basename) {
    const filePath = path.join(PROMPTS_DIR, `${basename}.txt`);
    if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
        return true;
    }
    return false;
}

function loadAllPrompts() {
    const files = fs.readdirSync(PROMPTS_DIR)
        .filter(f => f.endsWith('.txt') && !f.includes('fail') && !f.includes('success'))
        .sort();

    const allPrompts = [];
    for (const file of files) {
        const baseName = path.parse(file).name;
        const filePath = path.join(PROMPTS_DIR, file);
        const content = fs.readFileSync(filePath, 'utf8');
        const prompts = parsePromptContent(content);
        prompts.forEach((text, index) => {
            allPrompts.push({
                filename: baseName,
                promptIndex: index + 1,
                text,
                globalRetryCount: 0
            });
        });
    }
    return allPrompts;
}

module.exports = {
    PROMPTS_DIR,
    listPromptFiles,
    parsePromptContent,
    getPromptFile,
    uploadPromptFile,
    deletePromptFile,
    loadAllPrompts
};
