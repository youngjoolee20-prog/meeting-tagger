/* =========================================================
   store.js — 회의 상태 · 설정 저장
   의존성 없음. 전역 MT.Store / MT.Settings 로 노출.
   ========================================================= */
(function (global) {
  'use strict';

  var SPEAKERS = [];
  for (var i = 1; i <= 5; i++) SPEAKERS.push({ id: 'in' + i, grp: 'in', no: i });
  for (var j = 1; j <= 5; j++) SPEAKERS.push({ id: 'out' + j, grp: 'out', no: j });

  var GROUP_LABEL = { in: '사내', out: '사외' };
  var ROOM_PREFIX = 'mt.room.';
  var SETTINGS_KEY = 'mt.settings';
  var LAST_ROOM_KEY = 'mt.lastRoom';

  var state = null;
  var currentRoom = '';
  var listeners = [];
  var saveTimer = null;

  function nowMs() { return Date.now(); }

  function uid(prefix) {
    return (prefix || 'id') + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }

  function todayISO() {
    var d = new Date();
    var p = function (n) { return String(n).padStart(2, '0'); };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  }

  function speakerDef(id) {
    for (var k = 0; k < SPEAKERS.length; k++) if (SPEAKERS[k].id === id) return SPEAKERS[k];
    return null;
  }

  function baseLabel(id) {
    var s = speakerDef(id);
    return s ? GROUP_LABEL[s.grp] + ' ' + s.no : '알 수 없음';
  }

  function defaultSpeakers() {
    var o = {};
    SPEAKERS.forEach(function (s) { o[s.id] = { alias: '' }; });
    return o;
  }

  function makeRoomCode() {
    var chars = 'abcdefghjkmnpqrstuvwxyz23456789';
    var out = '';
    var buf = new Uint8Array(6);
    if (global.crypto && crypto.getRandomValues) crypto.getRandomValues(buf);
    else for (var b = 0; b < 6; b++) buf[b] = Math.floor(Math.random() * 256);
    for (var i = 0; i < 6; i++) out += chars[buf[i] % chars.length];
    return 'room-' + out;
  }

  function defaultState(room) {
    return {
      version: 1,
      room: room,
      meeting: {
        title: '',
        date: todayISO(),
        startedAt: null,
        endedAt: null,
        status: 'idle' // idle | live | ended
      },
      speakers: defaultSpeakers(),
      displayMode: 'both', // both | number | alias
      issues: {
        '1': { title: '', keywords: '' },
        '2': { title: '', keywords: '' }
      },
      utterances: [],
      current: null,
      updatedAt: nowMs(),
      updatedBy: 'runner'
    };
  }

  function clone(obj) { return JSON.parse(JSON.stringify(obj)); }

  function normalize(raw, room) {
    var base = defaultState(room);
    if (!raw || typeof raw !== 'object') return base;
    var s = Object.assign(base, raw);
    s.room = room;
    s.meeting = Object.assign(base.meeting, raw.meeting || {});
    s.speakers = Object.assign(defaultSpeakers(), raw.speakers || {});
    s.issues = {
      '1': Object.assign({ title: '', keywords: '' }, (raw.issues && raw.issues['1']) || {}),
      '2': Object.assign({ title: '', keywords: '' }, (raw.issues && raw.issues['2']) || {})
    };
    s.utterances = Array.isArray(raw.utterances) ? raw.utterances.filter(function (u) { return u && u.id; }) : [];
    s.displayMode = ['both', 'number', 'alias'].indexOf(raw.displayMode) >= 0 ? raw.displayMode : 'both';
    if (raw.current && raw.current.speakerId) s.current = raw.current; else s.current = null;
    return s;
  }

  function emit(kind) {
    listeners.slice().forEach(function (fn) {
      try { fn(state, kind || 'change'); } catch (e) { console.error(e); }
    });
  }

  function scheduleSave() {
    if (!state) return;
    state.updatedAt = nowMs();
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(function () {
      saveTimer = null;
      persist();
    }, 180);
  }

  function persist() {
    if (!state || !currentRoom) return;
    try {
      localStorage.setItem(ROOM_PREFIX + currentRoom, JSON.stringify(state));
      localStorage.setItem(LAST_ROOM_KEY, currentRoom);
    } catch (e) {
      console.warn('저장 실패', e);
    }
  }

  /* ---------------- Store API ---------------- */
  var Store = {
    SPEAKERS: SPEAKERS,
    GROUP_LABEL: GROUP_LABEL,
    makeRoomCode: makeRoomCode,
    todayISO: todayISO,
    uid: uid,

    init: function (room) {
      currentRoom = room;
      var raw = null;
      try { raw = JSON.parse(localStorage.getItem(ROOM_PREFIX + room) || 'null'); } catch (e) { raw = null; }
      state = normalize(raw, room);
      emit('init');
      return state;
    },

    get: function () { return state; },
    room: function () { return currentRoom; },
    baseLabel: baseLabel,
    speakerDef: speakerDef,

    label: function (id) {
      var s = state && state.speakers[id];
      var alias = s && s.alias ? s.alias.trim() : '';
      var base = baseLabel(id);
      var mode = (state && state.displayMode) || 'both';
      if (mode === 'number') return base;
      if (mode === 'alias') return alias || base;
      return alias ? base + ' · ' + alias : base;
    },

    shortLabel: function (id) {
      var s = state && state.speakers[id];
      var alias = s && s.alias ? s.alias.trim() : '';
      var base = baseLabel(id);
      if (alias && state.displayMode === 'alias') return alias;
      if (alias && state.displayMode === 'both') return base + ' · ' + alias;
      return base;
    },

    aliasOf: function (id) {
      var s = state && state.speakers[id];
      return s && s.alias ? s.alias.trim() : '';
    },

    subscribe: function (fn) {
      listeners.push(fn);
      return function () { listeners = listeners.filter(function (f) { return f !== fn; }); };
    },

    save: function (kind) { scheduleSave(); emit(kind || 'change'); },
    flush: function () { if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; } persist(); },

    /* --- 회의 --- */
    setMeeting: function (patch) {
      Object.assign(state.meeting, patch);
      Store.save('meeting');
    },
    startMeeting: function () {
      state.meeting.status = 'live';
      if (!state.meeting.startedAt) state.meeting.startedAt = nowMs();
      state.meeting.endedAt = null;
      if (!state.meeting.title) state.meeting.title = '회의 ' + new Date().toLocaleDateString('ko-KR');
      Store.save('meeting');
    },
    endMeeting: function () {
      Store.endUtterance();
      state.meeting.status = 'ended';
      state.meeting.endedAt = nowMs();
      Store.save('meeting');
    },

    /* --- 화자 --- */
    setAlias: function (id, alias) {
      if (!state.speakers[id]) state.speakers[id] = { alias: '' };
      state.speakers[id].alias = String(alias || '').trim();
      Store.save('names');
    },
    setDisplayMode: function (mode) {
      if (['both', 'number', 'alias'].indexOf(mode) < 0) return;
      state.displayMode = mode;
      Store.save('names');
    },

    /* --- 사안 --- */
    setIssue: function (no, field, value) {
      var key = String(no);
      if (!state.issues[key]) state.issues[key] = { title: '', keywords: '' };
      state.issues[key][field] = value;
      Store.save('issue');
    },

    /* --- 발언 --- */
    startUtterance: function (speakerId, initialText) {
      var t = nowMs();
      var u = {
        id: uid('u'),
        speakerId: speakerId,
        start: t,
        end: null,
        text: initialText || '',
        summary: '',
        issue: '',
        keyPoints: [],
        source: '',
        summaryStatus: 'idle', // idle | pending | done | failed
        createdAt: t
      };
      state.utterances.push(u);
      state.current = { speakerId: speakerId, utteranceId: u.id, start: t };
      Store.save('utterance');
      return u;
    },

    endUtterance: function () {
      var cur = state.current;
      if (!cur) return null;
      var u = null;
      for (var i = 0; i < state.utterances.length; i++) if (state.utterances[i].id === cur.utteranceId) u = state.utterances[i];
      state.current = null;
      if (!u) { Store.save('utterance'); return null; }
      u.end = nowMs();
      if (!String(u.text || '').trim()) {
        // 아무 말도 없이 끝난 구간은 기록에서 제거
        state.utterances = state.utterances.filter(function (x) { return x.id !== u.id; });
        Store.save('utterance');
        return null;
      }
      u.text = String(u.text).trim();
      u.duration = u.end - u.start;
      Store.save('utterance');
      return u;
    },

    cancelUtterance: function () {
      var cur = state.current;
      if (!cur) return;
      state.utterances = state.utterances.filter(function (x) { return x.id !== cur.utteranceId; });
      state.current = null;
      Store.save('utterance');
    },

    appendText: function (text) {
      var cur = state.current;
      if (!cur) return null;
      var u = null;
      for (var i = 0; i < state.utterances.length; i++) if (state.utterances[i].id === cur.utteranceId) u = state.utterances[i];
      if (!u) return null;
      var t = String(text || '').trim();
      if (!t) return u;
      u.text = (u.text ? u.text + ' ' : '') + t;
      Store.save('utterance');
      return u;
    },

    getUtterance: function (id) {
      for (var i = 0; i < state.utterances.length; i++) if (state.utterances[i].id === id) return state.utterances[i];
      return null;
    },

    updateUtterance: function (id, patch) {
      var u = Store.getUtterance(id);
      if (!u) return null;
      Object.assign(u, patch);
      Store.save('utterance');
      return u;
    },

    deleteUtterance: function (id) {
      state.utterances = state.utterances.filter(function (x) { return x.id !== id; });
      if (state.current && state.current.utteranceId === id) state.current = null;
      Store.save('utterance');
    },

    addUtterance: function (speakerId, text, opts) {
      var t = nowMs();
      var u = {
        id: uid('u'),
        speakerId: speakerId,
        start: t,
        end: t,
        text: String(text || ''),
        summary: '',
        issue: '',
        keyPoints: [],
        source: '',
        summaryStatus: 'idle',
        createdAt: t
      };
      Object.assign(u, opts || {});
      state.utterances.push(u);
      Store.save('utterance');
      return u;
    },

    /* --- 전체 --- */
    reset: function () {
      var room = currentRoom;
      state = defaultState(room);
      Store.save('reset');
    },

    replaceAll: function (next) {
      state = normalize(next, currentRoom);
      Store.save('replace');
    },

    applyRemote: function (payload) {
      if (!payload || !payload.room || payload.room !== currentRoom) return false;
      state = normalize(payload, currentRoom);
      state.updatedBy = 'remote';
      emit('remote');
      return true;
    },

    exportPayload: function () {
      var p = clone(state);
      p.updatedAt = nowMs();
      return p;
    },

    stats: function () {
      var res = { total: 0, byIssue: { '1': 0, '2': 0, both: 0, other: 0, none: 0 }, bySpeaker: {}, ms: 0 };
      state.utterances.forEach(function (u) {
        res.total++;
        var k = u.issue || 'none';
        if (['1', '2', 'both', 'other'].indexOf(k) < 0) k = 'none';
        res.byIssue[k]++;
        var dur = (u.end || nowMs()) - u.start;
        res.ms += Math.max(0, dur);
        res.bySpeaker[u.speakerId] = (res.bySpeaker[u.speakerId] || 0) + 1;
      });
      return res;
    }
  };

  /* ---------------- Settings ---------------- */
  var Settings = {
    defaults: function () {
      return {
        provider: 'openai',
        openaiModel: 'gpt-4o-mini',
        geminiModel: 'gemini-2.0-flash',
        openaiKey: '',
        geminiKey: '',
        firebaseUrl: '',
        theme: 'light'
      };
    },
    get: function () {
      var raw = {};
      try { raw = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}'); } catch (e) { raw = {}; }
      var s = Object.assign(Settings.defaults(), raw || {});
      if (s.provider !== 'gemini') s.provider = 'openai';
      return s;
    },
    set: function (patch) {
      var s = Object.assign(Settings.get(), patch || {});
      try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(s)); } catch (e) { console.warn(e); }
      return s;
    },
    keyFor: function (s) {
      s = s || Settings.get();
      return s.provider === 'gemini' ? (s.geminiKey || '') : (s.openaiKey || '');
    },
    modelFor: function (s) {
      s = s || Settings.get();
      return s.provider === 'gemini' ? (s.geminiModel || 'gemini-2.0-flash') : (s.openaiModel || 'gpt-4o-mini');
    },
    hasAI: function (s) { return !!Settings.keyFor(s).trim(); }
  };

  global.MT = global.MT || {};
  global.MT.Store = Store;
  global.MT.Settings = Settings;
  global.MT.STORAGE_PREFIX = ROOM_PREFIX;
  global.MT.LAST_ROOM_KEY = LAST_ROOM_KEY;
})(window);
