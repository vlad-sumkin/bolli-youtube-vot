// Self-contained Yandex OAuth QR & TV keypad modal for VOT Lively Voices.

import { h, setText, toggleClass } from '../core/dom.js';
import { digit, KEY } from '../core/keys.js';
import { takesPointer } from '../core/pointer.js';
import { drawQr } from '../ui/qr.js';
import { toast } from '../ui/toast.js';
import { vt } from './i18n.js';
import { AuthSession, createAuthSession, exchangeCodeOrToken } from './oauth.js';

var ROWS: string[][] = [
    ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'],
    ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'],
    ['k', 'l', 'm', 'n', 'o', 'p', 'q', 'r', 's', 't'],
    ['u', 'v', 'w', 'x', 'y', 'z', 'BKSP', 'CLR'],
    ['SUBMIT', 'CANCEL']
];

var STYLE_TEXT = [
    '.by-vot-backdrop{position:absolute;left:0;top:0;width:1280px;height:720px;z-index:95;background:rgba(0,0,0,.84);display:-webkit-flex;display:flex;-webkit-align-items:center;align-items:center;-webkit-justify-content:center;justify-content:center;font-family:inherit;color:#f1f1f1}',
    '.by-vot-card{width:960px;background:#18181b;border:2px solid #303036;border-radius:18px;padding:28px 34px;box-sizing:border-box;box-shadow:0 20px 60px rgba(0,0,0,.65)}',
    '.by-vot-title{font-size:28px;font-weight:700;margin:0 0 18px;color:#fff}',
    '.by-vot-body{display:-webkit-flex;display:flex;-webkit-align-items:flex-start;align-items:flex-start}',
    '.by-vot-left{width:260px;margin-right:32px;text-align:center}',
    '.by-vot-qrbox{width:244px;height:244px;background:#fff;border-radius:12px;display:-webkit-flex;display:flex;-webkit-align-items:center;align-items:center;-webkit-justify-content:center;justify-content:center;margin:0 auto 12px}',
    '.by-vot-hint{font-size:16px;line-height:1.4;color:#b8b8c2;text-align:left;white-space:pre-line}',
    '.by-vot-right{-webkit-flex:1;flex:1}',
    '.by-vot-label{font-size:18px;color:#c8c8d2;margin-bottom:8px}',
    '.by-vot-code{height:48px;line-height:48px;padding:0 16px;font-size:24px;letter-spacing:2px;font-weight:700;background:#101014;border:2px solid #3a3a44;border-radius:10px;color:#fff;margin-bottom:14px;overflow:hidden}',
    '.by-vot-status{min-height:22px;font-size:16px;color:#a4a4b0;margin-bottom:10px}',
    '.by-vot-status--err{color:#ff6b6b}',
    '.by-vot-row{display:-webkit-flex;display:flex;margin-bottom:8px}',
    '.by-vot-key{height:44px;min-width:48px;-webkit-flex:1;flex:1;margin-right:6px;background:#26262e;border:2px solid transparent;border-radius:8px;color:#f4f4f6;font-size:20px;font-weight:600;display:-webkit-flex;display:flex;-webkit-align-items:center;align-items:center;-webkit-justify-content:center;justify-content:center;box-sizing:border-box}',
    '.by-vot-key:last-child{margin-right:0}',
    '.by-vot-key--wide{-webkit-flex:2;flex:2;font-size:17px}',
    '.by-vot-key--primary{background:#fc3f1d;color:#fff}',
    '.bd-pointer .by-vot-key:hover{background:#3a3a46}',
    '.bd-pointer .by-vot-key--primary:hover{background:#ff5738}',
    '.by-vot-key--focused{background:#f1f1f1!important;color:#0f0f12!important;border-color:#fff}'
].join('');

interface ModalBtn {
    el: HTMLElement;
    val: string;
    row: number;
    col: number;
}

