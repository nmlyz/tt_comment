let backendUrl = "https://sacrifice-nico.com";

let connection = new TikTokIOConnection(backendUrl);

/*
 * 受信は LiveReceiver に寄せる。
 * 表示側は receiver のイベント購読だけを行う。
 */
let receiver = new LiveReceiver(connection);

/* 復元表示したコメントの重複判定用キー */
const restoredCommentKeys =
    new Set();

/* 裏にいる間に来たコメント（通知・戻った時のまとめ用） */
let hiddenComments = [];
let hiddenNotifyTimer = null;
let swRegistration = null;

function notifyEnabled() {
    try {
        return window.localStorage.getItem('ttc_notify') === '1';
    } catch (e) {
        return false;
    }
}

function updateNotifyButton() {
    const btn = $('#notifyButton');
    if (!btn.length) return;
    if (!('Notification' in window)) {
        btn.text('状態：通知OFF（要ホーム画面追加）');
    } else if (Notification.permission === 'granted' && notifyEnabled()) {
        btn.text('状態：通知ON');
    } else if (Notification.permission === 'denied') {
        btn.text('状態：通知OFF（許可されてません）');
    } else {
        btn.text('状態：通知OFF');
    }
}


/* サーバー側見張り役へのプッシュ登録。
   開いているIDをそのまま見張り対象にする（固定しない）。
   人に渡しても、その人の端末・その人のIDで登録される。 */
const PUSH_WORKER_URL = 'https://tt-comment-watch.nmlyz.workers.dev';
const VAPID_PUBLIC = 'BEmYUk-aILUwP2Nu7tKlyjFPsTmJFjyPRgoo-IhQxwgntZb7EbLc_h6cZhMveL0zs2tvTxLL5JjkevBzT806vEA';

function urlB64ToUint8(base64) {
    const padding = '='.repeat((4 - base64.length % 4) % 4);
    const b64 = (base64 + padding).replace(/-/g, '+').replace(/_/g, '/');
    const raw = atob(b64);
    const out = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
}

async function registerPush() {
    if (!swRegistration || !('PushManager' in window)) return;
    if (!notifyEnabled()) return;
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    try {
        let sub = await swRegistration.pushManager.getSubscription();
        if (!sub) {
            sub = await swRegistration.pushManager.subscribe({
                userVisibleOnly: true,
                applicationServerKey: urlB64ToUint8(VAPID_PUBLIC)
            });
        }
        const target = normalizeUniqueId(
            window.settings.username || $('#uniqueIdInput').val() || '');
        let deviceId = null;
        try {
            deviceId = window.localStorage.getItem('ttc_device_id');
            if (!deviceId) {
                deviceId = 'd' + Date.now().toString(36) +
                    Math.random().toString(36).slice(2, 10);
                window.localStorage.setItem('ttc_device_id', deviceId);
            }
        } catch (e) {}
        await fetch(PUSH_WORKER_URL + '/subscribe', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                sub: sub.toJSON(), target: target || null, deviceId
            })
        });
    } catch (e) {}
}

async function unregisterPush() {
    if (!swRegistration || !('PushManager' in window)) return;
    try {
        const sub = await swRegistration.pushManager.getSubscription();
        if (!sub) return;
        await fetch(PUSH_WORKER_URL + '/subscribe', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ sub: sub.toJSON(), target: null })
        });
    } catch (e) {}
}


async function refreshUsage() {
    const el = document.getElementById('usageText');
    if (!el) return;
    let local = 0;
    try {
        const day = new Date().toISOString().slice(0, 10);
        local = Number(window.localStorage.getItem(
            'ttc_local_connects_' + day) || 0);
    } catch (e) {}
    try {
        const resp = await fetch(PUSH_WORKER_URL + '/usage');
        const u = await resp.json();
        const bar = (n, max) =>
            '<div class="usageBar"><div style="width:' +
            Math.min(100, (n / max) * 100) + '%"></div></div>';
        el.innerHTML =
            '接続 <b>' + ((u.connects || 0) + local) + ' / 1500回・1日</b>' +
            bar((u.connects || 0) + local, 1500) +
            '<span class="usageSub">見張り ' + (u.connects || 0) +
            '回 ＋ この端末 ' + local + '回</span><br>' +
            '通知 <b>' + (u.pushes || 0) + ' / 100000回・1日</b>' +
            bar(u.pushes || 0, 100000);
    } catch (e) {
        el.textContent = '取得できませんでした';
    }
}


let ttsEnabled = false;
let ttsQueue = 0;
function speakComment(msg, comment) {
    if (!ttsEnabled || !comment || document.hidden) return;
    if (!('speechSynthesis' in window)) return;
    const ct = msg.common && msg.common.createTime
        ? Number(msg.common.createTime) : 0;
    if (ct && Date.now() - ct > 30000) return;
    if (ttsQueue >= 3) return;
    const text = String(comment).slice(0, 80);
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'ja-JP';
    u.rate = 1.15;
    ttsQueue++;
    u.onend = u.onerror = () => { ttsQueue = Math.max(0, ttsQueue - 1); };
    window.speechSynthesis.speak(u);
}
function setupTtsButton() {
    const btn = document.getElementById('ttsButton');
    if (!btn) return;
    btn.addEventListener('click', () => {
        ttsEnabled = !ttsEnabled;
        btn.textContent = ttsEnabled ? '🔊' : '🔇';
        btn.classList.toggle('audioOff', !ttsEnabled);
        btn.title = ttsEnabled ? '読み上げON' : '読み上げOFF';
        if (!ttsEnabled && 'speechSynthesis' in window) {
            window.speechSynthesis.cancel();
            ttsQueue = 0;
        }
        if (ttsEnabled && 'speechSynthesis' in window) {
            const u = new SpeechSynthesisUtterance('読み上げオン');
            u.lang = 'ja-JP';
            window.speechSynthesis.speak(u);
        }
    });
}


let sampleAudio = null;
function playSample(url, volume, seconds) {
    try {
        if (sampleAudio) { sampleAudio.pause(); sampleAudio = null; }
        sampleAudio = new Audio(url);
        sampleAudio.volume = Math.min(1, volume);
        sampleAudio.play();
        setTimeout(() => {
            if (sampleAudio) { sampleAudio.pause(); sampleAudio = null; }
        }, (seconds || 3) * 1000);
    } catch (e) {}
}
function setupVolumeSettings() {
    const bgm = document.getElementById('bgmVolume');
    const se = document.getElementById('seVolume');
    if (!bgm || !se) return;
    bgm.value = bgmVolumePct;
    se.value = seVolumePct;
    document.getElementById('bgmVolumeVal').textContent = bgmVolumePct + '%';
    document.getElementById('seVolumeVal').textContent = seVolumePct + '%';
    bgm.addEventListener('input', () => {
        bgmVolumePct = Number(bgm.value);
        document.getElementById('bgmVolumeVal').textContent = bgmVolumePct + '%';
        try { window.localStorage.setItem('ttc_bgm_volume', String(bgmVolumePct)); } catch (e) {}
        if (bgmAudio) bgmAudio.volume = getBgmVolume();
    });
    bgm.addEventListener('change', () => playSample(BGM_AUDIO_URL, getBgmVolume(), 3));
    se.addEventListener('input', () => {
        seVolumePct = Number(se.value);
        document.getElementById('seVolumeVal').textContent = seVolumePct + '%';
        try { window.localStorage.setItem('ttc_se_volume', String(seVolumePct)); } catch (e) {}
        if (giftMasterGain) giftMasterGain.gain.value = getSeVolume();
    });
    se.addEventListener('change', () => playSample(NORMAL_GIFT_AUDIO_URL, getSeVolume(), 3));
    document.getElementById('bgmSample').addEventListener('click',
        () => playSample(BGM_AUDIO_URL, getBgmVolume(), 3));
    document.getElementById('seSample').addEventListener('click',
        () => playSample(NORMAL_GIFT_AUDIO_URL, getSeVolume(), 3));
}


function exportSettingsText() {
    const idInput = document.getElementById('uniqueIdInput');
    const obj = {
        b: bgmVolumePct,
        s: seVolumePct,
        i: idInput ? idInput.value.trim() : ''
    };
    ['showChats', 'showJoins', 'showGifts', 'showLikes'].forEach((k) => {
        if (window.settings && window.settings[k] !== undefined) {
            obj[k] = window.settings[k];
        }
    });
    const bytes = new TextEncoder().encode(JSON.stringify(obj));
    let bin = '';
    bytes.forEach((c) => { bin += String.fromCharCode(c); });
    return 'TTC1.' + btoa(bin)
        .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function importSettingsText(text) {
    let applied = 0;
    const t = String(text).trim();
    if (t.startsWith('TTC1.')) {
        try {
            const b64 = t.slice(5).replace(/-/g, '+').replace(/_/g, '/');
            const bin = atob(b64);
            const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
            const obj = JSON.parse(new TextDecoder().decode(bytes));
            const lines = [];
            if (obj.b !== undefined) lines.push('BGM=' + obj.b);
            if (obj.s !== undefined) lines.push('SE=' + obj.s);
            if (obj.i) lines.push('ID=' + obj.i);
            ['showChats','showJoins','showGifts','showLikes'].forEach((k) => {
                if (obj[k] !== undefined) lines.push(k + '=' + obj[k]);
            });
            return importSettingsText(lines.join('\n'));
        } catch (e) { return 0; }
    }
    t.split(/\r?\n/).forEach((line) => {
        const m = line.match(/^\s*([^=]+)\s*=\s*(.*)\s*$/);
        if (!m) return;
        const key = m[1].trim();
        const val = m[2].trim();
        if ((key === 'BGM' || key === 'BGM音量') && !isNaN(Number(val))) {
            bgmVolumePct = Math.max(0, Math.min(100, Number(val)));
            try { window.localStorage.setItem('ttc_bgm_volume', String(bgmVolumePct)); } catch (e) {}
            if (bgmAudio) bgmAudio.volume = getBgmVolume();
            applied++;
        } else if ((key === 'SE' || key === 'SE音量') && !isNaN(Number(val))) {
            seVolumePct = Math.max(0, Math.min(100, Number(val)));
            try { window.localStorage.setItem('ttc_se_volume', String(seVolumePct)); } catch (e) {}
            if (giftMasterGain) giftMasterGain.gain.value = getSeVolume();
            applied++;
        } else if (key === 'ID' && val) {
            const idInput = document.getElementById('uniqueIdInput');
            if (idInput) idInput.value = val.replace(/^@/, '');
            applied++;
        } else if (['showChats','showJoins','showGifts','showLikes'].includes(key)) {
            window.settings[key] = val;
            applied++;
        }
    });
    setupVolumeSettings();
    return applied;
}
function setupSettingsFile() {
    const msg = document.getElementById('settingsMsg');
    document.getElementById('settingsExport').addEventListener('click', async () => {
        try {
            await navigator.clipboard.writeText(exportSettingsText());
            msg.textContent = 'コピーしました';
        } catch (e) {
            msg.textContent = 'コピーできませんでした';
        }
    });
    document.getElementById('settingsImport').addEventListener('click', async () => {
        try {
            const text = await navigator.clipboard.readText();
            const n = importSettingsText(text);
            msg.textContent = n
                ? n + '件の設定を復元しました'
                : 'クリップボードに設定がありませんでした';
        } catch (e) {
            msg.textContent = 'クリップボードを読めませんでした';
        }
    });
}

let notifyFrameTs = 0;
function applyNotifyFrame(ts) {
    if (!ts) return;
    notifyFrameTs = Number(ts);
    document.querySelectorAll('.chatcontainer > div[data-ts]').forEach((el) => {
        if (Number(el.dataset.ts) >= notifyFrameTs) {
            el.classList.add('bgComment');
        }
    });
    setTimeout(() => {
        document.querySelectorAll('.bgComment').forEach((el) =>
            el.classList.remove('bgComment'));
        notifyFrameTs = 0;
    }, 10000);
}
if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', (e) => {
        if (e.data && e.data.type === 'notifyTap') {
            applyNotifyFrame(e.data.ts);
        }
    });
}


