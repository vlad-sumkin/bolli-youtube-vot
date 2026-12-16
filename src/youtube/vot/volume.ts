// Invokes bundled org.bolli.youtube.vot/setVolume first, falling back to volume.sh via root hbchannel.

import { lunaAsk } from '../core/luna.js';
import { appId, asRoot, folder, NO_CHANNEL, NO_ROOT } from '../ui/app-files.js';
import { hasVotService } from './protocol.js';

export interface HardwareVolumeResult {
    ok: boolean;
    applied: number;
}

var rootUnavailable = false;

function volumeScriptPath(): string {
    var dir = folder();
    if (!dir) {
        return '';
    }
    var next = dir.replace(/\/applications\/[^/]+\/$/, '/services/org.bolli.youtube.vot/volume.sh');
    if (next === dir || !/^\/[\w\/.-]+\/volume\.sh$/.test(next)) {
        return '';
    }
    return next;
}

function safeAppId(): string {
    var id = appId();
    return id && /^[\w.-]+$/.test(id) ? id : 'org.bolli.youtube';
}

function fallbackViaScript(vol: number, aid: string): Promise<HardwareVolumeResult> {
    if (rootUnavailable) {
        return Promise.resolve({ ok: false, applied: 0 });
    }
    var script = volumeScriptPath();
    if (!script) {
        return Promise.resolve({ ok: false, applied: 0 });
    }
    var cmd = '/bin/sh ' + script + ' ' + vol + ' ' + aid;
    return asRoot(cmd).then(function (stdout) {
        var lines = String(stdout || '').replace(/^\s+|\s+$/g, '').split(/\r?\n/);
        var last = lines.length ? lines[lines.length - 1] : '';
        try {
            var parsed = JSON.parse(last || '{}') as { ok?: boolean; applied?: number };
            return { ok: !!parsed.ok, applied: Number(parsed.applied) || 0 };
        } catch (e) {
            return { ok: false, applied: 0 };
        }
    }, function (err: Error) {
        if (err && (err.message === NO_CHANNEL || err.message === NO_ROOT)) {
            rootUnavailable = true;
        }
        return { ok: false, applied: 0 };
    });
}

export function setHardwareVideoVolume(percent: number): Promise<HardwareVolumeResult> {
    if (!hasVotService()) {
        return Promise.resolve({ ok: false, applied: 0 });
    }
    var num = Number(percent);
    var vol = isFinite(num) ? Math.max(0, Math.min(100, Math.round(num))) : 100;
    var aid = safeAppId();
    return lunaAsk('luna://org.bolli.youtube.vot/setVolume', { volume: vol, appId: aid }, 3000).then(function (reply) {
        if (reply && reply.ok && !reply.needsElevation) {
            return { ok: true, applied: Number(reply.applied) || 0 };
        }
        return fallbackViaScript(vol, aid);
    }, function () {
        return fallbackViaScript(vol, aid);
    });
}
