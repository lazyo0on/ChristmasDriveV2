'use strict';

const { spawn, execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const http = require('http');

const ROOT = __dirname;
const PORT = Number(process.env.PORT) || 3000;
const HEALTH_URL = `http://127.0.0.1:${PORT}/health`;

function findCloudflared() {
    const candidates = [
        path.join(ROOT, 'cloudflared.exe'),
        'C:\\Program Files (x86)\\cloudflared\\cloudflared.exe',
        'C:\\Program Files\\cloudflared\\cloudflared.exe',
        path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'WinGet', 'Links', 'cloudflared.exe')
    ];
    for (const c of candidates) {
        if (c && fs.existsSync(c)) return c;
    }
    try {
        const found = execSync('where.exe cloudflared', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim().split(/\r?\n/)[0];
        if (found && fs.existsSync(found)) return found;
    } catch (e) {}
    return null;
}

function checkHealth() {
    return new Promise((resolve) => {
        const req = http.get(HEALTH_URL, { timeout: 1000 }, (res) => {
            res.resume();
            resolve(res.statusCode === 200);
        });
        req.on('error', () => resolve(false));
        req.on('timeout', () => { req.destroy(); resolve(false); });
    });
}

async function waitForServer(timeoutMs = 12000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
        if (await checkHealth()) return true;
        await new Promise(r => setTimeout(r, 300));
    }
    return false;
}

function copyToClipboard(text) {
    try {
        const p = spawn('clip', [], { stdio: ['pipe', 'ignore', 'ignore'] });
        p.stdin.end(text);
    } catch (e) {}
}

function openBrowser(url) {
    try {
        spawn('cmd.exe', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' }).unref();
    } catch (e) {}
}

(async () => {
    console.log('');
    console.log('==============================================================');
    console.log('   산타 선물 대작전 — 원클릭 게임 서버 + Cloudflare 터널');
    console.log('==============================================================');
    console.log('');

    const cfBin = findCloudflared();
    if (!cfBin) {
        console.error('[오류] cloudflared가 설치되어 있지 않습니다.');
        console.error('       PowerShell에서 아래 명령어를 1회 실행해 설치한 뒤 다시 실행해 주세요:');
        console.error('       winget install --id Cloudflare.cloudflared');
        process.exit(1);
    }

    let serverProc = null;
    const alreadyRunning = await checkHealth();
    if (alreadyRunning) {
        console.log(`[1/2] 로컬 게임 서버(포트 ${PORT})가 이미 실행 중입니다.`);
    } else {
        console.log(`[1/2] 로컬 게임 서버(포트 ${PORT})를 시작하는 중...`);
        serverProc = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
            cwd: ROOT,
            stdio: ['ignore', 'pipe', 'pipe']
        });
        serverProc.stdout.on('data', d => process.stdout.write(`      [서버] ${d}`));
        serverProc.stderr.on('data', d => process.stderr.write(`      [서버 오류] ${d}`));
        const ok = await waitForServer(12000);
        if (!ok) {
            console.error('[오류] 로컬 게임 서버 시작에 실패했습니다.');
            if (serverProc) serverProc.kill();
            process.exit(1);
        }
        console.log(`      로컬 서버 준비 완료! (http://localhost:${PORT})`);
    }

    console.log('[2/2] Cloudflare 터널 주소를 발급받는 중... (3~6초 소요)');
    const cfProc = spawn(cfBin, ['tunnel', '--url', `http://127.0.0.1:${PORT}`], {
        cwd: ROOT,
        stdio: ['ignore', 'pipe', 'pipe']
    });

    let urlFound = false;
    const handleCfLog = (chunk) => {
        const text = String(chunk);
        const match = text.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
        if (match && !urlFound) {
            urlFound = true;
            const publicUrl = match[0];
            copyToClipboard(publicUrl);
            console.log('');
            console.log('**************************************************************');
            console.log('  접속 주소가 생성되었습니다! (클립보드 자동 복사 완료)');
            console.log('');
            console.log(`    ${publicUrl}`);
            console.log('');
            console.log('  - 잠시 후 브라우저가 자동으로 열립니다.');
            console.log('  - [방 만들기]를 누르면 QR코드와 방 코드가 바로 표시됩니다.');
            console.log('  - 행사를 마치기 전까지 이 검은 창을 닫지 마세요!');
            console.log('    (종료하려면 Ctrl+C 또는 창 닫기)');
            console.log('**************************************************************');
            console.log('');
            setTimeout(() => openBrowser(publicUrl), 1200);
        }
    };

    cfProc.stdout.on('data', handleCfLog);
    cfProc.stderr.on('data', handleCfLog);

    const shutdown = () => {
        console.log('\n[종료] Cloudflare 터널과 게임 서버를 정리합니다...');
        try { cfProc.kill(); } catch (e) {}
        if (serverProc) {
            try { serverProc.kill(); } catch (e) {}
        }
        process.exit(0);
    };

    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
    cfProc.on('exit', (code) => {
        console.log(`\n[안내] Cloudflare 터널이 종료되었습니다 (code=${code}).`);
        if (serverProc) {
            try { serverProc.kill(); } catch (e) {}
        }
        process.exit(code || 0);
    });
})();