function updateLinkStatus() {
    const el = document.getElementById('linkStatus');
    if (!el) return;
    let linked = false;
    try {
        linked = !!window.localStorage.getItem('ttc_session_id');
    } catch (e) {}
    el.textContent = linked ? '状態：連携済み' : '状態：未連携';
}
function setupLinkPage() {
    const save = document.getElementById('linkSave');
    if (!save) return;
    updateLinkStatus();
    save.addEventListener('click', () => {
        const sid = document.getElementById('linkSessionId').value.trim();
        const idc = document.getElementById('linkTargetIdc').value.trim();
        const msg = document.getElementById('linkMsg');
        if (!sid) {
            msg.textContent = 'sessionidを貼ってください';
            return;
        }
        try {
            window.localStorage.setItem('ttc_session_id', sid);
            if (idc) window.localStorage.setItem('ttc_tt_target_idc', idc);
        } catch (e) {}
        document.getElementById('linkSessionId').value = '';
        updateLinkStatus();
        msg.textContent = '連携しました。再接続します';
        connect();
    });
    const bm = document.getElementById('linkBookmarklet');
    if (bm) bm.addEventListener('click', async () => {
        const code = "javascript:(function(){var c=document.cookie;var s=(c.match(/sessionid=([^;]+)/)||[])[1];var t=(c.match(/tt-target-idc=([^;]+)/)||[])[1];if(!s){alert('見つかりません。tiktok.comでログインしてから開いてください');return;}location.href='https://nmlyz.github.io/tt_comment/?sessionId='+encodeURIComponent(s)+(t?'&ttTargetIdc='+encodeURIComponent(t):'');})()";
        const msg = document.getElementById('linkMsg');
        try {
            await navigator.clipboard.writeText(code);
            msg.textContent = 'コピーしました。ブックマークのアドレス欄に貼り替えてください';
        } catch (e) {
            msg.textContent = code;
        }
    });
    document.getElementById('linkClear').addEventListener('click', () => {
        try {
            window.localStorage.removeItem('ttc_session_id');
            window.localStorage.removeItem('ttc_tt_target_idc');
        } catch (e) {}
        updateLinkStatus();
        document.getElementById('linkMsg').textContent = '連携を解除しました';
    });
}


function setupSettingsToggle() {
    const btn = document.getElementById('settingsToggle');
    const sec = document.getElementById('settingsSection');
    const arrow = document.getElementById('settingsArrow');
    if (!btn || !sec || btn.dataset.bound) return;
    btn.dataset.bound = '1';
    btn.addEventListener('click', () => {
        const open = sec.style.display !== 'none';
        sec.style.display = open ? 'none' : 'block';
        const below = document.getElementById('menuBelow');
        if (below) below.style.display = open ? 'block' : 'none';
        if (arrow) arrow.textContent = open ? '›' : '⌄';
        if (!open) refreshUsage();
    });
}

async function setupNotifyButton() {
    if ('serviceWorker' in navigator) {
        try {
            swRegistration = await navigator.serviceWorker.register('./sw.js');
            if (swRegistration.update) swRegistration.update();
        } catch (e) {}
    }
    // 最初は必ず通知OFF（開き直し・再接続でも）
    try { window.localStorage.setItem('ttc_notify', '0'); } catch (e) {}
    updateNotifyButton();
    unregisterPush();
    $('#notifyButton').click(async function () {
        if (!('Notification' in window)) {
            alert('iPhoneでは、Safariの共有ボタンから「ホーム画面に追加」して、そのアイコンから開くと通知が使えます。');
            return;
        }
        if (notifyEnabled() && Notification.permission === 'granted') {
            try { window.localStorage.setItem('ttc_notify', '0'); } catch (e) {}
            updateNotifyButton();
            unregisterPush();
            return;
        }
        const perm = await Notification.requestPermission();
        try {
            window.localStorage.setItem('ttc_notify', perm === 'granted' ? '1' : '0');
        } catch (e) {}
        updateNotifyButton();
        if (perm === 'granted') {
            registerPush();
            // 届くかその場で分かるようテスト通知を出す
            try {
                if (swRegistration && swRegistration.showNotification) {
                    await swRegistration.showNotification('通知ON', {
                        body: '裏にいる間に来たコメントを通知します',
                        tag: 'tt_comment'
                    });
                } else {
                    new Notification('通知ON', {
                        body: '裏にいる間に来たコメントを通知します'
                    });
                }
            } catch (e) {
                alert('通知の送信に失敗しました: ' + e.message);
            }
        }
    });
}

let lastHiddenNotifyAt = 0;

function queueHiddenComment(msg, comment) {
    hiddenComments.push({
        name: (msg && (msg.nickname || msg.uniqueId)) || '',
        comment: comment || ''
    });
    // 裏ではすぐ止められるので、待たずに即通知する。
    // 連投時は15秒に1回まで
    // 通知はサーバー側プッシュに任せる（二重防止）。
    // ここでは戻った時のまとめ表示用に数えるだけ
}

async function flushHiddenNotification() {
    hiddenNotifyTimer = null;
    if (!hiddenComments.length || !document.hidden) return;
    if (!notifyEnabled()) return;
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    lastHiddenNotifyAt = Date.now();
    const n = hiddenComments.length;
    const last = hiddenComments[n - 1];
    const title = n > 1 ? ('コメント ' + n + '件') : '新しいコメント';
    const body = (last.name ? last.name + ': ' : '') + last.comment;
    try {
        if (swRegistration && swRegistration.showNotification) {
            await swRegistration.showNotification(title, {
                body: body, tag: 'tt_comment', renotify: true
            });
        } else {
            new Notification(title, { body: body, tag: 'tt_comment' });
        }
    } catch (e) {}
}

function flushHiddenSummary() {
    if (hiddenNotifyTimer) {
        clearTimeout(hiddenNotifyTimer);
        hiddenNotifyTimer = null;
    }
    if (!hiddenComments.length) return;
    const n = hiddenComments.length;
    hiddenComments = [];
    addChatItem(
        '#ff9800',
        {},
        '離れてる間にコメントが' + n + '件来ました（上の分）'
    );
}

/* 映像プレイヤーの後片付け */
let liveVideoCleanup =
    null;

let viewerCount = 0;
let likeCount = 0;
let diamondsCount = 0;

let viewerMap = new Map();

let recentComments = new Map();

const COMMENT_DUPLICATE_WINDOW = 3000;

let likeMessageDisplayed = false;


/* =========================================================
   GIFT AUDIO
========================================================= */

const TEGAMI_AUDIO_URL =
    './tegami.mp3';

const TEGAMI_CHANCE_DENOMINATOR =
    30;

const DURANDAL_AUDIO_URL =
    './durandal.mp3';

const DURANDAL_CHANCE_DENOMINATOR =
    50;

const DAINSLEIF_AUDIO_URL =
    './dainsleif.mp3';

const DAINSLEIF_CHANCE_DENOMINATOR =
    100;

const NORMAL_GIFT_AUDIO_URL =
    './normal.mp3';

let giftAudioUrl =
    NORMAL_GIFT_AUDIO_URL;

let giftAudioEnabled =
    false;

let giftAudioUnlocked =
    false;

let audioInteractionListenerInstalled =
    false;

let audioInteractionUnlocked =
    false;


/*
 * 現在再生中のギフト音声。
 *
 * 以前の「最大3個」という制限は撤廃。
 * 何個でも同時に再生可能。
 * (AudioBufferSourceNode / HTMLAudioElement 両方入る)
 */
const activeGiftAudios =
    new Set();


/*
 * ギフト音声増幅。
 *
 * 以前は3.0。
 * Web Audio側で増幅し、
 * 後段のリミッターで音割れを抑える。
 *
 * もっと大きくしたい場合はこの値を上げる。
 */
const GIFT_AUDIO_GAIN =
    10.0;


let giftAudioContext =
    null;

/* マスターGain → リミッター → destination */
let giftMasterGain =
    null;

let giftLimiter =
    null;

/* 無音keepalive（AudioContextのsuspend防止） */
let giftKeepAliveStarted =
    false;

/*
 * ギフト音のデコード済みバッファ。
 *
 * new Audio().play() はiOS WebView等で
 * 「ユーザー操作の数秒後」にブロックされる。
 * AudioContextさえrunningなら
 * BufferSourceは操作なしで鳴らせるので、
 * こちらをメインの再生経路にする。
 */
const giftBuffers =
    new Map();

const giftBufferPromises =
    new Map();

const giftBufferFailed =
    new Set();

let giftWatchdogInstalled =
    false;

let persistentResumeInstalled =
    false;


/* =========================================================
   BGM
========================================================= */

const BGM_AUDIO_URL =
    './bgm.mp3';

let bgmVolumePct = 17;
let seVolumePct = 100;
try {
    const savedBgm = window.localStorage.getItem('ttc_bgm_volume');
    if (savedBgm !== null) bgmVolumePct = Number(savedBgm);
    const savedSe = window.localStorage.getItem('ttc_se_volume');
    if (savedSe !== null) seVolumePct = Number(savedSe);
} catch (e) {}
function getBgmVolume() { return (bgmVolumePct / 100) * 0.3; }
function getSeVolume() { return seVolumePct / 100; }

let bgmEnabled =
    false;

let bgmAudio =
    null;

const BGM_PLAYBACK_RATE =
    1.0;

let bgmEventsInstalled =
    false;


/* =========================================================
   GIFT DUPLICATE
========================================================= */

const displayedGiftKeys =
    new Set();


/* =========================================================
   CHAT AUTO SCROLL
========================================================= */

let chatAutoScrollEnabled =
    true;

let giftAutoScrollEnabled =
    true;

/* 裏にいた時間帯（その間のコメントに枠を付ける） */
let bgHiddenFrom = 0;
let bgHiddenTo = 0;