var backdrop: HTMLElement | null = null;
var card: HTMLElement | null = null;
var codeEl: HTMLElement | null = null;
var statusEl: HTMLElement | null = null;
var buttons: ModalBtn[] = [];
var btnGrid: ModalBtn[][] = [];
var curRow = 0;
var curCol = 0;
var codeText = '';
var submitting = false;
var authSession: AuthSession | null = null;
var onDoneCb: (() => void) | null = null;
var openGen = 0;

function ensureStyle(): void {
    if (document.getElementById('by-vot-style')) {
        return;
    }
    var st = document.createElement('style');
    st.id = 'by-vot-style';
    st.textContent = STYLE_TEXT;
    document.head.appendChild(st);
}

function keyCaption(val: string): string {
    if (val === 'BKSP') { return vt('modalSpace'); }
    if (val === 'CLR') { return vt('modalClear'); }
    if (val === 'SUBMIT') { return vt('modalSubmit'); }
    if (val === 'CANCEL') { return vt('modalCancel'); }
    return val;
}

function updateCodeView(): void {
    if (!codeEl) {
        return;
    }
    setText(codeEl, codeText || vt('modalPlaceholder'));
    codeEl.style.color = codeText ? '#fff' : '#71717a';
}

function setStatus(msg: string, isErr?: boolean): void {
    if (!statusEl) {
        return;
    }
    setText(statusEl, msg);
    toggleClass(statusEl, 'by-vot-status--err', !!isErr);
}

function setFocus(r: number, c: number): void {
    if (btnGrid[curRow] && btnGrid[curRow][curCol]) {
        toggleClass(btnGrid[curRow][curCol].el, 'by-vot-key--focused', false);
    }
    curRow = Math.max(0, Math.min(btnGrid.length - 1, r));
    var rowList = btnGrid[curRow] || [];
    curCol = Math.max(0, Math.min(rowList.length - 1, c));
    if (rowList[curCol]) {
        toggleClass(rowList[curCol].el, 'by-vot-key--focused', true);
    }
}

function submitCode(): void {
    if (submitting || !authSession) {
        return;
    }
    var trimmed = codeText.replace(/^\s+|\s+$/g, '');
    if (!trimmed) {
        setStatus(vt('modalNeedCode'), true);
        return;
    }
    submitting = true;
    var myOpenGen = openGen;
    setStatus(vt('modalChecking'), false);
    exchangeCodeOrToken(trimmed, authSession.codeVerifier).then(function (res) {
        submitting = false;
        if (!backdrop || myOpenGen !== openGen) {
            return;
        }
        var cb = onDoneCb;
        closeVotAuthModal();
        toast(vt('modalSuccess', res.user), 'check');
        if (cb) {
            cb();
        }
    }, function (err) {
        submitting = false;
        if (!backdrop || myOpenGen !== openGen) {
            return;
        }
        setStatus(err && err.message ? String(err.message) : 'Error', true);
    });
}

function pressButton(val: string): void {
    if (submitting && val !== 'CANCEL') {
        return;
    }
    if (val === 'CANCEL') {
        closeVotAuthModal();
    } else if (val === 'SUBMIT') {
        submitCode();
    } else if (val === 'BKSP') {
        if (codeText.length > 0) {
            codeText = codeText.slice(0, -1);
            updateCodeView();
        }
    } else if (val === 'CLR') {
        codeText = '';
        updateCodeView();
    } else if (codeText.length < 24) {
        codeText += val;
        updateCodeView();
    }
}

export function isVotAuthModalOpen(): boolean {
    return !!backdrop;
}

export function getVotAuthLayer(): HTMLElement | null {
    return card;
}

export function closeVotAuthModal(): void {
    openGen++;
    submitting = false;
    authSession = null;
    onDoneCb = null;
    buttons = [];
    btnGrid = [];
    card = null;
    codeEl = null;
    statusEl = null;
    if (backdrop && backdrop.parentNode) {
        backdrop.parentNode.removeChild(backdrop);
    }
    backdrop = null;
}

