/* =========================================================
   ai.js — 사안 분류 · 2~3줄 요약
   - OpenAI(gpt-4o-mini) / Gemini(gemini-2.0-flash) 브라우저 직접 호출
   - 키가 없거나 실패하면 문장 추출형 간이 요약으로 대체
   ========================================================= */
(function (global) {
  'use strict';

  var STOPWORDS = ('그리고 그래서 그런데 그러나 하지만 저기 어 음 그 저 뭐 좀 잘 이 그거 저거 이것 저것 우리 저희 ' +
    '있습니다 있습니다 있습니다. 합니다 입니다 해서 하면 하고 있는 대한 통해 위해 관련 대해 정도 부분 경우 ' +
    '생각 합니다 그게 이게 저게 네 예 아니요 맞습니다 그렇게 이렇게 어떻게 뭔가 좀더 더욱 매우 정말 아주 ' +
    '때문 이고 이며 이나 거나 도 나 은 는 이 가 을 를 의 에 와 과 로 으로 부터 까지 만 보다 처럼').split(/\s+/);

  function stripFiller(text) {
    var t = String(text || '');
    t = t.replace(/(^|\s)(어+|음+|으+|그+|저기|약간|뭐|이제|인제)(?=\s|$|[,.])/g, ' ');
    t = t.replace(/\s+/g, ' ').trim();
    return t;
  }

  function splitSentences(text) {
    var t = String(text || '').replace(/\s+/g, ' ').trim();
    if (!t) return [];
    var parts = t.split(/(?<=[.!?。？！])\s*/).map(function (s) { return s.trim(); }).filter(Boolean);
    if (parts.length >= 2) return parts;

    // 음성인식 결과는 마침표가 거의 없다 → 어미/연결어 기준으로 덩어리 분할
    var words = t.split(' ');
    var chunks = [];
    var buf = '';
    for (var i = 0; i < words.length; i++) {
      buf += (buf ? ' ' : '') + words[i];
      var w = words[i];
      var boundary = /(습니다|입니다|합니다|됩니다|입니다|이고|이며|하고|해서|니까|는데|지만|거든요|죠|요|다|고|며|서)[,.]?$/.test(w);
      if (buf.length >= 38 && boundary) { chunks.push(buf); buf = ''; }
      else if (buf.length >= 90) { chunks.push(buf); buf = ''; }
    }
    if (buf) chunks.push(buf);
    return chunks.length ? chunks : [t];
  }

  function tokenize(text) {
    return String(text || '')
      .replace(/[^\uAC00-\uD7A3a-zA-Z0-9\s]/g, ' ')
      .split(/\s+/)
      .map(function (w) { return w.trim(); })
      .filter(function (w) {
        if (!w || w.length < 2) return false;
        if (STOPWORDS.indexOf(w) >= 0) return false;
        return true;
      });
  }

  function topKeywords(text, limit) {
    var freq = {};
    tokenize(text).forEach(function (w) {
      var k = w.replace(/(은|는|이|가|을|를|의|에|와|과|로|으로|에서|에게|부터|까지|만|도)$/, '');
      if (k.length < 2) return;
      freq[k] = (freq[k] || 0) + 1;
    });
    return Object.keys(freq)
      .sort(function (a, b) { return freq[b] - freq[a] || b.length - a.length; })
      .slice(0, limit || 3);
  }

  function clip(text, max) {
    var t = String(text || '').trim();
    if (t.length <= max) return t;
    var cut = t.slice(0, max);
    var sp = cut.lastIndexOf(' ');
    if (sp > max * 0.6) cut = cut.slice(0, sp);
    return cut.replace(/[,.·]$/, '') + '…';
  }

  function extractSummary(text, maxLines) {
    var clean = stripFiller(text);
    if (!clean) return '(내용 없음)';
    var sentences = splitSentences(clean);
    if (sentences.length === 1) {
      var s = sentences[0];
      if (s.length <= 70) return s;
      // 한 덩어리면 두 줄로 나눠 읽기 쉽게
      var mid = Math.floor(s.length / 2);
      var sp = s.indexOf(' ', mid);
      if (sp < 0) sp = mid;
      return clip(s.slice(0, sp), 80) + '\n' + clip(s.slice(sp + 1), 80);
    }
    var kw = topKeywords(clean, 8);
    var freq = {};
    kw.forEach(function (w, i) { freq[w] = (kw.length - i); });
    var scored = sentences.map(function (sent, idx) {
      var score = 0;
      tokenize(sent).forEach(function (w) {
        var stem = w.replace(/(은|는|이|가|을|를|의|에|와|과|로|으로|에서)$/, '');
        if (freq[stem]) score += freq[stem];
      });
      score += Math.max(0, 3 - idx) * 1.2; // 앞쪽 발언 가중
      if (sent.length < 12) score -= 2;
      if (sent.length > 110) score -= 1;
      return { idx: idx, sent: sent, score: score };
    });
    scored.sort(function (a, b) { return b.score - a.score; });
    var picked = scored.slice(0, Math.max(2, maxLines || 3)).sort(function (a, b) { return a.idx - b.idx; });
    // 2줄 미만이면 원문 앞부분을 보태지 않고 그대로 둔다
    return picked.map(function (p) { return clip(p.sent, 90); }).join('\n');
  }

  function issueTerms(state, no) {
    var iss = state && state.issues && state.issues[String(no)];
    if (!iss) return [];
    var src = (iss.title || '') + ' ' + (iss.keywords || '');
    return src.split(/[\s,·\/|]+/).map(function (s) { return s.trim(); })
      .filter(function (s) { return s.length >= 2; });
  }

  function guessIssue(text, state) {
    var t = String(text || '');
    var s1 = 0, s2 = 0;
    issueTerms(state, 1).forEach(function (term) { if (t.indexOf(term) >= 0) s1 += Math.min(3, term.length - 1); });
    issueTerms(state, 2).forEach(function (term) { if (t.indexOf(term) >= 0) s2 += Math.min(3, term.length - 1); });
    if (s1 === 0 && s2 === 0) return 'other';
    if (s1 > 0 && s2 > 0 && Math.min(s1, s2) / Math.max(s1, s2) > 0.6) return 'both';
    return s1 >= s2 ? '1' : '2';
  }

  function localAnalyze(u, state) {
    var text = u && u.text ? u.text : '';
    return {
      issue: guessIssue(text, state),
      summary: extractSummary(text, 3),
      keyPoints: topKeywords(text, 3),
      source: 'local'
    };
  }

  /* ---------------- 프롬프트 ---------------- */
  function issueLine(state, no) {
    var iss = (state.issues && state.issues[String(no)]) || {};
    var title = (iss.title || '').trim();
    var kw = (iss.keywords || '').trim();
    if (!title && !kw) return '[사안 ' + no + '] (주제 미지정 — 발언 내용을 보고 문맥으로 판단)';
    return '[사안 ' + no + '] 제목: ' + (title || '(없음)') + (kw ? ' / 키워드: ' + kw : '');
  }

  function buildPrompt(u, state) {
    var prev = [];
    var idx = state.utterances.map(function (x) { return x.id; }).indexOf(u.id);
    var from = Math.max(0, (idx < 0 ? state.utterances.length : idx) - 2);
    var until = idx < 0 ? state.utterances.length : idx;
    for (var i = from; i < until; i++) {
      var p = state.utterances[i];
      var s = (p.summary || p.text || '').replace(/\s+/g, ' ').trim();
      if (s) prev.push('· ' + p.speakerId + ': ' + clip(s, 90));
    }
    return [
      issueLine(state, 1),
      issueLine(state, 2),
      '',
      '발언자: ' + u.speakerId,
      '발언: "' + String(u.text || '').replace(/\s+/g, ' ').trim() + '"',
      prev.length ? '앞선 흐름:\n' + prev.join('\n') : '앞선 흐름: (없음)',
      '',
      '규칙:',
      '- issue: "1", "2", "both", "other" 중 하나. 두 사안에 모두 걸치면 "both", 어느 쪽도 아니면 "other".',
      '- summary: 한국어 2~3줄. 한 줄에 45자 이내의 개조식 짧은 문장. 금액·숫자·일정·결론은 그대로 보존하고 추측하지 말 것.',
      '- keyPoints: 핵심 키워드 1~3개.',
      'JSON만 출력: {"issue":"1","summary":"첫째 줄\\n둘째 줄","keyPoints":["키워드"]}'
    ].join('\n');
  }

  var SYSTEM = '당신은 한국수력원자력 등 공공기관 회의의 기록 비서입니다. ' +
    '한국어 회의 발언을 읽고 사안을 분류하고 위원장이 3초 안에 읽을 수 있는 요약을 만듭니다. ' +
    '반드시 지정된 JSON 형식만 출력합니다.';

  function parseJson(text) {
    if (!text) throw new Error('빈 응답');
    var t = String(text).trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
    var a = t.indexOf('{');
    var b = t.lastIndexOf('}');
    if (a < 0 || b < 0) throw new Error('JSON 형식이 아닌 응답');
    return JSON.parse(t.slice(a, b + 1));
  }

  function normalizeIssue(v) {
    var s = String(v == null ? '' : v).trim().toLowerCase();
    if (s === '1' || s === '사안 1' || s === '사안1' || s === 'issue1') return '1';
    if (s === '2' || s === '사안 2' || s === '사안2' || s === 'issue2') return '2';
    if (s === 'both' || s === '둘 다' || s === '둘다' || s === 'both1,2' || s === '1,2') return 'both';
    return 'other';
  }

  function normalizeSummary(v) {
    var s = String(v == null ? '' : v).trim();
    s = s.replace(/\r/g, '');
    s = s.replace(/^\s*[-•·*]\s*/gm, '');
    var lines = s.split(/\n+/).map(function (x) { return x.trim(); }).filter(Boolean);
    if (lines.length === 1 && lines[0].length > 80) {
      var one = lines[0];
      var mid = Math.floor(one.length / 2);
      var sp = one.indexOf(' ', mid);
      if (sp > 0) lines = [one.slice(0, sp).trim(), one.slice(sp + 1).trim()];
    }
    return lines.slice(0, 3).join('\n');
  }

  function errFromResponse(status, body) {
    var msg = '';
    try {
      var j = JSON.parse(body);
      msg = (j.error && (j.error.message || j.error.status)) || j.message || '';
    } catch (e) { msg = String(body || '').slice(0, 160); }
    if (status === 401) return new Error('API 키가 올바르지 않습니다 (401). 설정에서 키를 확인해 주세요.');
    if (status === 403) return new Error('사용 권한이 없습니다 (403). 키의 권한·결제 상태를 확인해 주세요.');
    if (status === 429) return new Error('요청 한도를 넘었습니다 (429). 잠시 뒤 다시 시도합니다.');
    return new Error('API 오류 (' + status + ')' + (msg ? ': ' + msg : ''));
  }

  async function callOpenAI(settings, prompt, maxTokens) {
    var key = Settings().keyFor(settings);
    var model = Settings().modelFor(settings);
    var res = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + key },
      body: JSON.stringify({
        model: model,
        temperature: 0.2,
        max_tokens: maxTokens || 400,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: SYSTEM },
          { role: 'user', content: prompt }
        ]
      })
    });
    var body = await res.text();
    if (!res.ok) throw errFromResponse(res.status, body);
    var data = JSON.parse(body);
    var text = data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
    return parseJson(text);
  }

  async function callGemini(settings, prompt, maxTokens) {
    var key = Settings().keyFor(settings);
    var model = Settings().modelFor(settings);
    var url = 'https://generativelanguage.googleapis.com/v1beta/models/' +
      encodeURIComponent(model) + ':generateContent?key=' + encodeURIComponent(key);
    var res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: SYSTEM }] },
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: {
          temperature: 0.2,
          maxOutputTokens: maxTokens || 400,
          responseMimeType: 'application/json'
        }
      })
    });
    var body = await res.text();
    if (!res.ok) throw errFromResponse(res.status, body);
    var data = JSON.parse(body);
    var text = data.candidates && data.candidates[0] && data.candidates[0].content &&
      data.candidates[0].content.parts && data.candidates[0].content.parts.map(function (p) { return p.text || ''; }).join('');
    return parseJson(text);
  }

  function Settings() { return global.MT.Settings; }

  var AI = {
    SYSTEM: SYSTEM,
    normalizeIssue: normalizeIssue,

    hasKey: function (settings) {
      return Settings().hasAI(settings);
    },
    providerLabel: function (provider) {
      return provider === 'gemini' ? 'Gemini' : 'OpenAI';
    },
    modelFor: function (settings) { return Settings().modelFor(settings); },

    /** 발언 하나를 분류·요약한다. 실패 시 예외를 던진다. */
    analyze: async function (u, state, settings) {
      settings = settings || Settings().get();
      var prompt = buildPrompt(u, state);
      var out = settings.provider === 'gemini'
        ? await callGemini(settings, prompt)
        : await callOpenAI(settings, prompt);
      var summary = normalizeSummary(out.summary);
      if (!summary) throw new Error('요약 문장이 비어 있습니다.');
      return {
        issue: normalizeIssue(out.issue),
        summary: summary,
        keyPoints: Array.isArray(out.keyPoints) ? out.keyPoints.slice(0, 3).map(String) : [],
        source: 'ai',
        model: Settings().modelFor(settings),
        provider: settings.provider
      };
    },

    /** 설정 화면의 연결 테스트 */
    test: async function (settings) {
      settings = settings || Settings().get();
      var fakeState = {
        issues: { '1': { title: '예산', keywords: '예산' }, '2': { title: '교육', keywords: '교육' } },
        utterances: []
      };
      var fakeU = { id: 'test', speakerId: '사내 1', text: '내년 협력사 지원 예산을 15억으로 늘리고 2월 첫째 주에 심의하겠습니다.' };
      var t0 = Date.now();
      var out = await (settings.provider === 'gemini'
        ? callGemini(settings, buildPrompt(fakeU, fakeState), 200)
        : callOpenAI(settings, buildPrompt(fakeU, fakeState), 200));
      return {
        ok: true,
        ms: Date.now() - t0,
        model: Settings().modelFor(settings),
        sample: normalizeSummary(out.summary),
        issue: normalizeIssue(out.issue)
      };
    },

    local: localAnalyze,
    extractSummary: extractSummary,
    splitSentences: splitSentences,
    topKeywords: topKeywords,
    guessIssue: guessIssue,
    clip: clip
  };

  global.MT = global.MT || {};
  global.MT.AI = AI;
})(window);