/* =========================================================
   GIFT EXPAND
========================================================= */

let giftExpanded =
    false;


/* =========================================================
   SETTINGS
========================================================= */

if (!window.settings) {
    window.settings = {};
}


/* =========================================================
   USER ID
========================================================= */

function normalizeUniqueId(value) {

    if (!value) {
        return '';
    }

    value =
        String(value).trim();

    if (!value) {
        return '';
    }

    try {

        if (
            value.startsWith('http://') ||
            value.startsWith('https://')
        ) {

            const url =
                new URL(value);

            const match =
                url.pathname.match(
                    /@([^/]+)/
                );

            if (
                match &&
                match[1]
            ) {

                return match[1];
            }
        }

    } catch (e) {

        console.warn(
            'URL parse error:',
            e
        );
    }

    if (
        value.startsWith('@')
    ) {

        value =
            value.substring(1);
    }

    return value.trim();
}


/* =========================================================
   URL SETTINGS
========================================================= */

function loadUrlSettings() {

    const params =
        new URLSearchParams(
            window.location.search
        );

    // ID指定はどれでも可:
    // ?username=r2csq / ?id=r2csq / ?r2csq / /tt_comment/r2csq / /tt_comment/@r2csq
    let username =
        params.get('username') ||
        params.get('id');

    if (!username) {
        for (const [key, value] of params.entries()) {
            if (!value && /^[A-Za-z0-9_.]+$/.test(key)) {
                username = key;
                break;
            }
        }
    }

    if (!username) {
        const seg = window.location.pathname
            .split('/')
            .filter(Boolean)
            .pop() || '';
        if (seg && seg !== 'tt_comment' && seg !== 'index.html') {
            username = decodeURIComponent(seg);
        }
    }

    if (username) {

        window.settings.username =
            normalizeUniqueId(
                username
            );
    }

    params.forEach(
        (value, key) => {

            if (
                key !== 'username' &&
                key !== 'id' &&
                value !== ''
            ) {

                window.settings[key] =
                    value;
            }
        }
    );


    if (
        window.settings.sessionId
    ) {

        try {

            window.localStorage.setItem(
                'ttc_session_id',
                String(
                    window.settings.sessionId
                ).trim()
            );

            if (
                window.settings.ttTargetIdc
            ) {

                window.localStorage.setItem(
                    'ttc_tt_target_idc',
                    String(
                        window.settings.ttTargetIdc
                    ).trim()
                );
            }

        } catch (e) {}

        delete window.settings.sessionId;
        delete window.settings.ttTargetIdc;

        params.delete('sessionId');
        params.delete('ttTargetIdc');

        const query = params.toString();

        window.history.replaceState(
            null,
            '',
            window.location.pathname +
            (query ? '?' + query : '')
        );
    }


    if (
        window.settings.giftSound
    ) {

        giftAudioUrl =
            String(
                window.settings.giftSound
            ).trim();

        if (!giftAudioUrl) {

            giftAudioUrl =
                NORMAL_GIFT_AUDIO_URL;
        }
    }


    /*
     * giftMute=0 → ON
     * giftMute=1 → OFF
     *
     * 指定なし → OFF
     */
    if (
        window.settings.giftMute === '1'
    ) {

        giftAudioEnabled =
            false;

    } else if (
        window.settings.giftMute === '0'
    ) {

        giftAudioEnabled =
            true;

    } else {

        giftAudioEnabled =
            false;
    }
}


/* =========================================================
   GIFT AUDIO CONTEXT
========================================================= */

function createGiftAudioContext() {

    if (
        giftAudioContext
    ) {

        return giftAudioContext;
    }

    const AudioContextClass =
        window.AudioContext ||
        window.webkitAudioContext;

    if (
        !AudioContextClass
    ) {

        console.warn(
            '[DEBUG] Web Audio API is unavailable'
        );

        return null;
    }

    try {

        giftAudioContext =
            new AudioContextClass();


        /*
         * マスター: Gain → Limiter → destination
         *
         * 増幅しても音割れしにくくする。
         */
        giftMasterGain =
            giftAudioContext.createGain();

        giftMasterGain.gain.value =
            getSeVolume();

        try {

            giftLimiter =
                giftAudioContext.createDynamicsCompressor();

            giftLimiter.threshold.value =
                -3;

            giftLimiter.knee.value =
                0;

            giftLimiter.ratio.value =
                20;

            giftLimiter.attack.value =
                0.003;

            giftLimiter.release.value =
                0.1;

            giftMasterGain.connect(
                giftLimiter
            );

            giftLimiter.connect(
                giftAudioContext.destination
            );

        } catch (e) {

            console.warn(
                '[DEBUG] Limiter create error:',
                e
            );

            giftLimiter =
                null;

            try {

                giftMasterGain.disconnect();

            } catch (e2) {
            }

            giftMasterGain.connect(
                giftAudioContext.destination
            );
        }


        /*
         * suspend / interrupted になったら
         * 自動で復帰を試みる。
         */
        giftAudioContext.onstatechange =
            function () {

                console.log(
                    '[DEBUG] AudioContext state:',
                    giftAudioContext.state
                );

                if (
                    giftAudioEnabled &&
                    giftAudioContext.state !== 'running'
                ) {

                    try {

                        const p =
                            giftAudioContext.resume();

                        if (
                            p &&
                            p.catch
                        ) {

                            p.catch(
                                function () {
                                }
                            );
                        }

                    } catch (e) {
                    }
                }
            };


        return giftAudioContext;

    } catch (e) {

        console.warn(
            '[DEBUG] AudioContext create error:',
            e
        );

        giftAudioContext =
            null;

        giftMasterGain =
            null;

        giftLimiter =
            null;

        return null;
    }
}


/* =========================================================
   GIFT AUDIO CONTEXT RESUME
========================================================= */

async function resumeGiftAudioContext() {

    const context =
        createGiftAudioContext();

    if (!context) {
        return false;
    }

    try {

        if (
            context.state !== 'running'
        ) {

            /*
             * 操作なしのresume()は
             * 返ってこないことがあるので
             * タイムアウト付き。
             */
            await Promise.race([
                context.resume(),
                new Promise(
                    function (resolve) {

                        setTimeout(
                            resolve,
                            400
                        );
                    }
                )
            ]);
        }

        return (
            context.state === 'running'
        );

    } catch (e) {

        console.warn(
            '[DEBUG] AudioContext resume error:',
            e
        );

        return false;
    }
}


/* =========================================================
   GIFT AUDIO KEEPALIVE
========================================================= */

function startGiftKeepAlive() {

    if (
        giftKeepAliveStarted
    ) {

        return;
    }


    const context =
        giftAudioContext;


    if (
        !context ||
        context.state !== 'running'
    ) {

        return;
    }


    try {

        const oscillator =
            context.createOscillator();

        const gain =
            context.createGain();

        gain.gain.value =
            0.00001;

        oscillator.frequency.value =
            20;

        oscillator.connect(
            gain
        );

        gain.connect(
            context.destination
        );

        oscillator.start();

        giftKeepAliveStarted =
            true;

    } catch (e) {

        console.warn(
            '[DEBUG] Gift keepalive error:',
            e
        );
    }
}


/* =========================================================
   GIFT AUDIO BUFFER
========================================================= */

function loadGiftBuffer(url) {

    if (
        giftBuffers.has(url)
    ) {

        return Promise.resolve(
            giftBuffers.get(url)
        );
    }


    if (
        giftBufferFailed.has(url)
    ) {

        return Promise.resolve(
            null
        );
    }


    if (
        giftBufferPromises.has(url)
    ) {

        return giftBufferPromises.get(
            url
        );
    }


    const context =
        createGiftAudioContext();


    if (!context) {

        return Promise.resolve(
            null
        );
    }


    const promise =
        fetch(url)
            .then(
                function (response) {

                    if (
                        !response.ok
                    ) {

                        throw new Error(
                            'HTTP ' +
                            response.status
                        );
                    }

                    return response.arrayBuffer();
                }
            )
            .then(
                function (arrayBuffer) {

                    return new Promise(
                        function (
                            resolve,
                            reject
                        ) {

                            context.decodeAudioData(
                                arrayBuffer,
                                resolve,
                                reject
                            );
                        }
                    );
                }
            )
            .then(
                function (buffer) {

                    giftBuffers.set(
                        url,
                        buffer
                    );

                    giftBufferPromises.delete(
                        url
                    );

                    console.log(
                        '[DEBUG] Gift buffer loaded:',
                        url
                    );

                    return buffer;
                }
            )
            .catch(
                function (error) {

                    console.warn(
                        '[DEBUG] Gift buffer load failed (HTMLAudio fallback):',
                        url,
                        error
                    );

                    giftBufferPromises.delete(
                        url
                    );

                    giftBufferFailed.add(
                        url
                    );

                    return null;
                }
            );


    giftBufferPromises.set(
        url,
        promise
    );


    return promise;
}


function preloadGiftBuffers() {

    const urls =
        Array.from(
            new Set([
                NORMAL_GIFT_AUDIO_URL,
                TEGAMI_AUDIO_URL,
                DURANDAL_AUDIO_URL,
                DAINSLEIF_AUDIO_URL,
                giftAudioUrl
            ])
        );


    urls.forEach(
        function (url) {

            loadGiftBuffer(
                url
            );
        }
    );
}


/* =========================================================
   GIFT AUDIO UNLOCK
========================================================= */

async function unlockGiftAudio() {

    if (
        giftAudioUnlocked
    ) {

        await resumeGiftAudioContext();

        startGiftKeepAlive();

        preloadGiftBuffers();

        return true;
    }


    const context =
        createGiftAudioContext();


    if (context) {

        try {

            if (
                context.state === 'suspended'
            ) {

                await context.resume();
            }


            const oscillator =
                context.createOscillator();


            const gain =
                context.createGain();


            gain.gain.value =
                0;


            oscillator.connect(
                gain
            );


            gain.connect(
                context.destination
            );


            oscillator.start();


            oscillator.stop(
                context.currentTime +
                0.01
            );

        } catch (e) {

            console.warn(
                '[DEBUG] Silent AudioContext unlock error:',
                e
            );
        }


        startGiftKeepAlive();

        preloadGiftBuffers();
    }


    const urls = [
        NORMAL_GIFT_AUDIO_URL,
        TEGAMI_AUDIO_URL,
        DURANDAL_AUDIO_URL,
        DAINSLEIF_AUDIO_URL
    ];


    const uniqueUrls =
        Array.from(
            new Set(urls)
        );


    let successCount =
        0;


    for (
        const url of uniqueUrls
    ) {

        let audio =
            null;

        try {

            audio =
                new Audio(
                    url
                );

            audio.preload =
                'auto';

            audio.muted =
                true;

            audio.volume =
                0;


            const promise =
                audio.play();


            if (promise) {

                await promise;
            }


            audio.pause();


            try {

                audio.currentTime =
                    0;

            } catch (e) {
            }


            audio.muted =
                true;

            audio.volume =
                0;


            successCount++;

        } catch (e) {

            console.warn(
                '[DEBUG] Gift audio unlock failed:',
                url,
                e
            );

        } finally {

            if (audio) {

                try {

                    audio.pause();

                } catch (e) {
                }

                audio.muted =
                    true;

                audio.volume =
                    0;

                audio.onended =
                    null;

                audio.onerror =
                    null;

                audio.onabort =
                    null;

                try {

                    audio.removeAttribute(
                        'src'
                    );

                    audio.load();

                } catch (e) {
                }

                audio =
                    null;
            }
        }
    }


    if (
        context &&
        context.state === 'running'
    ) {

        giftAudioUnlocked =
            true;

    } else if (
        successCount > 0
    ) {

        giftAudioUnlocked =
            true;

    } else {

        giftAudioUnlocked =
            false;
    }


    console.log(
        '[DEBUG] Gift audio unlocked:',
        giftAudioUnlocked
    );


    return giftAudioUnlocked;
}


