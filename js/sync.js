/* =========================================================
   sync.js — 진행자 ↔ 위원장 화면 실시간 동기화
   1) Firebase Realtime Database REST (PUT/GET) — 다른 기기
   2) BroadcastChannel + localStorage — 같은 기기/탭
   ========================================================= */
(function (global) {
  'use strict';

  var cfg = {
    role: 'runner',
    room: '',
    dbUrl: '',
    onRemote: null,
    onStatus: null
  };

  var channel = null;
  var pollTimer = null;
  var pubTimer = null;
  var inflight = false;
  var dirty = false;
  var lastQueued = null;
  var lastRemoteStr = '';
  var lastStatus = '';
  var started = false;

  function normalizeBase(url) {
    if (!url) return '';
    var u = String(url).trim().replace(/\/+$/, '');
    if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
    return u;
  }

  function endpoint() {
    var base = normalizeBase(cfg.dbUrl);
    if (!base) return '';
    return base + '/meetingTagger/' + encodeURIComponent(cfg.room) + '.json';
  }

  function localKey() { return 'mt.live.' + cfg.room; }

  function setStatus(status, detail) {
    if (status === lastStatus) return;
    lastStatus = status;
    if (typeof cfg.onStatus === 'function') {
      try { cfg.onStatus(status, detail || ''); } catch (e) { console.error(e); }
    }
  }

  function deliver(payload) {
    if (!payload || typeof payload !== 'object') return;
    var str = JSON.stringify(payload);
    if (str === lastRemoteStr) return;
    lastRemoteStr = str;
    if (typeof cfg.onRemote === 'function') {
      try { cfg.onRemote(payload); } catch (e) { console.error(e); }
    }
  }

  /* ---------- 로컬(같은 기기) ---------- */
  function writeLocal(payload) {
    try { localStorage.setItem(localKey(), JSON.stringify(payload)); } catch (e) { /* 용량 초과 등 */ }
    if (channel) {
      try { channel.postMessage({ type: 'state', room: cfg.room, payload: payload }); } catch (e) { /* closed */ }
    }
  }

  function readLocal() {
    try {
      var raw = localStorage.getItem(localKey());
      if (!raw) return null;
      return JSON.parse(raw);
    } catch (e) { return null; }
  }

  /* ---------- Firebase REST ---------- */
  async function putRemote(payload) {
    var url = endpoint();
    if (!url) { writeLocal(payload); setStatus('local'); return; }
    writeLocal(payload); // 같은 기기 폴백도 항상 갱신
    if (inflight) { dirty = true; lastQueued = payload; return; }
    inflight = true;
    try {
      var res = await fetch(url, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        cache: 'no-store'
      });
      if (!res.ok) {
        var body = '';
        try { body = await res.text(); } catch (e) { body = ''; }
        setStatus('error', 'HTTP ' + res.status + (body ? ' · ' + body.slice(0, 140) : ''));
      } else {
        setStatus('cloud');
      }
    } catch (e) {
      setStatus('error', e.message || '네트워크 오류');
    } finally {
      inflight = false;
      if (dirty && lastQueued) {
        dirty = false;
        var p = lastQueued;
        lastQueued = null;
        schedulePublish(p, 60);
      }
    }
  }

  async function fetchRemote() {
    var url = endpoint();
    if (!url) {
      // Firebase 미설정: 같은 기기 로컬 사본을 읽는다
      var local = readLocal();
      if (local) { setStatus('local'); deliver(local); }
      else setStatus('waiting');
      return;
    }
    try {
      var res = await fetch(url + '?ts=' + Date.now(), { cache: 'no-store' });
      if (res.status === 404) { setStatus('waiting'); return; }
      if (!res.ok) { setStatus('error', 'HTTP ' + res.status); return; }
      var body = await res.text();
      if (!body || body === 'null') { setStatus('waiting'); return; }
      var data = JSON.parse(body);
      setStatus('cloud');
      deliver(data);
    } catch (e) {
      setStatus('error', e.message || '네트워크 오류');
    }
  }

  /* ---------- 발행 스케줄 ---------- */
  function schedulePublish(payload, wait) {
    lastQueued = payload;
    if (pubTimer) return;
    pubTimer = setTimeout(function () {
      pubTimer = null;
      var p = lastQueued;
      lastQueued = null;
      if (p) putRemote(p);
    }, typeof wait === 'number' ? wait : 500);
  }

  var Sync = {
    configure: function (opts) {
      Sync.stop();
      cfg.role = opts.role || 'runner';
      cfg.room = opts.room || '';
      cfg.dbUrl = normalizeBase(opts.dbUrl || '');
      cfg.onRemote = opts.onRemote || null;
      cfg.onStatus = opts.onStatus || null;
      lastRemoteStr = '';
      lastStatus = '';
      if (opts.dbUrl) lastStatus = '';
      return cfg;
    },

    start: function () {
      if (started) Sync.stop();
      started = true;
      if (cfg.role === 'runner') {
        setStatus(endpoint() ? 'cloud' : 'local');
      }
      // 같은 기기 채널
      if ('BroadcastChannel' in global) {
        try {
          channel = new BroadcastChannel('mt-' + cfg.room);
          channel.onmessage = function (ev) {
            var d = ev && ev.data;
            if (!d || d.type !== 'state' || d.room !== cfg.room) return;
            if (cfg.role === 'viewer') deliver(d.payload);
          };
        } catch (e) { channel = null; }
      }
      // 다른 탭의 localStorage 변경
      global.addEventListener('storage', onStorage);

      if (cfg.role === 'viewer') {
        fetchRemote();
        pollTimer = setInterval(fetchRemote, endpoint() ? 2500 : 3000);
      }
    },

    stop: function () {
      started = false;
      if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
      if (pubTimer) { clearTimeout(pubTimer); pubTimer = null; }
      if (channel) { try { channel.close(); } catch (e) { } channel = null; }
      global.removeEventListener('storage', onStorage);
      lastQueued = null;
    },

    publish: function (payload) { schedulePublish(payload); },

    publishNow: function (payload) {
      if (pubTimer) { clearTimeout(pubTimer); pubTimer = null; }
      lastQueued = null;
      if (!endpoint()) { writeLocal(payload); return Promise.resolve(); }
      return putRemote(payload);
    },

    /** 진행자: 공유 데이터 비우기 */
    clearRemote: async function () {
      try { localStorage.removeItem(localKey()); } catch (e) { }
      var url = endpoint();
      if (!url) return { ok: true, local: true };
      var res = await fetch(url, { method: 'DELETE' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return { ok: true };
    },

    status: function () { return lastStatus; },
    isCloud: function () { return !!endpoint(); },
    dbUrl: function () { return normalizeBase(cfg.dbUrl); }
  };

  function onStorage(ev) {
    if (ev.key !== localKey() || !ev.newValue) return;
    if (cfg.role !== 'viewer') return;
    try { deliver(JSON.parse(ev.newValue)); } catch (e) { }
  }

  // 페이지를 떠날 때 마지막 상태를 밀어 넣는다
  global.addEventListener('pagehide', function () {
    if (cfg.role === 'runner' && lastQueued && endpoint()) {
      try {
        fetch(endpoint(), {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(lastQueued),
          keepalive: true
        });
      } catch (e) { }
    }
  });

  global.MT = global.MT || {};
  global.MT.Sync = Sync;
  global.MT.normalizeDbUrl = normalizeBase;
})(window);
