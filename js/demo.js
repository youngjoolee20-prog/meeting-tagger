/* =========================================================
   demo.js — 샘플 회의 데이터 (기능 시연·검증용)
   ========================================================= */
(function (global) {
  'use strict';

  var ALIASES = {
    in1: '상생협력처장',
    in2: '양수건설처장',
    in3: '고리대외협력처장',
    in4: '지역협력팀장',
    in5: '예산담당',
    out1: '협력사 대표',
    out2: '지역주민협의체',
    out3: '교육운영위원',
    out4: '',
    out5: ''
  };

  var SCRIPT = [
    {
      speaker: 'in1', issue: 'both', sec: 74,
      text: '오늘 안건은 두 가지입니다. 하나는 지역 협력사 지원 사업의 내년 예산과 추진 일정이고, 다른 하나는 지역소통교육 운영 방식입니다. 두 안건 모두 오늘 결론을 내겠습니다.',
      summary: '안건 두 가지 제시\n협력사 지원 예산·일정과 지역소통교육 운영, 오늘 결론 도출',
      keyPoints: ['안건', '예산', '교육']
    },
    {
      speaker: 'in2', issue: '1', sec: 68,
      text: '협력사 지원 예산은 올해 12억에서 내년 15억으로 늘리는 안을 검토하고 있습니다. 상반기에 집행이 몰리면 예산 심의 일정이 빠듯해집니다.',
      summary: '협력사 지원 예산 12억→15억 증액 검토\n상반기 집행 집중 시 심의 일정 부담',
      keyPoints: ['예산', '증액', '심의']
    },
    {
      speaker: 'out1', issue: '1', sec: 62,
      text: '현장에서는 자재비와 인건비가 올라 소액 지원으로는 체감이 어렵습니다. 소액 지원 한도를 3천만 원에서 5천만 원으로 올려 주시면 좋겠습니다.',
      summary: '자재비·인건비 상승으로 소액 지원 체감도 낮음\n소액 지원 한도 3천만→5천만 원 상향 요청',
      keyPoints: ['소액지원', '한도', '현장']
    },
    {
      speaker: 'in3', issue: '1', sec: 70,
      text: '한도 상향은 가능하지만 총액이 늘어나므로 사업별 상한을 두는 방식이 안전합니다. 예산 심의는 2월 첫째 주에 잡겠습니다.',
      summary: '한도 상향 대신 사업별 상한 설정 제안\n예산 심의는 2월 첫째 주 추진',
      keyPoints: ['상한', '심의', '일정']
    },
    {
      speaker: 'out2', issue: '2', sec: 48,
      text: '지역소통교육은 지난해 12회 중 4회가 인원 미달로 취소됐습니다. 홍보가 늘 부족했습니다.',
      summary: '지난해 교육 12회 중 4회 인원 미달로 취소\n홍보 부족이 주된 원인',
      keyPoints: ['교육', '취소', '홍보']
    },
    {
      speaker: 'in4', issue: '2', sec: 55,
      text: '교육 홍보를 지자체 채널과 함께 돌리면 신청률이 올라갈 겁니다. 강사도 지역 인력으로 채우면 비용이 줄어듭니다.',
      summary: '지자체 채널 연계 홍보로 신청률 제고\n지역 인력 강사 활용으로 비용 절감',
      keyPoints: ['홍보', '강사', '지자체']
    },
    {
      speaker: 'out3', issue: '2', sec: 44,
      text: '교육 시간대를 저녁으로 옮기면 참여가 늘 겁니다. 주민센터 강의실을 빌리는 방안도 검토해 주세요.',
      summary: '교육 시간대를 저녁으로 변경 제안\n주민센터 강의실 대관 검토 요청',
      keyPoints: ['시간대', '강의실', '참여']
    },
    {
      speaker: 'in5', issue: 'both', sec: 39,
      text: '두 사안 모두 예산과 연결됩니다. 교육 예산은 별도 항목으로 분리해 심의에 올리는 게 좋겠습니다.',
      summary: '두 사안 모두 예산과 직결\n교육 예산은 별도 항목으로 분리해 심의 상정',
      keyPoints: ['예산', '분리', '심의']
    },
    {
      speaker: 'in1', issue: 'both', sec: 66,
      text: '정리하면 예산은 15억, 소액 지원 한도는 5천만 원, 심의는 2월 첫째 주로 진행합니다. 교육은 저녁 시간대, 지자체 홍보, 지역 강사로 개편하고 다음 주까지 세부 계획을 받겠습니다.',
      summary: '예산 15억·소액 한도 5천만 원·2월 첫째 주 심의\n교육은 저녁·지자체 홍보·지역 강사로 개편, 다음 주 세부 계획',
      keyPoints: ['결론', '예산', '교육']
    },
    {
      speaker: 'out4', issue: '1', sec: 32,
      text: '협력사 현장 의견은 다음 회의 전까지 서면으로 모아 전달하겠습니다.',
      summary: '협력사 현장 의견을 다음 회의 전 서면 취합·전달',
      keyPoints: ['현장의견', '서면']
    },
    {
      speaker: 'in2', issue: '1', sec: 26,
      text: '예산 심의 자료는 이번 주 금요일까지 초안을 공유하겠습니다.',
      summary: '예산 심의 자료 초안을 금요일까지 공유',
      keyPoints: ['자료', '일정']
    }
  ];

  function buildState(room, opts) {
    opts = opts || {};
    var now = Date.now();
    var total = SCRIPT.reduce(function (a, s) { return a + s.sec; }, 0) * 1000;
    var t = now - total - 60000;
    var utts = SCRIPT.map(function (s, i) {
      var start = t;
      t += s.sec * 1000;
      return {
        id: 'demo_' + (i + 1),
        speakerId: s.speaker,
        start: start,
        end: start + s.sec * 1000,
        text: s.text,
        summary: s.summary,
        issue: s.issue,
        keyPoints: s.keyPoints,
        source: 'demo',
        summaryStatus: 'done',
        createdAt: start
      };
    });

    var speakers = {};
    Object.keys(ALIASES).forEach(function (k) { speakers[k] = { alias: ALIASES[k] }; });

    var d = new Date();
    var p = function (n) { return String(n).padStart(2, '0'); };

    return {
      version: 1,
      room: room,
      meeting: {
        title: '2026년 1분기 지역협력 협의회',
        date: d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()),
        startedAt: utts.length ? utts[0].start - 30000 : now,
        endedAt: opts.live ? null : now,
        status: opts.live ? 'live' : 'ended'
      },
      speakers: speakers,
      displayMode: 'both',
      issues: {
        '1': { title: '지역 협력사 지원 사업 예산·일정', keywords: '예산, 지원, 협력사, 심의' },
        '2': { title: '지역소통교육 운영 방식', keywords: '교육, 강사, 홍보, 시간대' }
      },
      utterances: utts,
      current: opts.live ? { speakerId: 'in3', utteranceId: null, start: now - 42000 } : null,
      updatedAt: now,
      updatedBy: 'demo'
    };
  }

  global.MT = global.MT || {};
  global.MT.Demo = {
    aliases: ALIASES,
    script: SCRIPT,
    buildState: buildState
  };
})(window);