/* =========================================================
   FIRST INTERACTION
========================================================= */

function setupFirstInteractionAudioUnlock() {

    if (
        audioInteractionListenerInstalled
    ) {

        return;
    }


    audioInteractionListenerInstalled =
        true;


    const handleFirstInteraction =
        function (event) {

            if (
                event &&
                event.target &&
                (
                    $(event.target).closest(
                        '#bgmButton'
                    ).length ||
                    $(event.target).closest(
                        '#giftAudioButton'
                    ).length
                )
            ) {

                return;
            }


            if (
                audioInteractionUnlocked
            ) {

                return;
            }


            if (
                !giftAudioEnabled
            ) {

                return;
            }


            audioInteractionUnlocked =
                true;


            unlockGiftAudio();
        };


    document.addEventListener(
        'touchend',
        handleFirstInteraction,
        {
            passive: true
        }
    );


    document.addEventListener(
        'click',
        handleFirstInteraction,
        {
            passive: true
        }
    );


    document.addEventListener(
        'keydown',
        handleFirstInteraction,
        {
            passive: true
        }
    );
}


/* =========================================================
   PERSISTENT AUDIO RESUME
========================================================= */

function setupPersistentAudioResume() {

    if (
        persistentResumeInstalled
    ) {

        return;
    }


    persistentResumeInstalled =
        true;


    const handler =
        function () {

            if (
                !giftAudioEnabled
            ) {

                return;
            }


            if (
                !giftAudioContext
            ) {

                return;
            }


            if (
                giftAudioContext.state ===
                'running'
            ) {

                return;
            }


            resumeGiftAudioContext().then(
                function (running) {

                    if (running) {

                        startGiftKeepAlive();

                        preloadGiftBuffers();
                    }
                }
            );
        };


    [
        'touchstart',
        'touchend',
        'pointerdown',
        'click',
        'keydown'
    ].forEach(
        function (name) {

            document.addEventListener(
                name,
                handler,
                {
                    passive: true,
                    capture: true
                }
            );
        }
    );
}


/* =========================================================
   GIFT AUDIO WATCHDOG
========================================================= */

function setupGiftAudioWatchdog() {

    if (
        giftWatchdogInstalled
    ) {

        return;
    }


    giftWatchdogInstalled =
        true;


    setInterval(
        function () {

            if (
                !giftAudioEnabled ||
                !giftAudioContext
            ) {

                return;
            }


            if (
                giftAudioContext.state !==
                'running'
            ) {

                resumeGiftAudioContext().then(
                    function (running) {

                        if (running) {

                            startGiftKeepAlive();
                        }
                    }
                );
            }
        },
        2000
    );
}


/* =========================================================
   GIFT AUDIO BUTTON
========================================================= */

function setupGiftAudioButton() {

    const button =
        $('#giftAudioButton');


    if (
        !button.length
    ) {

        return;
    }


    button.off(
        'click'
    );


    button.on(
        'click',
        async function (event) {

            event.preventDefault();

            event.stopPropagation();


            if (
                giftAudioEnabled
            ) {

                giftAudioEnabled =
                    false;

            } else {

                giftAudioEnabled =
                    true;

                audioInteractionUnlocked =
                    true;

                await unlockGiftAudio();
            }


            updateGiftAudioButton();
        }
    );


    updateGiftAudioButton();
}


function updateGiftAudioButton() {

    const button =
        $('#giftAudioButton');


    if (
        !button.length
    ) {

        return;
    }


    if (
        giftAudioEnabled
    ) {

        button.text(
            '🔊'
        );

        button.attr(
            'title',
            'ギフト音をオフ'
        );

        button.removeClass(
            'audioOff'
        );

    } else {

        button.text(
            '🔇'
        );

        button.attr(
            'title',
            'ギフト音をオン'
        );

        button.addClass(
            'audioOff'
        );
    }
}


/* =========================================================
   BGM BUTTON
========================================================= */

function setupBgmButton() {

    const button =
        $('#bgmButton');


    if (
        !button.length
    ) {

        return;
    }


    button.off(
        'click'
    );


    button.on(
        'click',
        async function (event) {

            event.preventDefault();

            event.stopPropagation();


            bgmEnabled =
                !bgmEnabled;


            if (
                bgmEnabled
            ) {

                await startBgm();

            } else {

                stopBgm();
            }


            updateBgmButton();
        }
    );


    updateBgmButton();
}


function updateBgmButton() {

    const button =
        $('#bgmButton');


    if (
        !button.length
    ) {

        return;
    }


    if (
        bgmEnabled
    ) {

        button.text(
            '🎵'
        );

        button.attr(
            'title',
            'BGMをオフ'
        );

        button.removeClass(
            'audioOff'
        );

    } else {

        button.text(
            '🔇'
        );

        button.attr(
            'title',
            'BGMをオン'
        );

        button.addClass(
            'audioOff'
        );
    }
}


/* =========================================================
   BGM SPEED
========================================================= */

function forceBgmNormalSpeed() {

    if (
        !bgmAudio
    ) {

        return;
    }


    try {

        bgmAudio.defaultPlaybackRate =
            BGM_PLAYBACK_RATE;

        bgmAudio.playbackRate =
            BGM_PLAYBACK_RATE;

    } catch (e) {

        console.warn(
            '[DEBUG] BGM speed reset error:',
            e
        );
    }
}


/* =========================================================
   BGM EVENTS
========================================================= */

function setupBgmEvents() {

    if (
        !bgmAudio ||
        bgmEventsInstalled
    ) {

        return;
    }


    bgmEventsInstalled =
        true;


    bgmAudio.addEventListener(
        'ratechange',
        function () {

            forceBgmNormalSpeed();
        }
    );


    bgmAudio.addEventListener(
        'loadedmetadata',
        function () {

            forceBgmNormalSpeed();
        }
    );


    bgmAudio.addEventListener(
        'canplay',
        function () {

            forceBgmNormalSpeed();
        }
    );


    bgmAudio.addEventListener(
        'play',
        function () {

            forceBgmNormalSpeed();
        }
    );


    bgmAudio.addEventListener(
        'playing',
        function () {

            forceBgmNormalSpeed();
        }
    );


    bgmAudio.addEventListener(
        'error',
        function (error) {

            console.warn(
                '[DEBUG] BGM playback error:',
                error,
                bgmAudio.error
            );
        }
    );
}


/* =========================================================
   CREATE BGM
========================================================= */

function createBgmAudio() {

    if (
        bgmAudio
    ) {

        return bgmAudio;
    }


    bgmAudio =
        new Audio(
            BGM_AUDIO_URL
        );


    bgmAudio.preload =
        'auto';

    bgmAudio.loop =
        true;

    bgmAudio.volume =
        getBgmVolume();

    bgmAudio.defaultPlaybackRate =
        BGM_PLAYBACK_RATE;

    bgmAudio.playbackRate =
        BGM_PLAYBACK_RATE;


    setupBgmEvents();


    return bgmAudio;
}


/* =========================================================
   START BGM
========================================================= */

async function startBgm() {

    if (
        !bgmEnabled
    ) {

        return;
    }


    try {

        const audio =
            createBgmAudio();


        forceBgmNormalSpeed();


        audio.volume =
            getBgmVolume();


        if (
            !audio.paused
        ) {

            forceBgmNormalSpeed();

            return;
        }


        const promise =
            audio.play();


        if (promise) {

            await promise;
        }


        forceBgmNormalSpeed();


        console.log(
            '[DEBUG] BGM started at 1.0x'
        );

    } catch (e) {

        console.warn(
            '[DEBUG] BGM start error:',
            e
        );
    }
}


/* =========================================================
   STOP BGM
========================================================= */

function stopBgm() {

    if (
        !bgmAudio
    ) {

        return;
    }


    try {

        bgmAudio.pause();

        forceBgmNormalSpeed();

    } catch (e) {

        console.warn(
            '[DEBUG] BGM stop error:',
            e
        );
    }
}


/* =========================================================
   PAGE EVENTS
========================================================= */

document.addEventListener(
    'visibilitychange',
    function () {

        if (
            bgmAudio
        ) {

            forceBgmNormalSpeed();
        }


        if (
            giftAudioEnabled &&
            giftAudioContext &&
            giftAudioContext.state !== 'running'
        ) {

            resumeGiftAudioContext();
        }
    }
);


window.addEventListener(
    'pageshow',
    function () {

        if (
            bgmAudio
        ) {

            forceBgmNormalSpeed();


            if (
                bgmEnabled &&
                bgmAudio.paused
            ) {

                startBgm();
            }
        }


        if (
            giftAudioEnabled &&
            giftAudioContext &&
            giftAudioContext.state !== 'running'
        ) {

            resumeGiftAudioContext();
        }
    }
);


window.addEventListener(
    'focus',
    function () {

        if (
            bgmAudio
        ) {

            forceBgmNormalSpeed();
        }


        if (
            giftAudioEnabled &&
            giftAudioContext &&
            giftAudioContext.state !== 'running'
        ) {

            resumeGiftAudioContext();
        }
    }
);


/* =========================================================
   CHAT AUTO SCROLL
========================================================= */

function setupChatAutoScrollButton() {

    const button =
        $('#chatAutoScrollButton');


    if (
        !button.length
    ) {

        return;
    }


    button.off(
        'click'
    );


    button.on(
        'click',
        function () {

            chatAutoScrollEnabled =
                !chatAutoScrollEnabled;


            updateChatAutoScrollButton();


            if (
                chatAutoScrollEnabled
            ) {

                scrollChatToBottom();
            }
        }
    );


    updateChatAutoScrollButton();
}


