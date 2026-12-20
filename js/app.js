/* =========================================================
   app.js — 화면·음성인식·녹음·AI·공유 연결
   ========================================================= */
(function (global) {
  'use strict';

  var Store = global.MT.Store;
  var Settings = global.MT.Settings;
  var AI = global.MT.AI;
  var Sync = global.MT.Sync;

  /* ---------------- 유틸 ---------------- */
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function pad(n) { return String(n).padStart(2, '0'); }
  function fmtHM(ts) {
    if (!ts) return '--:--';
    var d = new Date(ts);
    return pad(d.getHours()) + ':' + pad(d.getMinutes());
  }
  function fmtHMS(ts) {
    if (!ts) return '--:--:--';
    var d = new Date(ts);
    return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
  }
  function fmtDur(ms) {
    ms = Math.max(0, ms || 0);
    var s = Math.round(ms / 1000);
    var m = Math.floor(s / 60);
    if (m >= 60) return Math.floor(m / 60) + '시간 ' + (m % 60) + '분';
    if (m > 0) return m + '분 ' + (s % 60) + '초';
    return s + '초';
  }
  function fmtTimer(ms) {
    ms = Math.max(0, ms || 0);
    var s = Math.floor(ms / 1000);
    return pad(Math.floor(s / 60)) + ':' + pad(s % 60);
  }
  function fmtDate(iso) {
    if (!iso) return '';
    var p = iso.split('-');
    if (p.length === 3) return p[0] + '. ' + Number(p[1]) + '. ' + Number(p[2]) + '.';
    return iso;
  }
  function debounce(fn, wait) {
    var t = null;
    return function () {
      var args = arguments;
      clearTimeout(t);
      t = setTimeout(function () { fn.apply(null, args); }, wait);
    };
  }

  var toastBox = null;
  function toast(msg, kind, ms) {
    if (!toastBox) toastBox = $('#toasts');
    var el = document.createElement('div');
    el.className = 'toast' + (kind ? ' ' + kind : '');
    el.textContent = msg;
    toastBox.appendChild(el);
    setTimeout(function () {
      el.style.transition = 'opacity .2s';
      el.style.opacity = '0';
      setTimeout(function () { el.remove(); }, 220);
    }, ms || 2800);
  }

  function downloadBlob(blob, filename) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(url); a.remove(); }, 1500);
  }

  /* ---------------- 모드 · 방 ---------------- */
  var params = new URLSearchParams(location.search);
  var MODE = params.get('mode') === 'view' ? 'viewer' : 'runner';
  var urlRoom = sanitizeRoom(params.get('room'));
  var urlDb = params.get('db') || '';

  function sanitizeRoom(v) {
    if (!v) return '';
    var s = String(v).trim().toLowerCase().replace(/[^a-z0-9\-_]/g, '');
    return s.slice(0, 40);
  }

  function pickRoom() {
    if (urlRoom) return urlRoom;
    if (MODE === 'viewer') return 'room-demo';
    var last = '';
    try { last = sanitizeRoom(localStorage.getItem(global.MT.LAST_ROOM_KEY) || ''); } catch (e) { }
    return last || Store.makeRoomCode();
  }

  var ROOM = pickRoom();

  if (MODE === 'runner') {
    // 새로 만든 방이면 주소창에 반영해 새로고침·공유에 대비
    try {
      if (!urlRoom) {
        var u = new URL(location.href);
        u.searchParams.set('room', ROOM);
        history.replaceState(null, '', u.toString());
      }
    } catch (e) { }
  }

  /* ---------------- UI 상태 ---------------- */
  var ui = {
    screen: MODE === 'viewer' ? 'board' : 'runner',
    issue: 'all',
    view: 'list',
    interim: '',
    pendingText: '',
    lastSpeaker: null,
    editingId: null,
    confirmResolve: null,
    demoToken: 0
  };

  var rec = { mr: null, stream: null, chunks: [], mime: '', url: null, blob: null, ext: 'webm', startedAt: 0 };
  var wakeLock = null;
  var stt = { rec: null, wanted: false, timer: null, supported: !!(global.SpeechRecognition || global.webkitSpeechRecognition), errors: 0 };
  var aiQueue = Promise.resolve();
  var renderQueued = false;
  var switchGuardUntil = 0;

  /* ---------------- 부팅 ---------------- */
  function boot() {
    document.body.dataset.mode = MODE;
    $('#app').dataset.mode = MODE;
    applyModeUI();
    applyTheme(Settings.get().theme);

    Store.init(ROOM);
    Store.subscribe(onStoreChange);

    bindEvents();
    buildSpeakerGrid();
    buildNameRows();
    populateSpeakerSelect();
    syncInputsFromState();
    renderAll();
    initSync();
    initSTT();
    updateEngineStatus();

    setInterval(tick, 500);
    tick();

    if (MODE === 'runner' && Store.get().current) {
      // 새로고침으로 녹음·음성인식이 끊긴 경우: 진행 중이던 발언을 매듭짓는다
      var interrupted = Store.endUtterance();
      if (interrupted) analyze(interrupted);
      renderAll();
    }

    if (MODE === 'runner' && Store.get().meeting.status === 'live') {
      toast('진행 중이던 회의를 이어서 엽니다. 녹음·음성인식은 다시 시작해 주세요.', null, 5000);
    }
  }

  async function requestWakeLock() {
    try {
      if ('wakeLock' in navigator && document.visibilityState === 'visible') {
        wakeLock = await navigator.wakeLock.request('screen');
      }
    } catch (e) { /* 배터리 부족 등 — 무시 */ }
  }

  function releaseWakeLock() {
    if (wakeLock) {
      try { wakeLock.release(); } catch (e) { }
      wakeLock = null;
    }
  }

  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible' && MODE === 'runner' && Store.get() && Store.get().meeting.status === 'live') {
      requestWakeLock();
    }
  });

  function applyModeUI() {
    document.body.dataset.mode = MODE;
    $('#runnerScreen').classList.toggle('hidden', MODE !== 'runner');
    $('#boardScreen').classList.toggle('hidden', MODE !== 'viewer' && ui.screen !== 'board');
    $('#modeChip').textContent = MODE === 'viewer' ? '위원장 화면' : '진행자';
    $('#roomChip').textContent = ROOM;
    $$('.runner-only').forEach(function (el) { el.classList.toggle('hidden', MODE !== 'runner'); });
    if (MODE === 'viewer') {
      $('#topTitle').textContent = '회의 결과 · 위원장 화면';
      $('#viewerHint').classList.remove('hidden');
      $('#viewerHint').textContent = '위원장님 화면입니다 · 진행자가 발언을 태깅하면 실시간으로 갱신됩니다';
      setTimeout(function () { $('#viewerHint').classList.add('hidden'); }, 6000);
    }
    applyScreen();
  }

  function applyScreen() {
    var board = ui.screen === 'board' || MODE === 'viewer';
    $('#runnerScreen').classList.toggle('hidden', board || MODE === 'viewer');
    $('#boardScreen').classList.toggle('hidden', !board);
    $('#app').dataset.screen = board ? 'board' : 'runner';
    window.scrollTo({ top: 0, behavior: 'instant' in window ? 'instant' : 'auto' });
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme === 'dark' ? 'dark' : 'light');
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', theme === 'dark' ? '#0b1220' : '#f4f6fa');
  }

  /* ---------------- 동기화 ---------------- */
  function initSync() {
    var s = Settings.get();
    var dbUrl = MODE === 'viewer' ? (urlDb || s.firebaseUrl) : s.firebaseUrl;
    Sync.configure({
      role: MODE,
      room: ROOM,
      dbUrl: dbUrl,
      onRemote: onRemoteState,
      onStatus: onSyncStatus
    });
    Sync.start();
    updateConnBadge(Sync.status());
  }

  function onRemoteState(payload) {
    if (MODE !== 'viewer') return;
    var changed = Store.applyRemote(payload);
    if (!changed) return;
    syncInputsFromState();
    renderAll();
    updateBoardMeta();
  }

  function onSyncStatus(status, detail) {
    updateConnBadge(status, detail);
  }

  function updateConnBadge(status, detail) {
    var badge = $('#connBadge');
    var text = $('#connText');
    badge.classList.remove('badge-live', 'badge-warn', 'badge-muted', 'badge-rec');
    if (MODE === 'runner') {
      if (status === 'cloud') {
        badge.classList.remove('hidden');
        badge.classList.add('badge-live');
        text.textContent = '실시간 연결';
        badge.title = '위원장님 화면과 Firebase로 동기화 중';
      } else if (status === 'error') {
        badge.classList.remove('hidden');
        badge.classList.add('badge-warn');
        text.textContent = '연결 오류';
        badge.title = detail || '';
      } else if (status === 'local') {
        badge.classList.remove('hidden');
        badge.classList.add('badge-muted');
        text.textContent = '기기 내 동기화';
        badge.title = 'Firebase 주소를 넣으면 다른 기기와 실시간 공유됩니다';
      } else {
        badge.classList.add('hidden');
      }
      return;
    }
    // viewer
    badge.classList.remove('hidden');
    if (status === 'cloud') {
      badge.classList.add('badge-live');
      text.textContent = '실시간 연결';
      badge.title = '진행자 화면의 발언을 받고 있습니다';
    } else if (status === 'error') {
      badge.classList.add('badge-warn');
      text.textContent = '연결 오류';
      badge.title = detail || '';
    } else if (status === 'local') {
      badge.classList.add('badge-muted');
      text.textContent = '기기 내 동기화';
    } else {
      badge.classList.add('badge-warn');
      text.textContent = '진행자 대기 중';
      badge.title = '진행자가 회의를 시작하면 자동으로 표시됩니다';
    }
  }

  function onStoreChange(state, kind) {
    if (kind === 'remote') return;
    if (MODE === 'runner') {
      Sync.publish(Store.exportPayload());
    }
    scheduleRender();
  }

  function scheduleRender() {
    if (renderQueued) return;
    renderQueued = true;
    requestAnimationFrame(function () {
      renderQueued = false;
      renderAll();
    });
  }

  /* ---------------- 렌더 ---------------- */
  function renderAll() {
    var st = Store.get();
    renderHeader(st);
    if (MODE === 'runner') {
      renderSpeakers(st);
      renderNow(st);
      renderFeed(st);
      renderAIState();
    } else {
      renderViewerHeader(st);
    }
    if (ui.screen === 'board' || MODE === 'viewer') renderBoard(st);
  }

  function renderHeader(st) {
    var title = (st.meeting.title || '').trim();
    $('#topTitle').textContent = title || '회의 실시간 태깅·요약';
    $('#roomChip').textContent = ROOM;
    if (document.activeElement !== $('#meetingTitle')) $('#meetingTitle').value = title;
    document.title = (title ? title + ' · ' : '') + (MODE === 'viewer' ? '위원장 화면' : '회의 태깅');
    $('#recBadge').classList.toggle('hidden', !(rec.mr && rec.mr.state === 'recording'));
  }

  function renderViewerHeader(st) {
    var title = (st.meeting.title || '').trim();
    $('#topTitle').textContent = title || '위원장 화면';
    $('#roomChip').textContent = ROOM;
    document.title = (title ? title + ' · ' : '') + '위원장 화면';
  }

  function renderAIState() {
    var on = AI.hasKey(Settings.get());
    $('#aiBadge').classList.toggle('hidden', on);
  }

  function updateEngineStatus() {
    if (!global.isSecureContext && location.protocol !== 'file:') {
      $('#micStatus').textContent = '마이크: HTTPS 또는 localhost에서만 사용할 수 있습니다';
    } else if (!global.MediaRecorder || !navigator.mediaDevices) {
      $('#micStatus').textContent = '마이크: 이 브라우저는 녹음을 지원하지 않습니다';
    } else if (!(rec.mr && rec.mr.state === 'recording')) {
      $('#micStatus').textContent = '마이크: 대기 (회의 시작 시 녹음) · 텍스트 입력 가능';
    }
    if (!stt.supported) {
      $('#sttStatus').textContent = '음성인식: 이 브라우저 미지원 — 텍스트 직접 입력을 사용하세요';
    }
  }

  var GRID_ORDER = ['in1', 'out1', 'in2', 'out2', 'in3', 'out3', 'in4', 'out4', 'in5', 'out5'];

  function buildSpeakerGrid() {
    var grid = $('#speakerGrid');
    grid.innerHTML = '';
    GRID_ORDER.forEach(function (id) {
      var def = Store.speakerDef(id);
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'spk spk-' + def.grp;
      b.dataset.speaker = id;
      b.innerHTML = '<span class="spk-base"></span><span class="spk-alias"></span><span class="spk-elapsed"></span>';
      grid.appendChild(b);
    });
  }

  function renderSpeakers(st) {
    var now = Date.now();
    GRID_ORDER.forEach(function (id) {
      var b = $('.spk[data-speaker="' + id + '"]');
      if (!b) return;
      var alias = Store.aliasOf(id);
      var mode = st.displayMode;
      b.querySelector('.spk-base').textContent = mode === 'alias' && alias ? alias : Store.baseLabel(id);
      var aliasEl = b.querySelector('.spk-alias');
      var showAlias = alias && mode !== 'number' && mode !== 'alias';
      aliasEl.textContent = showAlias ? alias : '';
      aliasEl.style.display = showAlias ? '' : 'none';
      var active = st.current && st.current.speakerId === id;
      b.classList.toggle('active', !!active);
      var hasText = st.utterances.some(function (u) { return u.speakerId === id; });
      b.classList.toggle('has-text', hasText);
      var t = b.querySelector('.spk-elapsed');
      t.textContent = active ? fmtTimer(now - st.current.start) : '';
      b.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  }

  function renderNow(st) {
    var cur = st.current;
    var card = $('#nowCard');
    card.classList.toggle('live', !!cur);
    if (cur) {
      $('#nowSpeaker').textContent = Store.label(cur.speakerId);
      var alias = Store.aliasOf(cur.speakerId);
      var showAlias = alias && st.displayMode === 'both';
      $('#nowAlias').textContent = showAlias ? alias : '';
      $('#nowAlias').style.display = showAlias ? '' : 'none';
      $('#nowTimer').textContent = fmtTimer(Date.now() - cur.start);
    } else {
      $('#nowSpeaker').textContent = '대기 중';
      $('#nowAlias').textContent = '';
      $('#nowTimer').textContent = '00:00';
    }
    renderLiveText(st);
  }

  function renderLiveText(st) {
    var box = $('#liveText');
    var cur = st.current;
    var u = cur ? Store.getUtterance(cur.utteranceId) : null;
    var text = u && u.text ? u.text : '';
    if (cur) {
      var html = '';
      if (text) html += esc(text);
      if (ui.interim) html += (html ? ' ' : '') + '<span class="interim">' + esc(ui.interim) + '</span>';
      if (!html) html = '<span class="muted">듣는 중… 말씀하시면 여기에 기록됩니다.</span>';
      box.innerHTML = html;
      box.scrollTop = box.scrollHeight;
    } else if (ui.pendingText.trim()) {
      box.innerHTML = '<span class="pending">' + esc(ui.pendingText) + '</span><br><span class="muted small">화자를 선택하면 이 내용이 그 발언에 붙습니다.</span>';
    } else {
      box.innerHTML = '<span class="muted">화자 버튼을 누르면 발언 기록이 시작됩니다.</span>';
    }
  }

  function issueBadge(issue) {
    if (issue === '1') return '<span class="issue-chip i1">사안 1</span>';
    if (issue === '2') return '<span class="issue-chip i2">사안 2</span>';
    if (issue === 'both') return '<span class="issue-chip iboth">사안 1·2</span>';
    if (issue === 'other') return '<span class="issue-chip iot">기타</span>';
    return '';
  }

  function summaryHtml(u) {
    if (u.summaryStatus === 'pending') return '<span class="utt-pending">요약 중…</span>';
    var s = (u.summary || '').trim();
    if (!s) return '<span class="utt-pending">' + esc(AI.clip(u.text || '', 80)) + '</span>';
    return s.split('\n').map(function (line) { return '<span class="line">' + esc(line) + '</span>'; }).join('');
  }

  function visibleUtterances(st) {
    return st.utterances.filter(function (u) { return String(u.text || '').trim().length > 0; });
  }

  function renderFeed(st) {
    var feed = $('#feed');
    var shown = visibleUtterances(st);
    $('#uttCount').textContent = shown.length + '건';
    if (!shown.length) {
      feed.innerHTML = '<div class="feed-empty">아직 기록된 발언이 없습니다.<br>화자 버튼을 누르고 말씀하세요.</div>';
      return;
    }
    var list = shown.slice().sort(function (a, b) { return b.start - a.start; }).slice(0, 40);
    feed.innerHTML = list.map(function (u) {
      var def = Store.speakerDef(u.speakerId) || { grp: 'in' };
      var alias = Store.aliasOf(u.speakerId);
      var who = Store.shortLabel(u.speakerId);
      var src = u.source === 'local' ? '<span class="utt-src">간이 요약</span>' : (u.source === 'ai' ? '<span class="utt-src">AI</span>' : '');
      return '' +
        '<article class="utt" data-utt="' + esc(u.id) + '" tabindex="0" role="button" aria-label="발언 수정">' +
        '<div class="utt-head">' +
        '<span class="spk-tag ' + def.grp + '">' + esc(who) + '</span>' +
        (alias && st.displayMode === 'number' ? '' : '') +
        (u.issue ? issueBadge(u.issue) : (u.summaryStatus === 'pending' ? '<span class="issue-chip ipend">분류 중</span>' : '')) +
        '<span class="utt-time">' + fmtHM(u.start) + '</span>' +
        src +
        '</div>' +
        '<div class="utt-summary">' + summaryHtml(u) + '</div>' +
        '</article>';
    }).join('');
  }

  /* ---------------- 결과 보드 ---------------- */
  function issueTitle(no) {
    var st = Store.get();
    var t = ((st.issues[String(no)] || {}).title || '').trim();
    return t || ('사안 ' + no);
  }

  function matchIssue(u, issue) {
    if (issue === 'all') return true;
    if (u.issue === issue) return true;
    if (u.issue === 'both') return true;
    return false;
  }

  function renderBoard(st) {
    $('#boardTitle').textContent = (st.meeting.title || '').trim() || '회의 결과';
    updateBoardMeta();
    renderBoardControls();
    var body = $('#boardBody');
    var utts = visibleUtterances(st).sort(function (a, b) { return a.start - b.start; });
    if (!utts.length) {
      body.innerHTML = emptyBoardHtml();
      return;
    }
    if (ui.view === 'table') body.innerHTML = tableHtml(st, utts);
    else body.innerHTML = listHtml(st, utts);
  }

  function updateBoardMeta() {
    var st = Store.get();
    var utts = visibleUtterances(st);
    if (!utts.length) {
      $('#boardSub').innerHTML = '<span>' + esc(fmtDate(st.meeting.date)) + '</span><span>발언 0건</span>';
      $('#nowStrip').classList.add('hidden');
      $('#boardUpdated').textContent = '';
      return;
    }
    var first = Math.min.apply(null, utts.map(function (u) { return u.start; }));
    var last = Math.max.apply(null, utts.map(function (u) { return u.end || u.start; }));
    var total = 0;
    utts.forEach(function (u) { total += Math.max(0, (u.end || u.start) - u.start); });
    var status = st.meeting.status === 'live' ? '진행 중' : (st.meeting.status === 'ended' ? '종료' : '기록');
    $('#boardSub').innerHTML =
      '<span>' + esc(fmtDate(st.meeting.date)) + '</span>' +
      '<span>' + esc(fmtHM(first)) + '~' + esc(fmtHM(last)) + '</span>' +
      '<span>발언 ' + utts.length + '건' + (total > 500 ? ' · ' + fmtDur(total) : '') + '</span>' +
      '<span>' + esc(status) + '</span>';

    var strip = $('#nowStrip');
    if (st.current) {
      strip.classList.remove('hidden');
      strip.innerHTML = '<span class="dot"></span> 현재 발언 <b>' + esc(Store.label(st.current.speakerId)) + '</b> <span class="t">' + fmtTimer(Date.now() - st.current.start) + '</span>';
    } else {
      strip.classList.add('hidden');
    }
    $('#boardUpdated').textContent = '마지막 갱신 ' + fmtHMS(st.updatedAt || Date.now());
  }

  function renderBoardControls() {
    $$('#issueTabs button').forEach(function (b) {
      var active = b.dataset.issue === ui.issue;
      b.classList.toggle('active', active);
      b.setAttribute('aria-selected', active ? 'true' : 'false');
      if (b.dataset.issue === '1' || b.dataset.issue === '2') {
        var no = b.dataset.issue;
        var t = ((Store.get().issues[no] || {}).title || '').trim();
        var short = t && t.length > 12 ? t.slice(0, 12) + '…' : t;
        b.innerHTML = '<span class="tab-base">사안 ' + no + '</span>' +
          '<span class="tab-full">사안 ' + no + (short ? ' · ' + esc(short) : '') + '</span>';
      }
    });
    $$('#viewToggle button').forEach(function (b) {
      var active = b.dataset.view === ui.view;
      b.classList.toggle('active', active);
      b.setAttribute('aria-selected', active ? 'true' : 'false');
    });
  }

  function emptyBoardHtml() {
    if (MODE === 'viewer') {
      return '<div class="board-empty"><strong>아직 받은 회의 내용이 없습니다</strong>' +
        '진행자가 회의를 시작하고 발언을 태깅하면 이 화면에 바로 나타납니다.<br><br>' +
        '<button class="btn" type="button" data-action="demo-view">샘플 화면으로 미리 보기</button></div>';
    }
    return '<div class="board-empty"><strong>아직 기록된 발언이 없습니다</strong>' +
      '진행 화면에서 화자 버튼을 눌러 발언을 기록하세요.<br><br>' +
      '<button class="btn" type="button" data-action="go-runner">진행 화면으로</button></div>';
  }

  function listHtml(st, all) {
    var utts = ui.issue === 'all' ? all : all.filter(function (u) { return matchIssue(u, ui.issue); });
    if (!utts.length) {
      return '<div class="board-empty"><strong>' + esc(ui.issue === 'all' ? '기록된 발언이 없습니다' : issueTitle(ui.issue) + '에 해당하는 발언이 없습니다') + '</strong>' +
        (ui.issue === 'all' ? '' : '다른 사안 탭을 눌러 보세요.') + '</div>';
    }
    var cards = utts.map(function (u) { return listCardHtml(st, u); }).join('');
    if (ui.issue === 'all') {
      return '<div class="utt-cards">' + cards + '</div>';
    }
    return '<section class="issue-group">' +
      '<h3><span class="tag tag-' + (ui.issue === '1' ? '1' : '2') + '">사안 ' + ui.issue + '</span>' + esc(issueTitle(ui.issue)) +
      ' <span class="count">' + utts.length + '건</span></h3>' +
      '<div class="utt-cards">' + cards + '</div></section>';
  }

  function primaryLabel(id, st) {
    var alias = Store.aliasOf(id);
    if (st.displayMode === 'alias' && alias) return alias;
    return Store.baseLabel(id);
  }

  function listCardHtml(st, u) {
    var def = Store.speakerDef(u.speakerId) || { grp: 'in' };
    var alias = Store.aliasOf(u.speakerId);
    var showAlias = alias && st.displayMode === 'both';
    var cls = u.issue === '1' ? 'i1' : u.issue === '2' ? 'i2' : u.issue === 'both' ? 'iboth' : 'iot';
    var dur = (u.end && u.end > u.start) ? fmtDur(u.end - u.start) : '수동 입력';
    var src = u.source === 'local' ? '<span class="utt-src">간이 요약</span>' : '';
    var sum = (u.summary || '').trim();
    var summary = u.summaryStatus === 'pending'
      ? '<p class="utt-pending">요약 중…</p>'
      : (sum ? sum.split('\n').map(function (l) { return '<p>' + esc(l) + '</p>'; }).join('') : '<p>' + esc(AI.clip(u.text, 140)) + '</p>');
    return '' +
      '<article class="utt-card ' + cls + '" data-utt="' + esc(u.id) + '">' +
      '<header>' +
      '<span class="spk-tag ' + def.grp + '">' + esc(primaryLabel(u.speakerId, st)) + '</span>' +
      (showAlias ? '<span class="alias">' + esc(alias) + '</span>' : '') +
      (u.issue ? issueBadge(u.issue) : '') +
      '<span class="meta"><span>' + fmtHM(u.start) + '</span><span>' + dur + '</span>' + src + '</span>' +
      '</header>' +
      '<div class="summary">' + summary + '</div>' +
      '<details><summary>원문 보기</summary><div class="raw">' + esc(u.text || '') + '</div></details>' +
      '</article>';
  }

  function tableHtml(st, all) {
    var issues = ui.issue === 'all'
      ? ['1', '2'].concat(hasIssue(all, 'other') ? ['other'] : [])
      : [ui.issue];
    var head = '<thead><tr><th class="who">위원</th>' +
      issues.map(function (k) {
        return '<th class="col-' + (k === '1' ? '1' : k === '2' ? '2' : 'other') + '">' +
          (k === 'other' ? '기타' : esc(issueTitle(k))) + '</th>';
      }).join('') + '</tr></thead>';

    var rows = [];
    ['in', 'out'].forEach(function (grp) {
      rows.push('<tr class="grp-row"><td colspan="' + (issues.length + 1) + '">' + (grp === 'in' ? '사내 위원' : '사외 위원') + '</td></tr>');
      Store.SPEAKERS.filter(function (s) { return s.grp === grp; }).forEach(function (s) {
        var alias = Store.aliasOf(s.id);
        var showAlias = alias && st.displayMode !== 'number';
        var mine = all.filter(function (u) { return u.speakerId === s.id; });
        var dur = mine.reduce(function (a, u) { return a + Math.max(0, (u.end || u.start) - u.start); }, 0);
        var who = '<td class="who who-' + s.grp + '"><div class="who-line"><span class="who-base">' + esc(primaryLabel(s.id, st)) + '</span>' +
          (showAlias ? '<span class="who-alias">' + esc(alias) + '</span>' : '') +
          '<span class="who-alias">' + (mine.length ? mine.length + '건 · ' + fmtDur(dur) : '발언 없음') + '</span></div></td>';
        var cells = issues.map(function (k) { return '<td>' + cellHtml(st, mine, k) + '</td>'; }).join('');
        rows.push('<tr>' + who + cells + '</tr>');
      });
    });

    return '<div class="scroll-hint">좌우로 넘기면 모든 열을 볼 수 있습니다.</div>' +
      '<div class="table-wrap"><table class="board-table">' + head + '<tbody>' + rows.join('') + '</tbody></table></div>';
  }

  function hasIssue(all, key) {
    return all.some(function (u) { return u.issue === key; });
  }

  function cellHtml(st, mine, issueKey) {
    var list = mine.filter(function (u) {
      if (issueKey === 'other') return u.issue === 'other' || !u.issue;
      return u.issue === issueKey || u.issue === 'both';
    });
    if (!list.length) return '<span class="cell-empty">—</span>';
    return '<ul class="cell-list">' + list.map(function (u) {
      var s = (u.summary || '').trim();
      if (u.summaryStatus === 'pending') s = '요약 중…';
      if (!s) s = AI.clip(u.text, 90);
      var lines = s.split('\n').map(function (l) { return esc(l); }).join('<br>');
      var mark = u.issue === 'both' ? '<span class="small muted"> (공통)</span>' : '';
      return '<li><span class="cell-time">' + fmtHM(u.start) + '</span><span class="cell-sum' + (u.summary ? '' : ' raw') + '">' + lines + mark + '</span></li>';
    }).join('') + '</ul>';
  }

  /* ---------------- 입력 동기화 ---------------- */
  function syncInputsFromState() {
    var st = Store.get();
    if (document.activeElement !== $('#meetingTitle')) $('#meetingTitle').value = st.meeting.title || '';
    if (document.activeElement !== $('#issue1Title')) $('#issue1Title').value = st.issues['1'].title || '';
    if (document.activeElement !== $('#issue1Keywords')) $('#issue1Keywords').value = st.issues['1'].keywords || '';
    if (document.activeElement !== $('#issue2Title')) $('#issue2Title').value = st.issues['2'].title || '';
    if (document.activeElement !== $('#issue2Keywords')) $('#issue2Keywords').value = st.issues['2'].keywords || '';
  }

  /* ---------------- 음성인식 ---------------- */
  function initSTT() {
    if (!stt.supported) {
      $('#sttStatus').textContent = '음성인식: 이 브라우저 미지원 — 텍스트 직접 입력을 사용하세요';
      return;
    }
    var SR = global.SpeechRecognition || global.webkitSpeechRecognition;
    try {
      var r = new SR();
      r.lang = 'ko-KR';
      r.continuous = true;
      r.interimResults = true;
      r.maxAlternatives = 1;
      r.onresult = onSTTResult;
      r.onerror = onSTTError;
      r.onend = onSTTEnd;
      r.onstart = function () {
        stt.errors = 0;
        $('#sttStatus').textContent = '음성인식: 듣는 중 (ko-KR)';
      };
      stt.rec = r;
      $('#sttStatus').textContent = '음성인식: 준비됨 (ko-KR)';
    } catch (e) {
      stt.supported = false;
      $('#sttStatus').textContent = '음성인식: 시작 실패 — ' + e.message;
    }
  }

  function onSTTResult(ev) {
    var interim = '';
    var guarded = Date.now() < switchGuardUntil;
    for (var i = ev.resultIndex; i < ev.results.length; i++) {
      var res = ev.results[i];
      var txt = res[0] && res[0].transcript ? res[0].transcript : '';
      if (res.isFinal) {
        var t = txt.trim();
        if (t && !guarded) addSpokenText(t);
      } else if (!guarded) {
        interim += txt;
      }
    }
    ui.interim = interim.trim();
    renderLiveText(Store.get());
  }

  function addSpokenText(t) {
    var st = Store.get();
    if (st.current) {
      Store.appendText(t);
    } else {
      ui.pendingText = (ui.pendingText ? ui.pendingText + ' ' : '') + t;
      renderLiveText(st);
    }
  }

  function onSTTError(ev) {
    var code = ev.error || 'unknown';
    if (code === 'no-speech' || code === 'aborted') return;
    if (code === 'not-allowed' || code === 'service-not-allowed') {
      stt.wanted = false;
      stt.blocked = true;
      $('#sttStatus').textContent = '음성인식: 마이크 권한이 거부됨 — 주소창의 마이크 권한을 허용하세요';
      toast('마이크 권한이 거부되었습니다. 브라우저 주소창의 마이크 아이콘에서 허용해 주세요.', 'err', 6000);
      return;
    }
    if (code === 'network') {
      stt.errors++;
      $('#sttStatus').textContent = '음성인식: 네트워크 오류 — 잠시 후 다시 시도합니다';
      if (stt.errors === 1) toast('음성인식 네트워크 오류가 발생했습니다. Chrome에서는 인터넷 연결이 필요합니다.', 'err', 5000);
      return;
    }
    $('#sttStatus').textContent = '음성인식 오류: ' + code;
  }

  function onSTTEnd() {
    if (!stt.wanted) {
      $('#sttStatus').textContent = '음성인식: 멈춤';
      return;
    }
    // Chrome은 조용하면 스스로 끊는다 → 이어서 다시 시작
    if (stt.timer) clearTimeout(stt.timer);
    stt.timer = setTimeout(function () {
      if (!stt.wanted) return;
      try { stt.rec.start(); } catch (e) { /* 이미 시작됨 */ }
    }, 350);
  }

  function startListening(force) {
    if (!stt.supported || !stt.rec) {
      toast('이 브라우저는 음성인식을 지원하지 않습니다. 텍스트 직접 입력을 사용해 주세요.', 'err', 4500);
      return;
    }
    if (stt.blocked && !force) return;
    stt.blocked = false;
    stt.wanted = true;
    try { stt.rec.start(); } catch (e) { /* 이미 진행 중 */ }
  }

  function stopListening() {
    stt.wanted = false;
    if (stt.timer) { clearTimeout(stt.timer); stt.timer = null; }
    if (stt.rec) { try { stt.rec.abort(); } catch (e) { } }
    ui.interim = '';
  }

  /* ---------------- 녹음 ---------------- */
  function pickMime() {
    if (!global.MediaRecorder) return '';
    var cands = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4;codecs=mp4a.40.2', 'audio/mp4', 'audio/ogg;codecs=opus'];
    for (var i = 0; i < cands.length; i++) {
      try { if (MediaRecorder.isTypeSupported(cands[i])) return cands[i]; } catch (e) { }
    }
    return '';
  }

  async function startRecording() {
    if (rec.mr && rec.mr.state === 'recording') return true;
    if (rec.denied) return false;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      toast('이 브라우저에서는 녹음을 지원하지 않습니다. (HTTPS 또는 localhost에서 열어 주세요)', 'err', 5000);
      $('#micStatus').textContent = '마이크: 이 브라우저 미지원';
      return false;
    }
    try {
      $('#micStatus').textContent = '마이크: 권한 확인 중…';
      var stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      rec.stream = stream;
      rec.mime = pickMime();
      rec.chunks = [];
      rec.blob = null;
      if (rec.url) { URL.revokeObjectURL(rec.url); rec.url = null; }
      var mr = rec.mime ? new MediaRecorder(stream, { mimeType: rec.mime }) : new MediaRecorder(stream);
      rec.mr = mr;
      rec.ext = /mp4/.test(rec.mime || '') ? 'm4a' : (/ogg/.test(rec.mime || '') ? 'ogg' : 'webm');
      rec.startedAt = Date.now();
      mr.ondataavailable = function (ev) { if (ev.data && ev.data.size) rec.chunks.push(ev.data); };
      mr.onstop = function () {
        try {
          rec.blob = new Blob(rec.chunks, { type: rec.mime || 'audio/webm' });
          rec.url = URL.createObjectURL(rec.blob);
        } catch (e) { console.warn(e); }
        if (rec.stream) rec.stream.getTracks().forEach(function (t) { t.stop(); });
        rec.stream = null;
        $('#recBadge').classList.add('hidden');
        $('#downloadRecBtn').disabled = !rec.blob;
        $('#stopRecBtn').disabled = true;
        $('#micStatus').textContent = rec.blob ? '마이크: 녹음 완료 (' + fmtDur(rec.blob.size ? Date.now() - rec.startedAt : 0) + ')' : '마이크: 정지';
        toast('녹음이 저장되었습니다. [녹음 파일 저장]으로 내려받으세요.', 'ok', 4000);
      };
      mr.start(1000);
      $('#recBadge').classList.remove('hidden');
      $('#stopRecBtn').disabled = false;
      $('#downloadRecBtn').disabled = true;
      $('#micStatus').textContent = '마이크: 녹음 중 (' + (rec.ext === 'webm' ? 'webm' : rec.ext) + ')';
      return true;
    } catch (e) {
      if (e && (e.name === 'NotAllowedError' || e.name === 'SecurityError')) {
        rec.denied = true;
        $('#micStatus').textContent = '마이크: 권한이 거부됨 — 주소창의 마이크 권한을 허용해 주세요';
      } else if (e && e.name === 'NotFoundError') {
        rec.denied = true;
        $('#micStatus').textContent = '마이크: 장치를 찾을 수 없음 — 텍스트 직접 입력을 사용하세요';
      } else {
        $('#micStatus').textContent = '마이크: 사용할 수 없음 — ' + (e.message || e.name);
      }
      toast('마이크를 열 수 없습니다: ' + (e.name === 'NotAllowedError' ? '권한이 거부되었습니다. 주소창의 마이크 아이콘에서 허용해 주세요.' : e.message), 'err', 6000);
      return false;
    }
  }

  function stopRecording() {
    if (rec.mr && rec.mr.state !== 'inactive') {
      try { rec.mr.stop(); } catch (e) { }
    }
  }

  function downloadRecording() {
    if (!rec.blob) { toast('저장할 녹음이 없습니다. [회의 시작 + 녹음]을 먼저 눌러 주세요.'); return; }
    var d = new Date();
    var name = '회의녹음_' + ROOM + '_' + d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '_' + pad(d.getHours()) + pad(d.getMinutes()) + '.' + rec.ext;
    downloadBlob(rec.blob, name);
  }

  /* ---------------- 회의 제어 ---------------- */
  function ensureMeetingStarted() {
    var st = Store.get();
    if (st.meeting.status === 'idle') {
      Store.startMeeting();
      if (!(rec.mr && rec.mr.state === 'recording')) startRecording();
      if (!stt.wanted) startListening();
      requestWakeLock();
    } else if (st.meeting.status === 'ended') {
      Store.setMeeting({ status: 'live', endedAt: null });
      if (!(rec.mr && rec.mr.state === 'recording')) startRecording();
      if (!stt.wanted) startListening();
      requestWakeLock();
    }
  }

  function beginSpeaker(id) {
    if (MODE !== 'runner') return;
    var st = Store.get();
    ensureMeetingStarted();
    if (st.current && st.current.speakerId === id) {
      toast(Store.label(id) + ' 발언이 계속 기록 중입니다.');
      return;
    }
    var finished = Store.endUtterance();
    if (finished) analyze(finished);
    var pending = ui.pendingText.trim();
    ui.pendingText = '';
    ui.interim = '';
    switchGuardUntil = Date.now() + 400;
    Store.startUtterance(id, pending);
    ui.lastSpeaker = id;
    if (navigator.vibrate) { try { navigator.vibrate(12); } catch (e) { } }
    renderAll();
  }

  function endCurrent() {
    var st = Store.get();
    if (!st.current) { toast('진행 중인 발언이 없습니다.'); return; }
    var u = Store.endUtterance();
    ui.interim = '';
    switchGuardUntil = Date.now() + 400;
    if (u) analyze(u);
    renderAll();
  }

  /* ---------------- AI 분석 ---------------- */
  function applyLocal(u) {
    var loc = AI.local(u, Store.get());
    Store.updateUtterance(u.id, {
      issue: u.issue || loc.issue,
      summary: loc.summary,
      keyPoints: loc.keyPoints,
      source: 'local',
      summaryStatus: 'done'
    });
  }

  function analyze(u) {
    if (!u || !String(u.text || '').trim()) return;
    var s = Settings.get();
    if (!AI.hasKey(s)) { applyLocal(u); return; }
    Store.updateUtterance(u.id, { summaryStatus: 'pending' });
    aiQueue = aiQueue.then(function () { return runAI(u.id); }, function () { return runAI(u.id); });
  }

  async function runAI(id) {
    var u = Store.getUtterance(id);
    if (!u || !String(u.text || '').trim()) return;
    var s = Settings.get();
    if (!AI.hasKey(s)) { applyLocal(u); return; }
    try {
      var res = await AI.analyze(u, Store.get(), s);
      Store.updateUtterance(id, {
        issue: res.issue,
        summary: res.summary,
        keyPoints: res.keyPoints,
        source: 'ai',
        summaryStatus: 'done',
        aiModel: res.model,
        aiError: ''
      });
    } catch (err) {
      var loc = AI.local(u, Store.get());
      Store.updateUtterance(id, {
        issue: u.issue || loc.issue,
        summary: loc.summary,
        keyPoints: loc.keyPoints,
        source: 'local',
        summaryStatus: 'done',
        aiError: err.message || String(err)
      });
      toast('AI 요약 실패 — 간이 요약으로 대체했습니다. ' + (err.message || ''), 'err', 6000);
    }
  }

  function resummarizeAll() {
    var s = Settings.get();
    var utts = Store.get().utterances.filter(function (u) { return String(u.text || '').trim(); });
    if (!utts.length) { toast('요약할 발언이 없습니다.'); return; }
    if (!AI.hasKey(s)) { toast('설정에서 AI API 키를 먼저 입력해 주세요.', 'err', 4000); return; }
    toast(utts.length + '건을 다시 요약합니다. 잠시 기다려 주세요.');
    utts.forEach(function (u) { analyze(u); });
  }

  /* ---------------- 모달 ---------------- */
  function openModal(id) {
    var m = document.getElementById(id);
    if (!m) return;
    m.classList.remove('hidden');
    var first = m.querySelector('input, select, textarea, button');
    if (first && id !== 'confirmModal') setTimeout(function () { try { first.focus(); } catch (e) { } }, 30);
  }
  function closeModal(id) {
    var m = document.getElementById(id);
    if (m) m.classList.add('hidden');
    if (id === 'confirmModal' && ui.confirmResolve) { ui.confirmResolve(false); ui.confirmResolve = null; }
  }
  function confirmDialog(text, okLabel) {
    return new Promise(function (resolve) {
      $('#confirmText').textContent = text;
      $('#confirmOk').textContent = okLabel || '확인';
      ui.confirmResolve = resolve;
      openModal('confirmModal');
    });
  }

  function buildNameRows() {
    var examples = {
      in1: '예: 상생협력처장', in2: '예: 양수건설처장', in3: '예: 고리대외협력처장',
      in4: '예: 지역협력팀장', in5: '예: 예산담당',
      out1: '예: 협력사 대표', out2: '예: 주민협의체', out3: '예: 교육위원', out4: '예: 외부 전문가', out5: '예: 외부 전문가'
    };
    var grid = $('#nameGrid');
    grid.innerHTML = Store.SPEAKERS.map(function (s) {
      return '<label class="name-row"><span class="tag ' + (s.grp === 'in' ? 'tag-1' : 'tag-2') + '">' + Store.GROUP_LABEL[s.grp] + ' ' + s.no + '</span>' +
        '<input type="text" data-name="' + s.id + '" autocomplete="off" placeholder="' + (examples[s.id] || '') + '" /></label>';
    }).join('');
  }

  function openNames() {
    var st = Store.get();
    $$('#nameGrid input').forEach(function (inp) {
      inp.value = (st.speakers[inp.dataset.name] || {}).alias || '';
    });
    $$('input[name="dmode"]').forEach(function (r) { r.checked = r.value === st.displayMode; });
    openModal('namesModal');
  }

  function saveNames() {
    $$('#nameGrid input').forEach(function (inp) {
      Store.setAlias(inp.dataset.name, inp.value);
    });
    var sel = $('input[name="dmode"]:checked');
    if (sel) Store.setDisplayMode(sel.value);
    populateSpeakerSelect();
    closeModal('namesModal');
    toast('위원 이름을 저장했습니다.', 'ok');
  }

  function populateSpeakerSelect() {
    var sel = $('#manualSpeaker');
    if (!sel) return;
    var cur = sel.value;
    sel.innerHTML = Store.SPEAKERS.map(function (s) {
      return '<option value="' + s.id + '">' + esc(Store.label(s.id)) + '</option>';
    }).join('');
    if (cur) sel.value = cur;
  }

  function openManual(utt) {
    ui.editingId = utt ? utt.id : null;
    $('#manualTitle').textContent = utt ? '발언 수정' : '텍스트 직접 입력';
    $('#manualText').value = utt ? utt.text : '';
    $('#manualSpeaker').value = utt ? utt.speakerId : (Store.get().current ? Store.get().current.speakerId : (ui.lastSpeaker || 'in1'));
    $('#manualIssueWrap').classList.toggle('hidden', !utt);
    $('#manualIssue').value = utt ? (utt.issue || '') : '';
    $('#manualDeleteBtn').classList.toggle('hidden', !utt);
    $('#manualHint').textContent = utt
      ? '내용을 고치면 요약을 다시 만듭니다.'
      : (Store.get().current ? '지금 발언 중인 화자의 발언으로 기록됩니다.' : '새 발언으로 기록되고 AI 요약이 실행됩니다.');
    openModal('manualModal');
    setTimeout(function () { $('#manualText').focus(); }, 40);
  }

  function saveManual() {
    var text = $('#manualText').value.trim();
    var speaker = $('#manualSpeaker').value;
    if (!text) { toast('발언 내용을 입력해 주세요.'); return; }
    if (ui.editingId) {
      var u = Store.getUtterance(ui.editingId);
      if (!u) { closeModal('manualModal'); return; }
      Store.updateUtterance(u.id, { text: text, speakerId: speaker, issue: $('#manualIssue').value || u.issue, summaryStatus: 'pending' });
      closeModal('manualModal');
      analyze(u);
      toast('발언을 수정했습니다.', 'ok');
      return;
    }
    var created = Store.addUtterance(speaker, text, { start: Date.now(), end: Date.now(), summaryStatus: 'idle' });
    closeModal('manualModal');
    analyze(created);
    toast('발언을 추가했습니다.', 'ok');
  }

  function deleteManual() {
    if (!ui.editingId) return;
    var id = ui.editingId;
    Store.deleteUtterance(id);
    closeModal('manualModal');
    toast('발언을 삭제했습니다.');
  }

  /* ---------------- 공유 ---------------- */
  function buildShareLink() {
    var base = location.href.split('#')[0].split('?')[0];
    var db = Sync.dbUrl();
    var q = '?room=' + encodeURIComponent(ROOM) + '&mode=view' + (db ? '&db=' + encodeURIComponent(db) : '');
    return base + q;
  }

  async function copyText(text) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (e) { }
    try {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      var ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch (e) { return false; }
  }

  function openShare() {
    var link = buildShareLink();
    $('#shareLink').value = link;
    var notice = $('#shareNotice');
    if (Sync.isCloud()) {
      notice.className = 'notice';
      notice.innerHTML = 'Firebase로 연결됩니다. 위원장님 노트북에서 이 링크를 열면 실시간으로 갱신됩니다.';
    } else {
      notice.className = 'notice warnbox';
      notice.innerHTML = '<b>지금은 같은 기기에서만 동기화됩니다.</b> 다른 기기(위원장님 노트북)로 보내려면 설정에서 Firebase Realtime Database 주소를 입력하고 저장하세요.';
    }
    openModal('shareModal');
  }

  /* ---------------- 데모 ---------------- */
  function resetState() {
    Store.reset();
    ui.lastSpeaker = null;
    ui.interim = '';
    ui.pendingText = '';
    syncInputsFromState();
    renderAll();
  }

  async function runDemo() {
    var ok = await confirmDialog('현재 기록을 지우고 샘플 회의(11건)를 재생할까요? 실제 회의 기록이 있다면 먼저 내려받아 두세요.', '데모 재생');
    if (!ok) return;
    ui.demoToken++;
    var token = ui.demoToken;
    var demo = global.MT.Demo.buildState(ROOM, { live: true });
    demo.utterances = [];
    demo.current = null;
    demo.meeting.status = 'live';
    demo.meeting.endedAt = null;
    Store.replaceAll(demo);
    syncInputsFromState();
    renderAll();
    toast('샘플 회의를 재생합니다. 위원장님 화면(공유 링크)에서도 확인해 보세요.');
    var script = global.MT.Demo.script;
    var totalSec = script.reduce(function (a, s) { return a + s.sec; }, 0);
    var base = Date.now() - totalSec * 1000 - 30000;
    var offset = 0;
    var i = 0;
    function step() {
      if (token !== ui.demoToken) return;
      if (i >= script.length) { toast('샘플 회의 재생이 끝났습니다.', 'ok'); return; }
      var s = script[i++];
      var start = base + offset;
      offset += s.sec * 1000;
      Store.addUtterance(s.speaker, s.text, {
        start: start,
        end: start + s.sec * 1000,
        summary: s.summary,
        issue: s.issue,
        keyPoints: s.keyPoints,
        source: 'demo',
        summaryStatus: 'done'
      });
      setTimeout(step, 1100);
    }
    step();
  }

  function demoInViewer() {
    var demo = global.MT.Demo.buildState(ROOM, { live: false });
    Store.applyRemote(demo);
    renderAll();
    toast('샘플 화면입니다. 실제 회의가 시작되면 이 내용은 진행자 데이터로 바뀝니다.');
  }

  /* ---------------- 내보내기 ---------------- */
  function downloadTranscript() {
    var st = Store.get();
    var lines = [];
    lines.push((st.meeting.title || '회의') + ' — 발언 원문');
    lines.push('방 코드: ' + ROOM + ' / ' + fmtDate(st.meeting.date));
    lines.push('');
    st.utterances.slice().sort(function (a, b) { return a.start - b.start; }).forEach(function (u) {
      var issue = u.issue === 'both' ? '사안 1·2' : u.issue === 'other' ? '기타' : u.issue ? '사안 ' + u.issue : '미분류';
      lines.push('[' + fmtHMS(u.start) + '] ' + Store.label(u.speakerId) + ' (' + issue + ')');
      lines.push('발언: ' + (u.text || ''));
      if (u.summary) lines.push('요약: ' + u.summary.replace(/\n/g, ' / '));
      lines.push('');
    });
    var blob = new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' });
    var d = new Date();
    downloadBlob(blob, '회의발언_' + d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '_' + pad(d.getHours()) + pad(d.getMinutes()) + '.txt');
  }

  /* ---------------- 설정 ---------------- */
  function providerKeyField(s) {
    return s.provider === 'gemini' ? 'geminiKey' : 'openaiKey';
  }

  function openSettings() {
    var s = Settings.get();
    $('#aiProvider').value = s.provider;
    $('#aiModel').value = s.provider === 'gemini' ? s.geminiModel : s.openaiModel;
    $('#aiKey').value = providerKeyField(s) === 'geminiKey' ? (s.geminiKey || '') : (s.openaiKey || '');
    $('#aiKeyLabel').textContent = s.provider === 'gemini' ? 'Gemini API 키' : 'OpenAI API 키';
    $('#aiKey').placeholder = s.provider === 'gemini' ? 'AIza...' : 'sk-...';
    $('#fbUrl').value = s.firebaseUrl || '';
    $('#roomInput').value = ROOM;
    $('#aiTestResult').textContent = '';
    $('#fbTestResult').textContent = '';
    openModal('settingsModal');
  }

  function fieldsToSettings() {
    var s = Settings.get();
    var provider = $('#aiProvider').value;
    var model = $('#aiModel').value.trim();
    var key = $('#aiKey').value.trim();
    var next = Object.assign({}, s, { provider: provider, firebaseUrl: $('#fbUrl').value.trim() });
    if (provider === 'gemini') { next.geminiKey = key; next.geminiModel = model || 'gemini-2.0-flash'; }
    else { next.openaiKey = key; next.openaiModel = model || 'gpt-4o-mini'; }
    return next;
  }

  async function testAI() {
    var s = fieldsToSettings();
    if (!Settings.hasAI(s)) { $('#aiTestResult').textContent = 'API 키를 입력해 주세요.'; return; }
    $('#aiTestResult').textContent = '확인 중…';
    try {
      var r = await AI.test(s);
      $('#aiTestResult').textContent = '정상 (' + r.model + ', ' + r.ms + 'ms) · 예시: ' + (r.sample || '').replace(/\n/g, ' / ');
    } catch (e) {
      $('#aiTestResult').textContent = '실패: ' + (e.message || e);
    }
  }

  async function testFirebase() {
    var url = global.MT.normalizeDbUrl($('#fbUrl').value);
    var out = $('#fbTestResult');
    if (!url) { out.textContent = 'Firebase 주소를 입력해 주세요.'; return; }
    out.textContent = '확인 중…';
    try {
      var ping = url + '/meetingTagger/_ping.json';
      var res = await fetch(ping, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ t: Date.now() }) });
      if (!res.ok) throw new Error('쓰기 실패 HTTP ' + res.status + ' — 규칙(Rules)에서 쓰기를 허용했는지 확인하세요');
      var g = await fetch(ping + '?ts=' + Date.now(), { cache: 'no-store' });
      if (!g.ok) throw new Error('읽기 실패 HTTP ' + g.status);
      out.textContent = '정상: 읽기·쓰기 모두 됩니다.';
    } catch (e) {
      out.textContent = '실패: ' + (e.message || e) + ' (주소·규칙·CORS를 확인하세요)';
    }
  }

  async function clearRemote() {
    var ok = await confirmDialog('Firebase에 올라간 이 방의 회의 데이터를 지울까요? 이 기기의 기록은 그대로 남습니다.', '지우기');
    if (!ok) return;
    try {
      await Sync.clearRemote();
      $('#fbTestResult').textContent = '공유 데이터를 지웠습니다.';
    } catch (e) {
      $('#fbTestResult').textContent = '지우기 실패: ' + (e.message || e);
    }
  }

  function saveSettings() {
    var next = fieldsToSettings();
    var newRoom = sanitizeRoom($('#roomInput').value);
    var changedRoom = newRoom && newRoom !== ROOM;
    Settings.set(next);
    renderAIState();
    if (changedRoom) {
      ROOM = newRoom;
      try {
        var u = new URL(location.href);
        u.searchParams.set('room', ROOM);
        history.replaceState(null, '', u.toString());
      } catch (e) { }
      Store.init(ROOM);
      syncInputsFromState();
      initSync();
      $('#roomChip').textContent = ROOM;
    } else {
      initSync();
    }
    if (MODE === 'runner' && Sync.isCloud()) {
      // 주소를 새로 넣었을 때는 지금까지의 기록을 바로 올린다
      Sync.publishNow(Store.exportPayload());
    }
    renderAll();
    closeModal('settingsModal');
    toast('설정을 저장했습니다.', 'ok');
  }

  /* ---------------- 이벤트 ---------------- */
  function bindEvents() {
    // 화자 버튼 (위임)
    $('#speakerGrid').addEventListener('click', function (ev) {
      var b = ev.target.closest('.spk');
      if (!b) return;
      beginSpeaker(b.dataset.speaker);
    });

    $('#endBtn').addEventListener('click', endCurrent);
    $('#manualAddBtn').addEventListener('click', function () { openManual(null); });
    $('#namesBtn').addEventListener('click', openNames);
    $('#namesSaveBtn').addEventListener('click', saveNames);
    $('#settingsBtn').addEventListener('click', openSettings);
    $('#settingsSaveBtn').addEventListener('click', saveSettings);
    $('#aiTestBtn').addEventListener('click', testAI);
    $('#fbTestBtn').addEventListener('click', testFirebase);
    $('#fbClearBtn').addEventListener('click', clearRemote);
    $('#newRoomBtn').addEventListener('click', function () {
      $('#roomInput').value = Store.makeRoomCode();
      toast('새 방 코드를 만들었습니다. [저장]을 눌러 적용하세요.');
    });

    $('#aiProvider').addEventListener('change', function () {
      var s = Settings.get();
      var p = $('#aiProvider').value;
      $('#aiModel').value = p === 'gemini' ? s.geminiModel : s.openaiModel;
      $('#aiKey').value = p === 'gemini' ? (s.geminiKey || '') : (s.openaiKey || '');
      $('#aiKeyLabel').textContent = p === 'gemini' ? 'Gemini API 키' : 'OpenAI API 키';
      $('#aiKey').placeholder = p === 'gemini' ? 'AIza...' : 'sk-...';
    });

    $('#aiBadge').addEventListener('click', openSettings);
    $('#shareBtn').addEventListener('click', openShare);
    $('#shareBtn2').addEventListener('click', openShare);
    $('#shareBtn3').addEventListener('click', openShare);
    $('#copyLinkBtn').addEventListener('click', async function () {
      var ok = await copyText($('#shareLink').value);
      toast(ok ? '공유 링크를 복사했습니다.' : '복사에 실패했습니다. 링크를 길게 눌러 복사해 주세요.', ok ? 'ok' : 'err');
    });
    $('#mailLinkBtn').addEventListener('click', function () {
      var st = Store.get();
      var subject = '[회의 공유] ' + ((st.meeting.title || '회의').trim()) + ' 결과 화면';
      var body = '위원장님,\n\n회의 결과 화면 링크입니다. 열어 두시면 발언 요약이 실시간으로 갱신됩니다.\n\n' + buildShareLink() + '\n\n— 진행자 화면에서 자동 발송';
      location.href = 'mailto:?subject=' + encodeURIComponent(subject) + '&body=' + encodeURIComponent(body);
    });
    $('#openViewerBtn').addEventListener('click', function () {
      window.open(buildShareLink(), '_blank');
    });

    $('#meetingTitle').addEventListener('input', debounce(function () {
      Store.setMeeting({ title: $('#meetingTitle').value });
    }, 350));
    [['issue1Title', 1, 'title'], ['issue1Keywords', 1, 'keywords'], ['issue2Title', 2, 'title'], ['issue2Keywords', 2, 'keywords']].forEach(function (row) {
      var el = $('#' + row[0]);
      el.addEventListener('input', debounce(function () {
        Store.setIssue(row[1], row[2], el.value);
      }, 350));
    });

    $('#themeBtn').addEventListener('click', function () {
      var cur = document.documentElement.getAttribute('data-theme');
      var next = cur === 'dark' ? 'light' : 'dark';
      applyTheme(next);
      Settings.set({ theme: next });
    });

    $('#startBtn').addEventListener('click', async function () {
      Store.startMeeting();
      rec.denied = false;
      var ok = await startRecording();
      startListening(true);
      requestWakeLock();
      toast(ok ? '회의를 시작했습니다. 녹음과 음성인식이 켜졌습니다.' : '회의를 시작했습니다. 마이크 없이 텍스트로 기록할 수 있습니다.', ok ? 'ok' : null, 4000);
      renderAll();
    });
    $('#stopRecBtn').addEventListener('click', function () {
      stopRecording();
    });
    $('#downloadRecBtn').addEventListener('click', downloadRecording);
    $('#endMeetingBtn').addEventListener('click', async function () {
      var st = Store.get();
      if (!st.utterances.length && !st.current) { toast('기록된 발언이 없습니다.'); return; }
      var ok = await confirmDialog('회의를 종료할까요? 녹음도 함께 멈추고 결과 화면으로 이동합니다.', '회의 종료');
      if (!ok) return;
      stopListening();
      releaseWakeLock();
      var lastU = Store.endUtterance();
      if (lastU) analyze(lastU);
      if (rec.mr && rec.mr.state === 'recording') stopRecording();
      Store.endMeeting();
      ui.screen = 'board';
      applyScreen();
      renderAll();
      toast('회의를 종료했습니다. 결과 화면에서 정리해 보세요.', 'ok');
    });
    $('#demoBtn').addEventListener('click', runDemo);
    $('#transcriptBtn').addEventListener('click', downloadTranscript);
    $('#resetBtn').addEventListener('click', async function () {
      var ok = await confirmDialog('이 방의 회의 기록을 모두 지웁니다. 되돌릴 수 없습니다. 계속할까요?', '전체 삭제');
      if (!ok) return;
      ui.demoToken++;
      releaseWakeLock();
      stopListening();
      if (rec.mr && rec.mr.state === 'recording') stopRecording();
      resetState();
      toast('초기화했습니다.');
    });

    $('#resultBtn').addEventListener('click', function () {
      ui.screen = 'board'; applyScreen(); renderAll();
    });
    $('#openResultBtn').addEventListener('click', function () {
      ui.screen = 'board'; applyScreen(); renderAll();
    });
    $('#backBtn').addEventListener('click', function () {
      ui.screen = 'runner'; applyScreen(); renderAll();
    });

    $('#issueTabs').addEventListener('click', function (ev) {
      var b = ev.target.closest('button[data-issue]');
      if (!b) return;
      ui.issue = b.dataset.issue;
      renderBoard(Store.get());
    });
    $('#viewToggle').addEventListener('click', function (ev) {
      var b = ev.target.closest('button[data-view]');
      if (!b) return;
      ui.view = b.dataset.view;
      renderBoard(Store.get());
    });
    $('#printBtn').addEventListener('click', function () { window.print(); });
    $('#resummarizeBtn').addEventListener('click', resummarizeAll);
    $('#resummarizeBtn2').addEventListener('click', function () {
      closeModal('settingsModal');
      resummarizeAll();
      ui.screen = 'board';
      applyScreen();
      renderAll();
    });

    $('#boardBody').addEventListener('click', function (ev) {
      var demoBtn = ev.target.closest('[data-action="demo-view"]');
      if (demoBtn) { demoInViewer(); return; }
      var goBtn = ev.target.closest('[data-action="go-runner"]');
      if (goBtn) { ui.screen = 'runner'; applyScreen(); renderAll(); return; }
      var card = ev.target.closest('.utt-card');
      if (card && MODE === 'runner' && !ev.target.closest('summary')) {
        var u = Store.getUtterance(card.dataset.utt);
        if (u) openManual(u);
      }
    });

    $('#feed').addEventListener('click', function (ev) {
      var art = ev.target.closest('.utt');
      if (!art) return;
      var u = Store.getUtterance(art.dataset.utt);
      if (u) openManual(u);
    });
    $('#feed').addEventListener('keydown', function (ev) {
      if (ev.key !== 'Enter') return;
      var art = ev.target.closest('.utt');
      if (!art) return;
      var u = Store.getUtterance(art.dataset.utt);
      if (u) openManual(u);
    });

    $('#manualSaveBtn').addEventListener('click', saveManual);
    $('#manualDeleteBtn').addEventListener('click', deleteManual);

    $('#confirmOk').addEventListener('click', function () {
      var r = ui.confirmResolve; ui.confirmResolve = null;
      closeModal('confirmModal');
      if (r) r(true);
    });
    $('#confirmCancel').addEventListener('click', function () {
      var r = ui.confirmResolve; ui.confirmResolve = null;
      closeModal('confirmModal');
      if (r) r(false);
    });

    $$('[data-close]').forEach(function (b) {
      b.addEventListener('click', function () { closeModal(b.dataset.close); });
    });
    $$('.modal').forEach(function (m) {
      m.addEventListener('click', function (ev) {
        if (ev.target === m) closeModal(m.id);
      });
    });

    document.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape') {
        var open = $$('.modal').filter(function (m) { return !m.classList.contains('hidden'); });
        if (open.length) { closeModal(open[open.length - 1].id); return; }
      }
      if (MODE !== 'runner' || ui.screen !== 'runner') return;
      var t = ev.target;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      if ($$('.modal').some(function (m) { return !m.classList.contains('hidden'); })) return;
      var m = /^Digit([1-5])$/.exec(ev.code || '');
      if (m) {
        ev.preventDefault();
        beginSpeaker((ev.shiftKey ? 'out' : 'in') + m[1]);
        return;
      }
      if (ev.code === 'Space') {
        ev.preventDefault();
        endCurrent();
      }
    });

    window.addEventListener('beforeunload', function () {
      Store.flush();
      if (rec.mr && rec.mr.state === 'recording') {
        try { rec.mr.stop(); } catch (e) { }
      }
    });
  }

  /* ---------------- 타이머 ---------------- */
  function tick() {
    var d = new Date();
    $('#clock').textContent = pad(d.getHours()) + ':' + pad(d.getMinutes());
    var st = Store.get();
    if (!st) return;
    if (st.current) {
      var ms = Date.now() - st.current.start;
      $('#nowTimer').textContent = fmtTimer(ms);
      var active = $('.spk.active .spk-elapsed');
      if (active) active.textContent = fmtTimer(ms);
      var stripT = $('#nowStrip .t');
      if (stripT) stripT.textContent = fmtTimer(ms);
    }
  }

  /* ---------------- 시작 ---------------- */
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();

})(window);
