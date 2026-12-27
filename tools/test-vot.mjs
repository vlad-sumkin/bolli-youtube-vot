// Unit & integration tests for compiled ES5 VOT modules under build/tsc/src/youtube/vot/.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import vm from 'node:vm';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const GOLDEN = {
    hmacAbc123: 'bbf0d542c0ab22ca42de20d72d144a923343df53b643a1ce9b580855accdff42',
    sessHex: '0a2064656164626565663031323334353637646561646265656630313233343536371211766964656f2d7472616e736c6174696f6e',
    trHex: '1a1c68747470733a2f2f796f7574752e62652f64517734773957675863512801310000000000b06a4038014200480050007202727578018001029001019a0113d0a2d0b5d181d18220d0b2d0b8d0b4d0b5d0be',
    partialHex: '0a0474696431121468747470733a2f2f796f7574752e62652f61626322160a0908021205010203040510031a0566696c65312001'
};

const ROOT = path.resolve(import.meta.dirname, '..');
const TSC_ROOT = path.join(ROOT, 'build/tsc/src/youtube');

// Minimal CommonJS/ESM loader over Rollup/TSC ES2015 modules transformed via TypeScript transpile for Node tests.
import ts from 'typescript';

const moduleCache = new Map();
function loadModule(relFromYoutube) {
    const clean = relFromYoutube.replace(/^\.\//, '');
    const full = path.resolve(ROOT, 'src/youtube', clean.replace(/\.js$/, '.ts'));
    if (moduleCache.has(full)) return moduleCache.get(full).exports;

    if (full.endsWith('/api/sha256.ts')) {
        const mod = {
            exports: {
                sha256: (u8) => new Uint8Array(crypto.createHash('sha256').update(Buffer.from(u8)).digest()),
                hmacSha256: (k, d) => new Uint8Array(crypto.createHmac('sha256', Buffer.from(k)).update(Buffer.from(d)).digest()),
                digest: async (u8) => new Uint8Array(crypto.createHash('sha256').update(Buffer.from(u8)).digest()),
                hmacSigner: (k) => async (d) => new Uint8Array(crypto.createHmac('sha256', Buffer.from(k)).update(Buffer.from(d)).digest())
            }
        };
        moduleCache.set(full, mod);
        return mod.exports;
    }

    const src = fs.readFileSync(full, 'utf8');
    const out = ts.transpileModule(src, {
        compilerOptions: { target: ts.ScriptTarget.ES5, module: ts.ModuleKind.CommonJS, esModuleInterop: false }
    });
    const mod = { exports: {} };
    moduleCache.set(full, mod);
    const localRequire = (spec) => {
        const dir = path.dirname(full);
        const resolved = path.resolve(dir, spec);
        const rel = path.relative(path.join(ROOT, 'src/youtube'), resolved);
        return loadModule(rel);
    };
    const sandbox = {
        module: mod,
        exports: mod.exports,
        require: localRequire,
        Buffer, Uint8Array, Int32Array, Float32Array, DataView, ArrayBuffer,
        Math, Date, JSON, Promise, Object, Array, String, Number, Error, isFinite,
        encodeURIComponent, decodeURIComponent,
        btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
        setTimeout, clearTimeout,
        crypto: crypto.webcrypto
    };
    vm.runInNewContext(out.outputText, sandbox, { filename: full });
    return mod.exports;
}

const votCrypto = loadModule('vot/crypto.ts');
const votProto = loadModule('vot/protocol.ts');
const votPlayer = loadModule('vot/player.ts');

// 1. UTF-8 & Base64 roundtrip + HMAC parity with Node crypto & Cobalt protocol.js
const testStr = 'Привет VOT 🚀! Hello';
const u8 = votCrypto.utf8Bytes(testStr);
assert.equal(votCrypto.bytesToUtf8(u8), testStr);
assert.equal(votCrypto.bytesToBase64(u8), Buffer.from(u8).toString('base64'));
assert.deepEqual(Buffer.from(votCrypto.base64ToBytes(votCrypto.bytesToBase64(u8))), Buffer.from(u8));
assert.equal(votCrypto.bytesToBase64(new Uint8Array([0xff])), '/w==');
assert.deepEqual(Array.from(votCrypto.base64ToBytes('/w==')), [0xff]);
assert.equal(votProto.hasVotService(), false);
assert.equal(votProto.hmacHex('abc-123'), GOLDEN.hmacAbc123);

// 2. Protobuf session request golden vector
const sessA = Buffer.from(votProto.encodeSessionRequest('deadbeef01234567deadbeef01234567', 'video-translation'));
assert.equal(sessA.toString('hex'), GOLDEN.sessHex);

// 3. Protobuf translation request golden vector
const trOpts = {
    url: 'https://youtu.be/dQw4w9WgXcQ',
    firstRequest: true,
    duration: 213.5,
    language: '',
    responseLanguage: 'ru',
    videoTitle: 'Тест видео',
    useLiveVoices: true
};
const trA = Buffer.from(votProto.encodeTranslationRequest(trOpts));
assert.equal(trA.toString('hex'), GOLDEN.trHex);

// 4. Partial audio upload request golden vector
const chunk = Buffer.from([1, 2, 3, 4, 5]);
const paA = Buffer.from(votProto.encodePartialAudioRequest('tid1', 'https://youtu.be/abc', 'file1', 3, 1, 2, chunk));
assert.equal(paA.toString('hex'), GOLDEN.partialHex);

// 5. normalizeLangCode edge cases
assert.equal(votProto.normalizeLangCode('ru-RU'), 'ru');
assert.equal(votProto.normalizeLangCode('en-US.4'), 'en');
assert.equal(votProto.normalizeLangCode('ja.4'), 'ja');
assert.equal(votProto.normalizeLangCode('iw'), 'he');

// 6. Bundled webOS JS service checks (ES5 syntax, allowlist, header stripping, protobuf parity)
const acorn = require('acorn');
const svcPath = path.join(ROOT, 'services/org.bolli.youtube.vot/service.js');
const svcCode = fs.readFileSync(svcPath, 'utf8');
acorn.parse(svcCode, { ecmaVersion: 5 });
assert.equal(/\bnew\s+URL\s*\(/.test(svcCode), false);
const svc = require(svcPath);
assert.equal(svc.isAllowedHost('api.browser.yandex.ru'), true);
assert.equal(svc.isAllowedHost('oauth.yandex.ru'), true);
assert.equal(svc.isAllowedHost('login.yandex.ru'), true);
assert.equal(svc.isAllowedHost('www.youtube.com'), true);
assert.equal(svc.isAllowedHost('vtrans.s3-private.mds.yandex.net'), true);
assert.equal(svc.isAllowedHost('rr1---sn.googlevideo.com'), true);
assert.equal(svc.isAllowedHost('evil.example.com'), false);
assert.equal(svc.isAllowedHost('api.browser.yandex.ru.evil.com'), false);
const hdrs = svc.cleanHeaders({ Origin: 'file://', Referer: 'file:///', Host: 'x', 'Sec-Vtrans-Sk': 'sk1', 'X-Test': '1' }, 5);
assert.equal(hdrs.Origin, undefined);
assert.equal(hdrs.Referer, undefined);
assert.equal(hdrs.Host, undefined);
assert.equal(hdrs['Sec-Vtrans-Sk'], 'sk1');
assert.equal(hdrs['Content-Length'], '5');
assert.ok(hdrs['User-Agent'] && hdrs['User-Agent'].indexOf('YaBrowser') !== -1);
assert.equal(svc.hmacHex('abc-123'), votProto.hmacHex('abc-123'));
assert.deepEqual(svc.encodeEmptyAudioRequest('tid1', 'https://youtu.be/abc'), Buffer.from(votProto.encodeEmptyAudioRequest('tid1', 'https://youtu.be/abc')));
assert.deepEqual(svc.encodePartialAudioRequest('tid1', 'https://youtu.be/abc', 'file1', 3, 1, 2, chunk), paA);
assert.deepEqual(svc.selectPipelines([
    { id: 'hdmi_1', type: 'tv', currentAppId: 'com.webos.app.hdmi3' },
    { id: 'vtc_1', type: 'vtclient' },
    { id: 'avc_1', type: 'avconnector', currentAppId: 'com.webos.app.hdmi3' },
    { id: 'yt_1', type: 'media', currentAppId: 'org.bolli.youtube' },
    { id: 'other_1', type: 'media', currentAppId: 'org.other.app' }
], 'org.bolli.youtube'), ['yt_1']);
assert.deepEqual(svc.selectPipelines({ pipelines: [
    { id: 'v_1', type: 'video', appId: 'org.other.app' }
] }, 'org.bolli.youtube'), ['v_1']);
assert.deepEqual(svc.selectHardwareInputs({
    audio: [
        { source: 'AMIXER0', sink: 'MAIN' },
        { source: 'PCM0', sink: 'MAIN' },
        { source: 'PULSE0', sink: 'MAIN' },
        { source: 'HDMI1', sink: 'MAIN' },
        { source: 'ADEC1', sink: 'MAIN' },
        { source: 'MEDIA0', sink: 'OPTICAL' },
        { source: 'ADEC1', sink: 'MAIN' }
    ]
}), [
    { source: 'ADEC1', sink: 'MAIN' },
    { source: 'MEDIA0', sink: 'OPTICAL' }
]);

// 7. Bundled fast BusyBox sh hardware volume script checks
const volShPath = path.join(ROOT, 'services/org.bolli.youtube.vot/volume.sh');
execFileSync('sh', ['-n', volShPath]);
const volTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vot-vol-test-'));
try {
    const mockLuna = path.join(volTmpDir, 'mock-luna-send.sh');
    const callsLog = path.join(volTmpDir, 'calls.log');
    const stateFile = path.join(volTmpDir, 'state');
    fs.writeFileSync(mockLuna, `#!/bin/sh
echo "$*" >> ${JSON.stringify(callsLog)}
case "$*" in
  *getActivePipelines*)
    echo '[{"resource":[{"resource":"HDMI_INPUT","index":2}],"type":"tv","id":"hdmi_1","currentAppId":"com.webos.app.hdmi3"},{"resource":[],"type":"vtclient","id":"vtc_1"},{"resource":[],"type":"avconnector","id":"avc_1","currentAppId":"com.webos.app.hdmi3"},{"resource":[{"resource":"ADEC","index":0}],"type":"media","id":"yt_1","currentAppId":"org.bolli.youtube"},{"resource":[],"type":"media","id":"other_1","currentAppId":"org.other.app"}]'
    ;;
  *audio/getStatus*)
    echo '{"audio":[{"source":"AMIXER0","sink":"MAIN"},{"source":"PCM0","sink":"MAIN"},{"source":"PULSE0","sink":"MAIN"},{"source":"HDMI1","sink":"MAIN"},{"source":"ADEC0","sink":"MAIN"},{"source":"MEDIA0","sink":"OPTICAL"},{"source":"ADEC0","sink":"MAIN"}],"returnValue":true}'
    ;;
  *)
    echo '{"returnValue":true}'
    ;;
esac
`, { mode: 0o755 });
    const duckOut = JSON.parse(execFileSync('sh', [volShPath, '15', 'org.bolli.youtube'], {
        env: { ...process.env, LUNA_SEND: mockLuna, VOT_VOL_STATE: stateFile },
        encoding: 'utf8'
    }).trim());
    assert.deepEqual(duckOut, { ok: true, applied: 3, volume: 15, muted: false });
    const calls = fs.readFileSync(callsLog, 'utf8');
    assert.ok(calls.includes('"mediaId":"yt_1","volume":15'));
    assert.ok(!calls.includes('hdmi_1'));
    assert.ok(!calls.includes('vtc_1'));
    assert.ok(!calls.includes('other_1'));
    assert.ok(calls.includes('"source":"ADEC0","sink":"MAIN","volume":15'));
    assert.ok(calls.includes('"source":"MEDIA0","sink":"OPTICAL","volume":15'));
    assert.ok(!calls.includes('AMIXER0'));
    assert.ok(!calls.includes('PCM0'));
    assert.ok(!calls.includes('PULSE0'));
    assert.ok(fs.existsSync(stateFile));

    const restoreOut = JSON.parse(execFileSync('sh', [volShPath, '100', 'org.bolli.youtube'], {
        env: { ...process.env, LUNA_SEND: mockLuna, VOT_VOL_STATE: stateFile },
        encoding: 'utf8'
    }).trim());
    assert.deepEqual(restoreOut, { ok: true, applied: 3, volume: 100, muted: false });
    assert.equal(fs.existsSync(stateFile), false);
} finally {
    fs.rmSync(volTmpDir, { recursive: true, force: true });
}

// 8. MPEG MP3 frame parser & Xing tag helpers (vot/player.ts)
// MPEG-2 Layer III 128 kbps 22050 Hz unpadded frame length: floor(72000 * 128 / 22050) = 417 bytes
// Header bytes: 0xff, 0xf3 (ver=2, layer=1), 0xc0 (brIdx=12=128kbps, srIdx=0=22050Hz, pad=0), 0x00
const mp3Buf = new Uint8Array(2000);
// Put 20 bytes of junk + false 0xff 0xe0 sync at byte 10 (ver=0, bad brIdx=15)
mp3Buf[10] = 0xff;
mp3Buf[11] = 0xe3;
mp3Buf[12] = 0xf0;
const frameLen = 417;
for (let f = 0; f < 3; f++) {
    const off = 20 + f * frameLen;
    mp3Buf[off] = 0xff;
    mp3Buf[off + 1] = 0xf3;
    mp3Buf[off + 2] = 0xc0;
    mp3Buf[off + 3] = 0x00;
}
// Put ASCII 'Xing' in frame 0
mp3Buf[40] = 0x58;
mp3Buf[41] = 0x69;
mp3Buf[42] = 0x6e;
mp3Buf[43] = 0x67;
const f0 = JSON.parse(JSON.stringify(votPlayer.parseMp3Frame(mp3Buf, 20)));
assert.deepEqual(f0, { len: 417, br: 128, sr: 22050 });
const syncFound = JSON.parse(JSON.stringify(votPlayer.findMp3Sync(mp3Buf, 0)));
assert.deepEqual(syncFound, { pos: 20, br: 128, sr: 22050, len: 417 });
assert.equal(votPlayer.hasXingTag(mp3Buf, 20, 417), true);
assert.equal(votPlayer.hasXingTag(mp3Buf, 20 + 417, 417), false);
const walked = JSON.parse(JSON.stringify(votPlayer.walkMp3Frames(mp3Buf, 20 + 417)));
assert.deepEqual(walked, { end: 20 + 3 * 417, frames: 2 });

// 9. Unity playback check (vot/player.ts — zero gain/limiter/compressor DSP, direct 100% AudioBuffer)
const playerSrc = fs.readFileSync(path.join(ROOT, 'src/youtube/vot/player.ts'), 'utf8');
assert.equal(/\b(createGain|createDynamicsCompressor|softClip|buildBoostedSlice|buildCleanSlice|measureSpeechRms|BASE_MAKEUP_GAIN)\b/.test(playerSrc), false);
assert.equal(typeof votPlayer.VotAudioPlayer, 'function');

// 10. Real build artifact sanity checks
assert.ok(fs.existsSync(path.join(TSC_ROOT, 'vot/controller.js')));
assert.ok(fs.existsSync(path.join(ROOT, 'apps/bolli-youtube/app-rest.js')));
assert.ok(fs.existsSync(path.join(ROOT, 'apps/bolli-youtube/app-more.js')));
assert.ok(fs.existsSync(path.join(ROOT, 'apps/bolli-youtube/app-start.js')));
assert.ok(fs.existsSync(path.join(ROOT, 'apps/bolli-youtube/logo-yt.webp')));
assert.ok(fs.existsSync(path.join(ROOT, 'apps/bolli-youtube/icon-yt-130.png')));

// 11. Upstream Hook Integrity Guard (verifies upstream updates did not drop VOT hooks)
const hookChecks = [
    ['apps/bolli-youtube/appinfo.json', ['icon-yt-80.png', 'icon-yt-130.png', '#ffffff', '"handlesRelaunch": true']],
    ['src/youtube/api/version-check.ts', ["var CHECK_URL = 'https://raw.githubusercontent.com/vlad-sumkin/bolli-youtube-vot/updates';"]],
    ['src/youtube/api/update.ts', ["var LIST = 'https://raw.githubusercontent.com/vlad-sumkin/bolli-youtube-vot/updates/apps.json';"]],
    ['src/youtube/api/prefs.ts', ["where: 'player', action: 'vot'", "logo: 'youtube'", "homeIcon: 'youtube'", 'videoClockEnd', 'longTitles']],
    ['src/youtube/core/i18n.ts', ["load<string>(LANGUAGE_KEY) || 'ru'"]],
    ['src/youtube/vot/i18n.ts', ['Русская озвучка видео (VOT)']],
    ['src/youtube/ui/home-screen.ts', ["APP_COLOR = '#ffffff'"]],
    ['src/youtube/ui/logo.ts', ['logo-yt']],
    ['src/youtube/ui/toast.ts', ['export function hideToast']],
    ['src/youtube/views/shortcuts.ts', ["player('vot'", "go('playlists'"]],
    ['src/youtube/views/settings.ts', ['votSettingsGroup', 'End time under the clock', 'Long titles']],
    ['src/youtube/views/videos.ts', ['this.atOnce = true;', 'renewRetries', 'renewTimer']],
    ['src/youtube/api/youtube.ts', ['retried?: boolean', "endpoint === 'browse' || endpoint === 'search' || endpoint === 'guide'"]],
    ['src/youtube/main.ts', ['HOME_REFRESH_MS', 'refreshMs: HOME_REFRESH_MS']],
    ['src/youtube/vot/settings.ts', ['providerItem', 'google']],
    ['src/youtube/player/own-player.ts', ['votContext():', 'captions:', 'votOnVideoChange();']],
    ['services/org.bolli.youtube.vot/service.js', ['edgeTts', 'translate.googleapis.com']],
    ['src/youtube/main.ts', ['setVotContextProvider', 'votWarmup', 'votToggle', 'getVotAuthLayer', 'handleVotAuthKey', "s.action === 'vot'", 'FEplaylist_aggregation']],
    ['src/youtube/ui/theme.ts', ["id: 'matrix'", "name: 'Matrix'", '#171b17', '#0a0e0a', '#d1fadf', '#b3ecbf']],
    ['apps/bolli-youtube/lang/ru.json', ['матовый тёмно-зелёный графит']]
];
for (const [relPath, needles] of hookChecks) {
    const content = fs.readFileSync(path.join(ROOT, relPath), 'utf8');
    for (const needle of needles) {
        assert.ok(content.includes(needle), `Missing VOT hook "${needle}" in ${relPath}`);
    }
}
const vcSrc = fs.readFileSync(path.join(ROOT, 'src/youtube/api/version-check.ts'), 'utf8');
assert.equal(vcSrc.includes('bolli-version.workers.dev'), false, 'version-check.ts still points to upstream worker');
const updSrc = fs.readFileSync(path.join(ROOT, 'src/youtube/api/update.ts'), 'utf8');
assert.equal(updSrc.includes('aktiwers.github.io/bolli-homebrew'), false, 'update.ts still points to upstream apps.json');

// 12. Update manifest generator check
const manifestTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vot-manifest-test-'));
try {
    const dummyIpk = path.join(manifestTmpDir, 'org.bolli.youtube_0.1.402_all.ipk');
    fs.writeFileSync(dummyIpk, 'dummy-ipk-bytes');
    const outDir = path.join(manifestTmpDir, 'updates');
    execFileSync('python3', [
        path.join(ROOT, 'tools/generate-update-manifests.py'),
        '--version', '0.1.402',
        '--ipk', dummyIpk,
        '--out-dir', outDir
    ]);
    const checkJson = JSON.parse(fs.readFileSync(path.join(outDir, 'v1/check'), 'utf8'));
    assert.match(checkJson.latest, /^\d+\.\d+\.\d+$/);
    const appsJson = JSON.parse(fs.readFileSync(path.join(outDir, 'apps.json'), 'utf8'));
    const manifest = appsJson.packages?.[0]?.manifest;
    assert.ok(manifest, 'Missing packages[0].manifest in generated apps.json');
    assert.equal(manifest.id, 'org.bolli.youtube');
    assert.equal(manifest.version, '0.1.402');
    assert.ok(typeof manifest.ipkUrl === 'string' && manifest.ipkUrl.startsWith('https://'));
    assert.match(manifest.ipkHash?.sha256 || '', /^[0-9a-f]{64}$/);
} finally {
    fs.rmSync(manifestTmpDir, { recursive: true, force: true });
}

// 13. Google VOT & Edge TTS checks
const edgeSvc = require(path.join(ROOT, 'services/org.bolli.youtube.vot/service.js'));
assert.equal(edgeSvc.isAllowedHost('translate.googleapis.com'), true, 'translate.googleapis.com must be allowlisted');
const tok1 = edgeSvc.generateEdgeSecMsGec(1766232000000, '6A5AA1D4EAFF4E9FB37E23D68491D6F4');
const tok2 = edgeSvc.generateEdgeSecMsGec(1766232100000, '6A5AA1D4EAFF4E9FB37E23D68491D6F4');
const tok3 = edgeSvc.generateEdgeSecMsGec(1766232300000, '6A5AA1D4EAFF4E9FB37E23D68491D6F4');
assert.match(tok1, /^[0-9A-F]{16}-[0-9A-F]{64}$/, 'Edge Sec-MS-GEC format mismatch');
assert.equal(tok1, tok2, 'Edge Sec-MS-GEC must stay constant within 5-minute window');
assert.notEqual(tok1, tok3, 'Edge Sec-MS-GEC must rotate on next 5-minute window');
const ssml = edgeSvc.buildEdgeSsml('A < B & "C"', 'ru-RU-DmitryNeural', 'ru-RU');
assert.ok(ssml.includes('A &lt; B &amp; &quot;C&quot;'), 'SSML must escape XML chars');
assert.ok(ssml.includes("name='ru-RU-DmitryNeural'") && ssml.includes("xml:lang='ru-RU'"), 'SSML attributes missing');

const gTrans = loadModule('vot/google-transcript.js');
const sampleJson3 = JSON.stringify({
    events: [
        { tStartMs: 0, dDurationMs: 2500, segs: [{ utf8: 'Hello [music] world.' }] },
        { tStartMs: 1000, dDurationMs: 100, aAppend: 1, segs: [{ utf8: '\n' }] },
        { tStartMs: 2000, dDurationMs: 2200, segs: [{ utf8: 'How are\nyou?' }] },
        { tStartMs: 4200, dDurationMs: 1000, segs: [{ utf8: '♪' }] }
    ]
});
const merged = gTrans.parseJson3AndMerge(sampleJson3);
assert.equal(merged.length, 2, 'Expected 2 merged caption sentences');
assert.equal(merged[0].origText, 'Hello world.');
assert.equal(merged[0].endSec, 2, 'Expected overlapping caption end clamped to next start');
assert.equal(merged[1].origText, 'How are you?');
const picked = gTrans.chooseCaptionTrack([
    { url: 'https://www.youtube.com/api/timedtext?t=1', language: 'en', kind: 'asr' },
    { url: 'https://www.youtube.com/api/timedtext?t=2', language: 'en', kind: 'own' },
    { url: 'https://www.youtube.com/api/timedtext?t=3', language: 'ru', kind: 'translated' }
], 'ru', 'en');
assert.equal(picked?.url, 'https://www.youtube.com/api/timedtext?t=2', 'Should prefer own original track over asr/translated');

console.log('ALL UNIT CHECKS PASSED (UTF-8, Base64, HMAC, Protobuf golden vectors, MP3 frames, unity audio, service & volume ES5/filters, ES5 build outputs, upstream hook guard, update manifests, Google VOT/Edge TTS)');