function updateChatAutoScrollButton() {

    const button =
        $('#chatAutoScrollButton');


    if (
        !button.length
    ) {

        return;
    }


    if (
        chatAutoScrollEnabled
    ) {

        button.text(
            '↓'
        );

        button.attr(
            'title',
            '自動スクロールをオフ'
        );

        button.removeClass(
            'autoScrollOff'
        );

    } else {

        button.text(
            '⏸'
        );

        button.attr(
            'title',
            '自動スクロールをオン'
        );

        button.addClass(
            'autoScrollOff'
        );
    }
}


function setupGiftAutoScrollButton() {
    const button = $('#giftAutoScrollButton');
    if (!button.length) return;
    button.off('click');
    button.on('click', function () {
        giftAutoScrollEnabled = !giftAutoScrollEnabled;
        updateGiftAutoScrollButton();
        if (giftAutoScrollEnabled) scrollGiftToBottom();
    });
    updateGiftAutoScrollButton();
}

function updateGiftAutoScrollButton() {
    const button = $('#giftAutoScrollButton');
    if (!button.length) return;
    if (giftAutoScrollEnabled) {
        button.text('↓');
        button.attr('title', '自動スクロールをオフ');
        button.removeClass('autoScrollOff');
    } else {
        button.text('⏸');
        button.attr('title', '自動スクロールをオン');
        button.addClass('autoScrollOff');
    }
}

function scrollGiftToBottom() {
    const container = $('.giftcontainer');
    if (!container.length) return;
    container.stop();
    container.animate({ scrollTop: container[0].scrollHeight }, 400);
}

function scrollChatToBottom() {

    const container =
        $('.chatcontainer');


    if (
        !container.length
    ) {

        return;
    }


    container.stop();


    container.animate(
        {
            scrollTop:
                container[0].scrollHeight
        },
        400
    );
}


/* =========================================================
   GIFT EXPAND
========================================================= */

function setupGiftExpandButton() {

    const button =
        $('#giftExpandButton');


    if (
        !button.length
    ) {

        return;
    }


    button.off(
        'click'
    );


    button.on(
        'click',
        function () {

            giftExpanded =
                !giftExpanded;


            updateGiftExpandedState();
        }
    );


    updateGiftExpandedState();
}


function updateGiftExpandedState() {

    const mainContent =
        $('.mainContent');

    const button =
        $('#giftExpandButton');


    if (
        !mainContent.length
    ) {

        return;
    }


    if (
        giftExpanded
    ) {

        mainContent.addClass(
            'giftExpanded'
        );

        button.text(
            '⛶'
        );

        button.attr(
            'title',
            'ギフトを元に戻す'
        );

        button.addClass(
            'expanded'
        );

    } else {

        mainContent.removeClass(
            'giftExpanded'
        );

        button.text(
            '⛶'
        );

        button.attr(
            'title',
            'ギフトを拡大'
        );

        button.removeClass(
            'expanded'
        );
    }
}


/* =========================================================
   READY
========================================================= */

$(document).ready(
    () => {

        loadUrlSettings();

        const menuBtn = document.getElementById('viewerMenuButton');
        if (menuBtn) {
            menuBtn.addEventListener('click', () => {
                openViewerMenu();
                refreshUsage();
            });
        }
        const menuClose = document.getElementById('viewerMenuClose');
        if (menuClose) menuClose.addEventListener('click', closeViewerMenu);
        const menuOverlay = document.getElementById('viewerMenuOverlay');
        if (menuOverlay) menuOverlay.addEventListener('click', closeViewerMenu);
        try { setupSettingsToggle(); } catch (e) { console.error(e); }
        try { setupLinkPage(); } catch (e) { console.error(e); }
        try { setupVolumeSettings(); } catch (e) { console.error(e); }
        try { setupSettingsFile(); } catch (e) { console.error(e); }
        if (window.settings.username) {
            setTimeout(() => { try { connect(); } catch (e) {} }, 300);
        }

        if (!window.settings.username) {
            try {
                window.settings.username =
                    window.localStorage.getItem('ttc_last_id') || '';
            } catch (e) {}
        }
        if (window.settings.username) {
            $('#uniqueIdInput').val(window.settings.username);
        }
        const notifyTsParam = new URLSearchParams(
            window.location.search).get('notifyTs');
        if (notifyTsParam) {
            notifyFrameTs = Number(notifyTsParam);
            setTimeout(() => applyNotifyFrame(notifyTsParam), 1500);
        }

        setupReceiverUi();


        setupGiftAudioButton();

        setupBgmButton();

        setupChatAutoScrollButton();
        setupGiftAutoScrollButton();

        setupGiftExpandButton();

        setupFirstInteractionAudioUnlock();

        setupPersistentAudioResume();

        setupGiftAudioWatchdog();


        $('#connectButton').click(
            async function () {

                if (
                    giftAudioEnabled
                ) {

                    audioInteractionUnlocked =
                        true;

                    await unlockGiftAudio();
                }


                connect();
            }
        );


        $('#uniqueIdInput').on(
            'keyup',
            async function (e) {

                if (
                    e.key === 'Enter'
                ) {

                    if (
                        giftAudioEnabled
                    ) {

                        audioInteractionUnlocked =
                            true;

                        await unlockGiftAudio();
                    }


                    connect();
                }
            }
        );


        $('#copyUrlButton').click(
            copyQueryUrl
        );

        setupNotifyButton();
        setupTtsButton();
        setupVolumeSettings();
        setupSettingsFile();
        setupGiftRankButton();
        setupSettingsToggle();
        setupLinkPage();


        $('#viewerMenuButton').click(
            function () {
                openViewerMenu();
                refreshUsage();
            }
        );


        $('#viewerMenuClose').click(
            closeViewerMenu
        );


        $('#viewerMenuOverlay').click(
            closeViewerMenu
        );


        if (!window.settings.username) {
            try {
                window.settings.username =
                    window.localStorage.getItem('ttc_last_id') || '';
            } catch (e) {}
        }
        if (
            window.settings.username
        ) {

            $('#uniqueIdInput').val(
                window.settings.username
            );

            connect();
        }
    }
);


/* =========================================================
   CONNECT
========================================================= */

function connect() {

    let uniqueId =
        window.settings.username ||
        $('#uniqueIdInput').val();


    uniqueId =
        normalizeUniqueId(
            uniqueId
        );


    if (
        uniqueId === ''
    ) {

        alert(
            'ユーザーIDを入力してください。'
        );

        return;
    }


    window.settings.username =
        uniqueId;

    try {
        window.localStorage.setItem('ttc_last_id', uniqueId);
    } catch (e) {}

    $('#uniqueIdInput').val(
        uniqueId
    );


    viewerCount =
        0;

    likeCount =
        0;

    diamondsCount =
        0;


    viewerMap.clear();


    updateRoomStats();

    updateViewerList();


    /*
     * 受信開始。
     * 保存済みバッファの復元表示→接続→
     * 切断時は Receiver が自動再接続する。
     */
    receiver.start(
        uniqueId
    );

    try {
        const day = new Date().toISOString().slice(0, 10);
        const key = 'ttc_local_connects_' + day;
        const n = Number(window.localStorage.getItem(key) || 0) + 1;
        window.localStorage.setItem(key, String(n));
    } catch (e) {}

    registerPush();
}


/* =========================================================
   COPY URL
========================================================= */

function copyQueryUrl() {

    let username =
        $('#uniqueIdInput').val();


    username =
        normalizeUniqueId(
            username
        );


    if (!username) {

        alert(
            'ユーザーIDを入力してください。'
        );

        return;
    }


    const params =
        new URLSearchParams();


    params.set(
        'username',
        username
    );


    if (
        window.settings.giftSound
    ) {

        params.set(
            'giftSound',
            window.settings.giftSound
        );
    }


    if (
        window.settings.giftMute === '0' ||
        window.settings.giftMute === '1'
    ) {

        params.set(
            'giftMute',
            window.settings.giftMute
        );
    }


    const url =
        window.location.origin +
        window.location.pathname +
        '?' +
        params.toString();


    if (
        navigator.clipboard &&
        navigator.clipboard.writeText
    ) {

        navigator.clipboard.writeText(
            url
        )
        .then(
            () => {

                const button =
                    $('#copyUrlButton');

                const oldText =
                    button.text();

                button.text(
                    'コピーしました'
                );

                setTimeout(
                    () => {

                        button.text(
                            oldText
                        );

                    },
                    1500
                );
            }
        )
        .catch(
            () => {

                fallbackCopy(
                    url
                );
            }
        );

    } else {

        fallbackCopy(
            url
        );
    }
}


function fallbackCopy(text) {

    const textarea =
        document.createElement(
            'textarea'
        );


    textarea.value =
        text;

    textarea.style.position =
        'fixed';

    textarea.style.left =
        '-9999px';


    document.body.appendChild(
        textarea
    );


    textarea.select();


    try {

        document.execCommand(
            'copy'
        );


        $('#copyUrlButton').text(
            'コピーしました'
        );


        setTimeout(
            () => {

                $('#copyUrlButton').text(
                    'URLコピー'
                );

            },
            1500
        );

    } catch (e) {

        alert(
            'URLのコピーに失敗しました。\n\n' +
            text
        );
    }


    document.body.removeChild(
        textarea
    );
}


/* =========================================================
   OBS
========================================================= */

function generateOverlay() {

    let username =
        $('#uniqueIdInput').val();


    username =
        normalizeUniqueId(
            username
        );


    if (!username) {

        alert(
            "ユーザーIDを入力してください。"
        );

        return;
    }


    const baseUrl =
        new URL(
            'obs.html',
            window.location.href
        ).href;


    const params =
        new URLSearchParams();


    params.set(
        'username',
        username
    );

    params.set(
        'showLikes',
        '1'
    );

    params.set(
        'showChats',
        '1'
    );

    params.set(
        'showGifts',
        '1'
    );

    params.set(
        'showFollows',
        '1'
    );

    params.set(
        'showJoins',
        '1'
    );

    params.set(
        'bgColor',
        'rgb(24,23,28)'
    );

    params.set(
        'fontColor',
        'rgb(227,229,235)'
    );

    params.set(
        'fontSize',
        '1.3em'
    );


    window.open(
        baseUrl +
        '?' +
        params.toString(),
        '_blank'
    );
}


/* =========================================================
   SANITIZE
========================================================= */

function sanitize(text) {

    if (
        text === undefined ||
        text === null
    ) {

        return '';
    }


    return String(text)
        .replace(
            /&/g,
            '&amp;'
        )
        .replace(
            /</g,
            '&lt;'
        )
        .replace(
            />/g,
            '&gt;'
        )
        .replace(
            /"/g,
            '&quot;'
        )
        .replace(
            /'/g,
            '&#039;'
        );
}


/* =========================================================
   ROOM STATS
========================================================= */

function updateRoomStats() {

    $('#roomStats').html(
        '<span class="statChip">視聴 <b>' +
        viewerCount.toLocaleString() +
        '</b></span><span class="statChip">いいね <b>' +
        likeCount.toLocaleString() +
        '</b></span><span class="statChip">ダイヤ <b>' +
        diamondsCount.toLocaleString() +
        '</b></span>'
    );


    $('#viewerCountText').text(
        '視聴者数: ' +
        viewerCount.toLocaleString()
    );
}