export function handleVotAuthKey(code: number): boolean {
    if (!backdrop) {
        return false;
    }
    var num = digit(code);
    if (num >= 0 && !submitting) {
        if (codeText.length < 24) {
            codeText += String(num);
            updateCodeView();
        }
        return true;
    }
    if (code >= 65 && code <= 90 && !submitting) {
        if (codeText.length < 24) {
            codeText += String.fromCharCode(code + 32);
            updateCodeView();
        }
        return true;
    }
    switch (code) {
        case KEY.BACK:
            closeVotAuthModal();
            return true;
        case KEY.LEFT:
            setFocus(curRow, curCol - 1);
            return true;
        case KEY.RIGHT:
            setFocus(curRow, curCol + 1);
            return true;
        case KEY.UP:
            setFocus(curRow - 1, curCol);
            return true;
        case KEY.DOWN:
            setFocus(curRow + 1, curCol);
            return true;
        case KEY.OK:
        case KEY.HOLD:
            if (btnGrid[curRow] && btnGrid[curRow][curCol]) {
                pressButton(btnGrid[curRow][curCol].val);
            }
            return true;
    }
    return true;
}

export function openVotAuthModal(onSuccess?: () => void): void {
    closeVotAuthModal();
    ensureStyle();
    var myOpenGen = ++openGen;
    onDoneCb = onSuccess || null;
    codeText = '';
    submitting = false;
    authSession = createAuthSession();

    backdrop = h('div', 'by-vot-backdrop') as HTMLElement;
    card = backdrop.appendChild(h('div', 'by-vot-card')) as HTMLElement;
    card.appendChild(h('div', 'by-vot-title', vt('modalTitle')));

    var body = card.appendChild(h('div', 'by-vot-body')) as HTMLElement;
    var left = body.appendChild(h('div', 'by-vot-left')) as HTMLElement;
    var qrBox = left.appendChild(h('div', 'by-vot-qrbox')) as HTMLElement;
    var canvas = qrBox.appendChild(document.createElement('canvas')) as HTMLCanvasElement;
    left.appendChild(h('div', 'by-vot-hint', vt('modalHint')));

    var right = body.appendChild(h('div', 'by-vot-right')) as HTMLElement;
    right.appendChild(h('div', 'by-vot-label', vt('modalCodeLabel')));
    codeEl = right.appendChild(h('div', 'by-vot-code')) as HTMLElement;
    statusEl = right.appendChild(h('div', 'by-vot-status')) as HTMLElement;
    updateCodeView();

    buttons = [];
    btnGrid = [];
    for (var r = 0; r < ROWS.length; r++) {
        var rowEl = right.appendChild(h('div', 'by-vot-row')) as HTMLElement;
        var rowList: ModalBtn[] = [];
        for (var c = 0; c < ROWS[r].length; c++) {
            var val = ROWS[r][c];
            var cls = 'by-vot-key';
            if (val === 'BKSP' || val === 'CLR' || val === 'SUBMIT' || val === 'CANCEL') {
                cls += ' by-vot-key--wide';
            }
            if (val === 'SUBMIT') {
                cls += ' by-vot-key--primary';
            }
            var el = rowEl.appendChild(h('div', cls, keyCaption(val))) as HTMLElement;
            var btn: ModalBtn = { el: el, val: val, row: r, col: c };
            buttons.push(btn);
            rowList.push(btn);
        }
        btnGrid.push(rowList);
    }

    takesPointer(card, function (target) {
        for (var i = 0; i < buttons.length; i++) {
            if (buttons[i].el.contains(target)) {
                setFocus(buttons[i].row, buttons[i].col);
                return {};
            }
        }
        return null;
    });

    setFocus(0, 0);
    document.body.appendChild(backdrop);

    drawQr(canvas, authSession.authUrl, 230).catch(function () {
        if (myOpenGen === openGen) {
            setStatus('QR error', true);
        }
    });
}