/* =========================================================
   DISPLAY NAME
========================================================= */

function generateDisplayName(data) {

    if (!data) {
        return 'ユーザー';
    }


    if (
        data.nickname
    ) {

        return sanitize(
            data.nickname
        );
    }


    if (
        data.user &&
        data.user.nickname
    ) {

        return sanitize(
            data.user.nickname
        );
    }


    return 'ユーザー';
}


/* =========================================================
   USERNAME LINK
========================================================= */

/*
 * チャット・ギフトのユーザー名を
 * TikTokプロフィールへの直接リンクにする。
 */
function generateUsernameLink(data) {

    if (!data) {

        return 'ユーザー';
    }


    const uniqueId =
        data.uniqueId ||
        (
            data.user &&
            (
                data.user.uniqueId ||
                data.user.displayId
            )
        ) ||
        data.displayId ||
        '';


    if (!uniqueId) {

        return generateDisplayName(
            data
        );
    }


    const safeUniqueId =
        sanitize(
            uniqueId
        );


    return (
        '<a class="usernamelink" ' +
        'href="https://www.tiktok.com/@' +
        encodeURIComponent(
            uniqueId
        ) +
        '" ' +
        'target="_blank" ' +
        'rel="noopener noreferrer">' +
        generateDisplayName(
            data
        ) +
        '</a>'
    );
}


/* =========================================================
   COMMENT DUPLICATE
========================================================= */

function getCommentDuplicateKey(data) {

    if (
        data &&
        data.common &&
        data.common.msgId
    ) {

        return 'msg:' +
            String(
                data.common.msgId
            );
    }


    if (
        data &&
        data.msgId
    ) {

        return 'msg:' +
            String(
                data.msgId
            );
    }


    if (
        data &&
        data.common &&
        data.common.logId
    ) {

        return 'log:' +
            String(
                data.common.logId
            );
    }


    const userId =
        data &&
        (
            data.userId ||
            (
                data.user &&
                data.user.id
            )
        );


    const comment =
        data &&
        (
            data.comment ||
            data.content ||
            ''
        );


    if (
        userId &&
        comment
    ) {

        return (
            'fallback:' +
            String(userId) +
            '|' +
            String(comment)
        );
    }


    return null;
}


function isDuplicateComment(data) {

    const key =
        getCommentDuplicateKey(
            data
        );


    if (!key) {
        return false;
    }


    const now =
        Date.now();


    for (
        const [
            oldKey,
            timestamp
        ]
        of recentComments.entries()
    ) {

        if (
            now - timestamp >
            COMMENT_DUPLICATE_WINDOW
        ) {

            recentComments.delete(
                oldKey
            );
        }
    }


    if (
        recentComments.has(key)
    ) {

        return true;
    }


    recentComments.set(
        key,
        now
    );


    return false;
}


/* =========================================================
   PENDING GIFT
========================================================= */

function isPendingStreak(data) {

    return (
        data &&
        data.giftType === 1 &&
        !data.repeatEnd
    );
}


/* =========================================================
   GIFT DUPLICATE
========================================================= */

function getGiftDuplicateKey(data) {

    const userId =
        data &&
        data.userId !== undefined &&
        data.userId !== null
            ? String(
                data.userId
            )
            : '';


    const giftId =
        data &&
        data.giftId !== undefined &&
        data.giftId !== null
            ? String(
                data.giftId
            )
            : '';


    let createTime =
        '';


    if (
        data &&
        data.common &&
        data.common.createTime !== undefined &&
        data.common.createTime !== null
    ) {

        createTime =
            String(
                data.common.createTime
            );

    } else if (
        data &&
        data.createTime !== undefined &&
        data.createTime !== null
    ) {

        createTime =
            String(
                data.createTime
            );
    }


    if (createTime) {

        return (
            userId +
            '_' +
            giftId +
            '_' +
            createTime
        );
    }


    return (
        userId +
        '_' +
        giftId
    );
}


/* =========================================================
   GIFT SOUND SELECT
========================================================= */

function selectGiftAudioUrl() {

    const random =
        Math.random();


    if (
        random <
        (
            1 /
            TEGAMI_CHANCE_DENOMINATOR
        )
    ) {

        console.log(
            '[DEBUG] Gift sound selected: tegami.mp3'
        );

        return TEGAMI_AUDIO_URL;
    }


    if (
        random <
        (
            (1 / TEGAMI_CHANCE_DENOMINATOR) +
            (1 / DURANDAL_CHANCE_DENOMINATOR)
        )
    ) {

        console.log(
            '[DEBUG] Gift sound selected: durandal.mp3'
        );

        return DURANDAL_AUDIO_URL;
    }


    if (
        random <
        (
            (1 / TEGAMI_CHANCE_DENOMINATOR) +
            (1 / DURANDAL_CHANCE_DENOMINATOR) +
            (1 / DAINSLEIF_CHANCE_DENOMINATOR)
        )
    ) {

        console.log(
            '[DEBUG] Gift sound selected: dainsleif.mp3'
        );

        return DAINSLEIF_AUDIO_URL;
    }


    return giftAudioUrl;
}


/* =========================================================
   PLAY GIFT AUDIO (Web Audio BufferSource)
========================================================= */

function playGiftBuffer(context, buffer) {

    const source =
        context.createBufferSource();

    const gainNode =
        context.createGain();


    source.buffer =
        buffer;

    gainNode.gain.value =
        GIFT_AUDIO_GAIN;


    source.connect(
        gainNode
    );

    gainNode.connect(
        giftMasterGain ||
        context.destination
    );


    activeGiftAudios.add(
        source
    );


    source.onended =
        function () {

            activeGiftAudios.delete(
                source
            );

            try {

                source.disconnect();

            } catch (e) {
            }

            try {

                gainNode.disconnect();

            } catch (e) {
            }
        };


    source.start(
        0
    );


    console.log(
        '[DEBUG] Gift audio started (buffer):',
        'active:',
        activeGiftAudios.size,
        'gain:',
        GIFT_AUDIO_GAIN
    );
}


/* =========================================================
   PLAY GIFT AUDIO (HTMLAudio fallback)
========================================================= */

function playGiftWithHtmlAudio(soundUrl) {

    let audio =
        null;


    let source =
        null;


    let gainNode =
        null;


    let cleaned =
        false;


    try {

        audio =
            new Audio(
                soundUrl
            );


        audio.preload =
            'auto';


        audio.volume =
            1.0;


        activeGiftAudios.add(
            audio
        );


        const context =
            createGiftAudioContext();


        if (
            context &&
            context.state === 'running'
        ) {

            source =
                context.createMediaElementSource(
                    audio
                );


            gainNode =
                context.createGain();


            gainNode.gain.value =
                GIFT_AUDIO_GAIN;


            source.connect(
                gainNode
            );


            gainNode.connect(
                giftMasterGain ||
                context.destination
            );
        }


        const cleanup =
            function () {

                if (
                    cleaned
                ) {

                    return;
                }


                cleaned =
                    true;


                activeGiftAudios.delete(
                    audio
                );


                audio.onended =
                    null;

                audio.onerror =
                    null;

                audio.onabort =
                    null;


                try {

                    audio.pause();

                } catch (e) {
                }


                try {

                    if (
                        source
                    ) {

                        source.disconnect();
                    }

                } catch (e) {
                }


                try {

                    if (
                        gainNode
                    ) {

                        gainNode.disconnect();
                    }

                } catch (e) {
                }


                try {

                    audio.removeAttribute(
                        'src'
                    );

                    audio.load();

                } catch (e) {
                }
            };


        audio.onended =
            cleanup;


        audio.onerror =
            function (error) {

                console.warn(
                    '[DEBUG] Gift audio error:',
                    soundUrl,
                    error,
                    audio.error
                );


                cleanup();
            };


        audio.onabort =
            cleanup;


        const promise =
            audio.play();


        if (promise) {

            promise.then(
                function () {

                    console.log(
                        '[DEBUG] Gift audio started (html):',
                        soundUrl,
                        'active:',
                        activeGiftAudios.size,
                        'gain:',
                        GIFT_AUDIO_GAIN
                    );
                }
            ).catch(
                function (error) {

                    console.warn(
                        '[DEBUG] Gift audio play failed:',
                        soundUrl,
                        error
                    );


                    cleanup();
                }
            );
        }

    } catch (e) {

        console.warn(
            '[DEBUG] Gift audio create/play error:',
            soundUrl,
            e
        );


        if (
            audio
        ) {

            activeGiftAudios.delete(
                audio
            );
        }
    }
}


/* =========================================================
   PLAY GIFT AUDIO
========================================================= */

async function playQueuedGiftSound(soundUrl) {

    if (
        !giftAudioEnabled
    ) {

        return;
    }


    try {

        const running =
            await resumeGiftAudioContext();


        if (running) {

            startGiftKeepAlive();


            let buffer =
                giftBuffers.get(
                    soundUrl
                );


            if (!buffer) {

                buffer =
                    await loadGiftBuffer(
                        soundUrl
                    );
            }


            if (
                buffer &&
                giftAudioContext &&
                giftAudioContext.state === 'running'
            ) {

                playGiftBuffer(
                    giftAudioContext,
                    buffer
                );

                return;
            }
        }

    } catch (e) {

        console.warn(
            '[DEBUG] Gift buffer play error (fallback):',
            soundUrl,
            e
        );
    }


    playGiftWithHtmlAudio(
        soundUrl
    );
}


/* =========================================================
   GIFT SOUND
========================================================= */

function playGiftSound() {

    if (
        !giftAudioEnabled
    ) {

        return;
    }


    const soundUrl =
        selectGiftAudioUrl();


    playQueuedGiftSound(
        soundUrl
    );
}


/* =========================================================
   GIFT TIME
========================================================= */

function formatGiftTime() {

    const now =
        new Date();


    return now.toLocaleTimeString(
        'ja-JP',
        {
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit'
        }
    );
}


/* =========================================================
   GIFT ITEM
========================================================= */

function addGiftItem(data) {

    let container =
        location.href.includes(
            'obs.html'
        )
            ? $('.eventcontainer')
            : $('.giftcontainer');


    if (
        container.find('div').length >
        200
    ) {

        container
            .find('div')
            .slice(
                0,
                100
            )
            .remove();
    }


    const giftDuplicateKey =
        getGiftDuplicateKey(
            data
        );


    if (
        displayedGiftKeys.has(
            giftDuplicateKey
        )
    ) {

        return false;
    }


    displayedGiftKeys.add(
        giftDuplicateKey
    );


    if (
        displayedGiftKeys.size >
        5000
    ) {

        const keys =
            Array.from(
                displayedGiftKeys
            );


        const removeCount =
            keys.length - 4000;


        for (
            let i = 0;
            i < removeCount;
            i++
        ) {

            displayedGiftKeys.delete(
                keys[i]
            );
        }
    }


    const userId =
        data.userId ||
        (
            data.user &&
            data.user.id
        ) ||
        '';


    const giftId =
        data.giftId ||
        '';


    const streakId =
        String(userId) +
        '_' +
        String(giftId);


    const pending =
        isPendingStreak(
            data
        );


    const giftName =
        data.giftName ||
        'ギフト';


    const repeatCount =
        Number(
            data.repeatCount ||
            1
        );


    const diamondCount =
        Number(
            data.diamondCount ||
            0
        );


    const giftPictureUrl =
        data.giftPictureUrl ||
        '';


    const profilePictureUrl =
        data.profilePictureUrl ||
        '';


    const describe =
        data.describe ||
        'ギフトを送信';


    const safeGiftName =
        sanitize(
            giftName
        );


    const safeDescribe =
        sanitize(
            String(describe)
                .replace(
                    /^Sent\s+/i,
                    ''
                )
        );


    const repeatText =
        '個数: x' +
        repeatCount.toLocaleString();


    const cost =
        diamondCount *
        repeatCount;


    const timeText =
        formatGiftTime();


    let giftImageHtml =
        '';


    if (
        giftPictureUrl
    ) {

        giftImageHtml =
            '<img class="gifticon" ' +
            'src="' +
            sanitize(
                giftPictureUrl
            ) +
            '" ' +
            'alt="" ' +
            'loading="lazy">';
    }


    let profileImageHtml =
        '';


    if (
        profilePictureUrl
    ) {

        profileImageHtml =
            '<img class="miniprofilepicture" ' +
            'src="' +
            sanitize(
                profilePictureUrl
            ) +
            '" ' +
            'alt="" ' +
            'loading="lazy">';
    }


    const html =
        '<div ' +
        'data-streakid="' +
        sanitize(
            pending
                ? streakId
                : ''
        ) +
        '">' +

            '<div style="' +
            'display:flex;' +
            'align-items:flex-start;' +
            'gap:6px;' +
            'min-width:0;' +
            '">' +

                profileImageHtml +

                '<span style="' +
                'min-width:0;' +
                'flex:1;' +
                'overflow:hidden;' +
                '">' +

                    '<b>' +
                    generateUsernameLink(
                        data
                    ) +
                    ':</b> ' +

                    '<span class="giftTitle">' +
                    safeDescribe +
                    '</span>' +

                    '<br>' +

                    '<span class="giftDetail">' +
                    timeText +
                    '</span>' +

                    '<div>' +

                        '<table>' +

                            '<tr>' +

                                '<td>' +
                                    giftImageHtml +
                                '</td>' +

                                '<td>' +

                                    '<span class="giftDetail">' +
                                    '名前: <b>' +
                                    safeGiftName +
                                    '</b>' +
                                    '</span>' +

                                    '<br>' +

                                    '<span class="giftDetail">' +
                                    'ID: <b>' +
                                    sanitize(
                                        giftId
                                    ) +
                                    '</b>' +
                                    '</span>' +

                                    '<br>' +

                                    '<span class="giftDetail">' +
                                    sanitize(
                                        repeatText
                                    ) +
                                    '</span>' +

                                    '<br>' +

                                    '<span class="giftDetail">' +
                                    'コスト: <b>' +
                                    cost.toLocaleString() +
                                    ' Diamonds</b>' +
                                    '</span>' +

                                '</td>' +

                            '</tr>' +

                        '</table>' +

                    '</div>' +

                '</span>' +

            '</div>' +

        '</div>';


    const existing =
        container
            .find(
                '[data-streakid]'
            )
            .filter(
                function () {

                    return (
                        $(this).attr(
                            'data-streakid'
                        ) === streakId
                    );
                }
            );


    if (
        pending &&
        existing.length
    ) {

        existing.first()
            .replaceWith(
                html
            );

    } else {

        container.append(
            html
        );
    }


    container.stop();


    container.animate(
        {
            scrollTop:
                container[0]
                    .scrollHeight
        },
        400
    );


    return true;
}


/* =========================================================
   CHAT
========================================================= */

function addChatItem(
    color,
    data,
    text,
    summarize
) {

    let container =
        location.href.includes(
            'obs.html'
        )
            ? $('.eventcontainer')
            : $('.chatcontainer');


    if (
        container.find('div').length >
        500
    ) {

        container
            .find('div')
            .slice(
                0,
                200
            )
            .remove();
    }


    container
        .find('.temporary')
        .remove();


    const profilePictureUrl =
        data.profilePictureUrl ||
        '';


    let profileImageHtml =
        '';


    if (
        profilePictureUrl
    ) {

        profileImageHtml =
            '<img class="miniprofilepicture" ' +
            'src="' +
            sanitize(
                profilePictureUrl
            ) +
            '" ' +
            'alt="" ' +
            'loading="lazy">';
    }


    container.append(

        '<div class="' +
        (
            summarize
                ? 'temporary'
                : 'static'
        ) +
        (data.__bg ? ' bgComment' : '') +
        '">' +

            profileImageHtml +

            '<span style="min-width:0;">' +

                '<b>' +
                generateUsernameLink(
                    data
                ) +
                ':</b> ' +

                '<span style="color:' +
                sanitize(color) +
                '">' +
                sanitize(text) +
                '</span>' +

            '</span>' +

        '</div>'
    );


    if (
        container.hasClass(
            'chatcontainer'
        )
    ) {

        if (
            chatAutoScrollEnabled
        ) {

            scrollChatToBottom();
        }

    } else if (giftAutoScrollEnabled) {

        scrollGiftToBottom();
    }
}


/* =========================================================
   VIEWERS
========================================================= */


function noteViewer(user) {
    if (!user) return;
    const id = user.uniqueId || user.displayId || user.userId || user.id;
    if (!id) return;
    if (!viewerMap.has(String(id))) {
        viewerMap.set(String(id), {
            nickname: user.nickname || String(id),
            displayId: user.uniqueId || user.displayId || '',
            avatar: (user.profilePictureUrl) ||
                (user.avatarThumb && user.avatarThumb.urlList &&
                 user.avatarThumb.urlList[0]) || ''
        });
        updateViewerList();
    }
}

function updateViewersFromRoomUser(msg) {

    if (
        !msg ||
        !Array.isArray(
            msg.ranks
        )
    ) {

        return;
    }


    msg.ranks.forEach(
        rankItem => {

            if (
                !rankItem ||
                !rankItem.user
            ) {

                return;
            }


            const user =
                rankItem.user;


            const id =
                user.id ||
                user.idStr ||
                user.displayId;


            if (!id) {

                return;
            }


            viewerMap.set(
                String(id),
                {
                    id:
                        String(id),

                    nickname:
                        user.nickname ||
                        user.displayId ||
                        'ユーザー',

                    displayId:
                        user.displayId ||
                        '',

                    avatar:
                        user.avatarThumb &&
                        Array.isArray(
                            user.avatarThumb.urlList
                        ) &&
                        user.avatarThumb.urlList.length
                            ? user.avatarThumb.urlList[0]
                            : ''
                }
            );
        }
    );


    updateViewerList();
}


function updateViewerList() {

    const list =
        $('#viewerList');


    if (
        !list.length
    ) {

        return;
    }


    const viewers =
        Array.from(
            viewerMap.values()
        );


    list.empty();


    viewers.slice(0, 20).forEach(
        viewer => {

            const item =
                $('<div>')
                    .addClass(
                        'viewerItem'
                    );


            if (
                viewer.avatar
            ) {

                $('<img>')
                    .attr(
                        'src',
                        viewer.avatar
                    )
                    .attr(
                        'alt',
                        ''
                    )
                    .appendTo(
                        item
                    );
            }


            const text =
                $('<div>')
                    .addClass(
                        'viewerItemText'
                    );


            $('<div>')
                .addClass(
                    'viewerItemNickname'
                )
                .text(
                    viewer.nickname
                )
                .appendTo(
                    text
                );


            $('<div>')
                .addClass(
                    'viewerItemId'
                )
                .text(
                    viewer.displayId
                        ? '@' +
                          viewer.displayId
                        : ''
                )
                .appendTo(
                    text
                );


            item.append(
                text
            );


            /*
             * ハンバーガーメニュー内の
             * ユーザーを押したらTikTokプロフィールへ。
             */
            item.css(
                'cursor',
                'pointer'
            );


            item.on(
                'click',
                function () {

                    if (
                        viewer.displayId
                    ) {

                        window.open(
                            'https://www.tiktok.com/@' +
                            encodeURIComponent(
                                viewer.displayId
                            ),
                            '_blank'
                        );
                    }
                }
            );


            list.append(
                item
            );
        }
    );


    $('#viewerCountText').text(
        '視聴者数: ' +
        viewerCount.toLocaleString()
    );
}


function openViewerMenu() {

    $('#viewerSideMenu')
        .addClass(
            'open'
        );

    $('#viewerMenuOverlay')
        .addClass(
            'open'
        );
}


function closeViewerMenu() {

    $('#viewerSideMenu')
        .removeClass(
            'open'
        );

    $('#viewerMenuOverlay')
        .removeClass(
            'open'
        );
}


/* =========================================================
   ROOM USER
========================================================= */

receiver.on(
    'roomUser',
    (msg) => {

        if (
            msg &&
            typeof msg.viewerCount ===
            'number'
        ) {

            viewerCount =
                msg.viewerCount;

            updateRoomStats();
            recordGiftRank(data);
            noteViewer(data.user);
        }


        updateViewersFromRoomUser(
            msg
        );
    }
);


/* =========================================================
   MEMBER
========================================================= */

let joinMsgDelay = 0;


receiver.on(
    'member',
    (msg) => {

        if (
            window.settings.showJoins ===
            "0"
        ) {

            return;
        }


        const addDelay =
            250;


        let actualDelay =
            addDelay;


        if (
            joinMsgDelay >
            500
        ) {

            actualDelay =
                100;
        }


        if (
            joinMsgDelay >
            1000
        ) {

            actualDelay =
                0;
        }


        joinMsgDelay +=
            actualDelay;


        setTimeout(
            () => {

                joinMsgDelay -=
                    actualDelay;


                addChatItem(
                    '#21b2c2',
                    msg,
                    '参加しました',
                    true
                );

            },
            joinMsgDelay
        );
    }
);


/* =========================================================
   CHAT EVENT
========================================================= */

receiver.on(
    'chat',
    (msg) => {

        if (
            window.settings.showChats ===
            "0"
        ) {

            return;
        }


        const restoredKey =
            getCommentDuplicateKey(
                msg
            );


        if (
            restoredKey &&
            restoredCommentKeys.has(
                restoredKey
            )
        ) {

            return;
        }


        if (
            isDuplicateComment(msg)
        ) {

            return;
        }

        // 繋ぎ直し時に直近コメントが再送されるので、
        // 表示済みの分は重複として落とせるよう覚えておく
        if (restoredKey) {
            restoredCommentKeys.add(restoredKey);
            if (restoredCommentKeys.size > 2000) {
                const it = restoredCommentKeys.values();
                for (let i = 0; i < 500; i++) {
                    restoredCommentKeys.delete(it.next().value);
                }
            }
        }


        /*
         * 本物のコメントで
         * いいね表示の抑制解除。
         */
        likeMessageDisplayed =
            false;


        const comment =
            msg.comment ||
            msg.content ||
            '';


        if (notifyFrameTs) {
            const nct = msg.common && msg.common.createTime
                ? Number(msg.common.createTime) : Date.now();
            if (nct >= notifyFrameTs) msg.__bg = true;
        }
        if (document.hidden) {
            queueHiddenComment(msg, comment);
            msg.__bg = true;
        } else {
            const ct = msg.common && msg.common.createTime
                ? Number(msg.common.createTime) : 0;
            if (ct && bgHiddenFrom && ct >= bgHiddenFrom && ct <= bgHiddenTo) {
                msg.__bg = true;
            }
        }

        noteViewer(msg.user);
        speakComment(msg, comment);
        addChatItem(
            '',
            msg,
            comment
        );
    }
);


/* =========================================================
   GIFT EVENT
========================================================= */

receiver.on(
    'gift',
    (data) => {

        if (
            !isPendingStreak(data) &&
            Number(
                data.diamondCount ||
                0
            ) > 0
        ) {

            diamondsCount +=
                Number(
                    data.diamondCount ||
                    0
                ) *
                Number(
                    data.repeatCount ||
                    1
                );


            updateRoomStats();
            recordGiftRank(data);
            noteViewer(data.user);
        }


        if (
            window.settings.showGifts ===
            "0"
        ) {

            return;
        }


        const added =
            addGiftItem(
                data
            );


        if (
            added
        ) {

            playGiftSound();
        }
    }
);


/* =========================================================
   SOCIAL
========================================================= */

receiver.on(
    'social',
    (data) => {

        if (
            window.settings.showFollows ===
            "0"
        ) {

            return;
        }


        let color =
            '#2fb816';


        if (
            data.displayType &&
            data.displayType.includes(
                'follow'
            )
        ) {

            color =
                '#ff005e';
        }


        let label =
            data.label ||
            '';


        label =
            label.replace(
                '{0:user}',
                ''
            );


        addChatItem(
            color,
            data,
            label
        );
    }
);


/* =========================================================
   LIKE
========================================================= */

receiver.on(
    'like',
    (data) => {

        if (
            window.settings.showLikes ===
            "0"
        ) {

            return;
        }


        if (
            data &&
            typeof data.likeCount ===
            'number'
        ) {

            likeCount =
                data.likeCount;

        } else if (
            data &&
            typeof data.likeCountDelta ===
            'number'
        ) {

            likeCount +=
                data.likeCountDelta;

        } else {

            likeCount++;
        }


        updateRoomStats();


        if (
            likeMessageDisplayed
        ) {

            return;
        }


        likeMessageDisplayed =
            true;


        const messageData =
            data || {};


        addChatItem(
            '#ff6688',
            messageData,
            'ライブにいいねされました'
        );
    }
);


/* =========================================================
   STREAM END
========================================================= */

receiver.on(
    'streamEnd',
    () => {

        $('#stateText').text(
            '配信は終了しました。'
        );


        /* 再接続は Receiver が指数バックオフで行う */
    }
);

/* =========================================================
   RECEIVER UI
   - ステータス行（常時表示）に接続状態と端末IDを出す
   - 起動時は保存済みバッファを先に復元表示する
   - 画面復帰・回線復帰で即時再接続を試みる
   - 配信URLが取れたときだけ映像パネルを出す
========================================================= */

function setupReceiverUi() {

    const deviceText =
        $('#deviceIdText');


    if (deviceText.length) {

        deviceText.text(
            '端末 ' +
            receiver.deviceId.slice(0, 11)
        );
    }


    receiver.on(
        'status',
        (status) => {

            if (!status) {
                return;
            }


            let text =
                status.message || '';


            if (
                status.state ===
                'reconnecting'
            ) {

                // 理由（オフライン等）を隠さずそのまま出す
                text =
                    (status.message ||
                        '再接続中…') +
                    '（' +
                    status.attempt +
                    '回目）';
            }


            if (
                status.state ===
                'connecting' &&
                status.attempt > 0
            ) {

                text =
                    '再接続中…（' +
                    status.attempt +
                    '回目）';
            }


            $('#stateText').text(
                text
            );

            $('#statusDot')
                .removeClass('on wait off')
                .addClass(
                    status.state === 'connected'
                        ? 'on'
                        : status.state === 'reconnecting'
                            ? 'off'
                            : 'wait'
                );
        }
    );


    receiver.on(
        'restore',
        (items) => {

            renderRestoredItems(
                items
            );
        }
    );


    receiver.on(
        'restoreClear',
        () => {

            // 過去配信の履歴表示を消す（見出しは残す）
            $('.chatcontainer')
                .children()
                .not('.containerheader')
                .remove();
            $('.giftcontainer')
                .children()
                .not('.containerheader')
                .remove();
            restoredCommentKeys.clear();
        }
    );


    receiver.on(
        'streamInfo',
        (urls) => {

            showLiveVideo(
                urls
            );
        }
    );


    let hiddenAt = 0;

    document.addEventListener(
        'visibilitychange',
        () => {

            if (document.hidden) {
                hiddenAt = Date.now();
                bgHiddenFrom = hiddenAt;
                bgHiddenTo = 0;
                return;
            }
            bgHiddenTo = Date.now();
            setTimeout(() => {
                document.querySelectorAll('.bgComment')
                    .forEach(el => el.classList.remove('bgComment'));
            }, 10000);

            // 数秒以上裏にいたら、接続が生きてるように
            // 見えても繋ぎ直す（裏の間のコメントを取り直す）
            if (hiddenAt && Date.now() - hiddenAt > 3000) {
                receiver.forceReconnect();
            } else {
                receiver.poke();
            }
            hiddenAt = 0;
            flushHiddenSummary();
        }
    );


    window.addEventListener(
        'pageshow',
        () => {

            receiver.poke();
            flushHiddenSummary();
        }
    );


    window.addEventListener(
        'online',
        () => {

            receiver.poke();
        }
    );
}


/* =========================================================
   RESTORE
========================================================= */

function renderRestoredItems(items) {

    if (
        !Array.isArray(items)
    ) {
        return;
    }


    giftRank.clear();
    items.forEach(item => {

        if (!item || !item.data) {
            return;
        }


        const data =
            item.data;


        if (item.kind === 'chat') {

            const key =
                getCommentDuplicateKey(
                    data
                );


            if (key) {

                restoredCommentKeys.add(
                    key
                );
            }


            if (notifyFrameTs && item.ts && item.ts >= notifyFrameTs) {
                data.__bg = true;
            }
            addChatItem(
                '',
                data,
                data.comment ||
                data.content ||
                ''
            );

        } else if (
            item.kind === 'gift'
        ) {

            addGiftItem(
                data
            );
            recordGiftRank(data);
            noteViewer(data.user);

        } else if (
            item.kind === 'social'
        ) {

            let color =
                '#2fb816';


            if (
                data.displayType &&
                data.displayType.includes(
                    'follow'
                )
            ) {

                color =
                    '#ff005e';
            }


            let label =
                data.label ||
                '';


            label =
                label.replace(
                    '{0:user}',
                    ''
                );


            addChatItem(
                color,
                data,
                label
            );
        }
    });
}


/* =========================================================
   LIVE VIDEO
========================================================= */

function loadPlayerScript(url) {

    return new Promise(
        (resolve, reject) => {

            const existing =
                document.querySelector(
                    'script[data-player-src="' +
                    url +
                    '"]'
                );


            if (existing) {

                resolve();

                return;
            }


            const script =
                document.createElement(
                    'script'
                );


            script.src =
                url;

            script.setAttribute(
                'data-player-src',
                url
            );

            script.onload =
                () => resolve();

            script.onerror =
                () => reject(
                    new Error(
                        'player load failed'
                    )
                );


            document.head.appendChild(
                script
            );
        }
    );
}


function cleanupLiveVideo() {

    if (liveVideoCleanup) {

        try {
            liveVideoCleanup();
        } catch (e) {
            // ignore
        }


        liveVideoCleanup =
            null;
    }
}


function showLiveVideo(urls) {

    const panel =
        document.getElementById(
            'liveVideoPanel'
        );


    const video =
        document.getElementById(
            'liveVideo'
        );


    if (!panel || !video) {
        return;
    }


    if (
        !urls ||
        (!urls.hls && !urls.flv)
    ) {
        return;
    }


    cleanupLiveVideo();


    panel.style.display =
        'block';


    const tryPlay = () => {

        try {

            const promise =
                video.play();


            if (promise) {

                promise.catch(
                    () => {}
                );
            }

        } catch (e) {
            // ignore
        }
    };


    /* iOS Safari 等の HLS ネイティブ再生 */
    if (
        urls.hls &&
        video.canPlayType(
            'application/vnd.apple.mpegurl'
        )
    ) {

        video.src =
            urls.hls;

        video.addEventListener(
            'loadedmetadata',
            tryPlay,
            { once: true }
        );


        liveVideoCleanup =
            () => {

                video.removeAttribute(
                    'src'
                );

                video.load();
            };


        return;
    }


    /* FLV は mpegts.js で再生 */
    if (urls.flv) {

        loadPlayerScript(
            'https://cdn.jsdelivr.net/npm/mpegts.js@1.7.3/dist/mpegts.min.js'
        ).then(() => {

            if (
                !window.mpegts ||
                !window.mpegts.isSupported()
            ) {
                return;
            }


            const player =
                window.mpegts.createPlayer(
                    {
                        type: 'flv',
                        isLive: true,
                        url: urls.flv
                    }
                );


            player.attachMediaElement(
                video
            );

            player.load();

            tryPlay();


            liveVideoCleanup =
                () => {

                    try {
                        player.destroy();
                    } catch (e) {
                        // ignore
                    }
                };

        }).catch(() => {});


        return;
    }


    /* HLS のみでネイティブ再生不可の場合は hls.js */
    if (urls.hls) {

        loadPlayerScript(
            'https://cdn.jsdelivr.net/npm/hls.js@1.5.13/dist/hls.min.js'
        ).then(() => {

            if (
                !window.Hls ||
                !window.Hls.isSupported()
            ) {
                return;
            }


            const hls =
                new window.Hls();


            hls.loadSource(
                urls.hls
            );

            hls.attachMedia(
                video
            );

            hls.on(
                window.Hls.Events
                    .MANIFEST_PARSED,
                tryPlay
            );


            liveVideoCleanup =
                () => {

                    try {
                        hls.destroy();
                    } catch (e) {
                        // ignore
                    }
                };

        }).catch(() => {});
    }
}
