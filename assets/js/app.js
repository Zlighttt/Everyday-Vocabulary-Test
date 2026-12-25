/* ============================================================
   生活化词汇 · 中文默英文 — 应用逻辑
   ============================================================ */
(function () {
  'use strict';

  var DATA = window.VOCAB_DATA;
  if (!DATA || !DATA.sections) return;

  /* ---------- 构建索引 ---------- */

  function normalize(s, loose) {
    var t = String(s).toLowerCase();
    t = t.replace(/[\u2018\u2019`\u00b4]/g, "'");
    t = t.replace(/[^a-z0-9'\s]/g, ' ');
    t = t.replace(/'/g, '');
    t = t.replace(/\s+/g, ' ').trim();
    if (loose) {
      var stop = { a: 1, an: 1, the: 1, sb: 1, sth: 1, somebody: 1, something: 1, someone: 1, ones: 1 };
      t = t.split(' ').filter(function (w) { return w && !stop[w]; }).join(' ');
    }
    return t;
  }

  function buildForms(ans) {
    var set = {};
    ans.forEach(function (v) {
      var add = function (s) {
        var a = normalize(s, false);
        var b = normalize(s, true);
        if (a) set[a] = 1;
        if (b) set[b] = 1;
      };
      add(v);
      var m = v.match(/\b(?:sb|sth|somebody|something)\.?\s+of\b/i);
      if (m) add(v.replace(m[0], ''));
    });
    return set;
  }

  function makeSkeleton(primary) {
    var words = String(primary).trim().split(/\s+/);
    var letters = 0;
    var masked = words.map(function (w) {
      letters += (w.match(/[a-z]/gi) || []).length;
      if (w.length <= 1) return w;
      return w.charAt(0) + new Array(w.length).join('\u00b7');
    }).join('  ');
    return { text: masked, words: words.length, letters: letters };
  }

  var ITEMS = [];
  var BY_ID = {};
  DATA.sections.forEach(function (sec) {
    sec.count = 0;
    sec.topics.forEach(function (topic) {
      topic.items.forEach(function (raw) {
        var item = {
          id: raw.id,
          zh: raw.zh,
          disp: raw.disp,
          ans: raw.ans,
          forms: buildForms(raw.ans),
          sk: makeSkeleton(raw.ans[0]),
          topic: topic,
          section: sec
        };
        BY_ID[item.id] = item;
        ITEMS.push(item);
        sec.count += 1;
      });
    });
  });
  var TOTAL = ITEMS.length;

  /* ---------- 存储 ---------- */

  var LS_SESSION = 'vocab.session.v1';
  var LS_WRONG = 'vocab.wrong.v1';
  var LS_ORDER = 'vocab.order.v1';

  function readJSON(key, fallback) {
    try {
      var raw = window.localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (e) { return fallback; }
  }
  function writeJSON(key, val) {
    try { window.localStorage.setItem(key, JSON.stringify(val)); } catch (e) {}
  }

  var wrongBook = readJSON(LS_WRONG, {});
  if (!wrongBook || typeof wrongBook !== 'object') wrongBook = {};

  function wrongIds() {
    return Object.keys(wrongBook).map(Number).filter(function (id) { return !!BY_ID[id]; }).sort(function (a, b) { return a - b; });
  }
  function wrongSize() { return wrongIds().length; }

  /* ---------- 状态 ---------- */

  var state = {
    scope: 'all',
    order: 'seq',
    queue: [],
    idx: 0,
    records: [], // 每道题的结果：{ kind: 'correct'|'wrong'|'revealed', raw, hint }
    status: 'idle', // idle | correct | wrong
    hintUsed: false
  };
  var advanceTimer = null;
  var ENTER_IDLE_TIP = '回车提交 · 留空回车看答案';

  function statsOf() {
    var correct = 0;
    var wrong = 0;
    for (var i = 0; i < state.queue.length; i++) {
      var rec = state.records[i];
      if (!rec) continue;
      if (rec.kind === 'correct') correct += 1;
      else wrong += 1;
    }
    return { correct: correct, wrong: wrong };
  }

  /* ---------- DOM ---------- */

  var $ = function (id) { return document.getElementById(id); };
  var els = {
    totalCount: $('totalCount'),
    scopeList: $('scopeList'),
    orderSeq: $('orderSeq'),
    orderShuffle: $('orderShuffle'),
    btnWrong: $('btnWrong'),
    wrongCount: $('wrongCount'),
    btnClearWrong: $('btnClearWrong'),
    btnRestart: $('btnRestart'),
    scopeZh: $('scopeZh'),
    scopeEn: $('scopeEn'),
    bar: $('bar'),
    progress: $('progress'),
    statPos: $('statPos'),
    statAcc: $('statAcc'),
    statWrong: $('statWrong'),
    statRate: $('statRate'),
    card: $('card'),
    crumb: $('crumb'),
    prompt: $('prompt'),
    hintBox: $('hintBox'),
    form: $('answerForm'),
    input: $('answerInput'),
    btnSubmit: $('btnSubmit'),
    btnNext: $('btnNext'),
    feedback: $('feedback'),
    btnHint: $('btnHint'),
    btnReveal: $('btnReveal'),
    btnPrev: $('btnPrev'),
    enterTip: $('enterTip'),
    doneCard: $('doneCard'),
    doneBadge: document.querySelector('.done-badge'),
    doneTitle: document.querySelector('.done-title'),
    doneScope: $('doneScope'),
    doneGrid: document.querySelector('.done-grid'),
    doneTotal: $('doneTotal'),
    doneCorrect: $('doneCorrect'),
    doneWrong: $('doneWrong'),
    doneRate: $('doneRate'),
    doneNote: $('doneNote'),
    btnAgainWrong: $('btnAgainWrong'),
    btnAgain: $('btnAgain'),
    btnAllShuffle: $('btnAllShuffle')
  };

  /* ---------- 范围列表 ---------- */

  function renderScopeList() {
    var frag = document.createDocumentFragment();

    function makeBtn(key, label, count, extraClass) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'scope-btn' + (extraClass ? ' ' + extraClass : '');
      b.dataset.scope = key;
      var span = document.createElement('span');
      span.className = 'label';
      span.textContent = label;
      var n = document.createElement('span');
      n.className = 'n';
      n.textContent = count;
      b.appendChild(span);
      b.appendChild(n);
      b.addEventListener('click', function () {
        if (state.scope === key) return;
        startRound(key, state.order);
      });
      return b;
    }

    frag.appendChild(makeBtn('all', '全部词汇', TOTAL));
    DATA.sections.forEach(function (sec) {
      frag.appendChild(makeBtn(sec.id, sec.zh, sec.count));
    });
    els.scopeList.appendChild(frag);
    els.totalCount.textContent = TOTAL;
  }

  function scopeLabel(scope) {
    if (scope === 'all') return { zh: '全部词汇', en: 'All Vocabulary' };
    if (scope === 'wrong') return { zh: '错题本', en: 'Wrong Answers' };
    var sec = DATA.sections.filter(function (s) { return s.id === scope; })[0];
    return sec ? { zh: sec.zh, en: sec.en } : { zh: '全部词汇', en: 'All Vocabulary' };
  }

  function syncActive() {
    Array.prototype.forEach.call(els.scopeList.children, function (b) {
      var on = b.dataset.scope === state.scope;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-current', on ? 'true' : 'false');
    });
    els.btnWrong.classList.toggle('is-on', state.scope === 'wrong');
    els.orderSeq.classList.toggle('is-on', state.order !== 'shuffle');
    els.orderShuffle.classList.toggle('is-on', state.order === 'shuffle');
    els.orderSeq.setAttribute('aria-pressed', state.order !== 'shuffle' ? 'true' : 'false');
    els.orderShuffle.setAttribute('aria-pressed', state.order === 'shuffle' ? 'true' : 'false');
  }

  function updateWrongBadge() {
    var n = wrongSize();
    els.wrongCount.textContent = n;
    els.wrongCount.classList.toggle('has', n > 0);
    els.btnClearWrong.disabled = n === 0;
  }

  /* ---------- 出题 ---------- */

  function shuffle(arr) {
    for (var i = arr.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var t = arr[i]; arr[i] = arr[j]; arr[j] = t;
    }
    return arr;
  }

  function idsForScope(scope) {
    if (scope === 'all') return ITEMS.map(function (i) { return i.id; });
    if (scope === 'wrong') return wrongIds();
    var ids = [];
    DATA.sections.forEach(function (s) {
      if (s.id !== scope) return;
      s.topics.forEach(function (t) {
        t.items.forEach(function (it) { ids.push(it.id); });
      });
    });
    return ids;
  }

  function buildQueue(scope, order) {
    var ids = idsForScope(scope);
    if (order === 'shuffle') shuffle(ids);
    return ids;
  }

  function saveSession() {
    writeJSON(LS_SESSION, {
      scope: state.scope,
      order: state.order,
      queue: state.queue,
      idx: state.idx,
      records: state.records
    });
    writeJSON(LS_ORDER, state.order);
  }

  function startRound(scope, order) {
    clearTimeout(advanceTimer);
    state.scope = scope;
    state.order = order === 'shuffle' ? 'shuffle' : 'seq';
    state.queue = buildQueue(state.scope, state.order);
    state.idx = 0;
    state.records = [];
    state.status = 'idle';
    state.hintUsed = false;
    saveSession();
    syncActive();
    updateWrongBadge();
    updateChrome();
    render();
  }

  function currentItem() {
    var id = state.queue[state.idx];
    return id === undefined ? null : BY_ID[id];
  }

  /* ---------- 渲染 ---------- */

  function updateChrome() {
    var lab = scopeLabel(state.scope);
    els.scopeZh.textContent = lab.zh;
    els.scopeEn.textContent = lab.en;
    els.btnPrev.disabled = state.idx <= 0;

    var total = state.queue.length;
    if (total === 0) {
      els.statPos.textContent = '共 0 题';
      els.statAcc.textContent = '正确 0';
      els.statWrong.textContent = '错误 0';
      els.statRate.textContent = '正确率 —';
      els.bar.style.width = '0%';
      els.progress.setAttribute('aria-valuenow', '0');
      return;
    }

    var shown = Math.min(state.idx + 1, total);
    if (state.idx >= total) shown = total;
    var st = statsOf();
    els.statPos.textContent = '第 ' + shown + ' / ' + total + ' 题';
    els.statAcc.textContent = '正确 ' + st.correct;
    els.statWrong.textContent = '错误 ' + st.wrong;

    var doneCount = st.correct + st.wrong;
    var rate = doneCount ? Math.round((st.correct / doneCount) * 100) + '%' : '—';
    els.statRate.textContent = '正确率 ' + rate;

    var pct = total ? Math.round((state.idx / total) * 100) : 0;
    els.bar.style.width = pct + '%';
    els.progress.setAttribute('aria-valuenow', String(pct));
  }

  function clearFeedback() {
    els.feedback.hidden = true;
    els.feedback.className = 'feedback';
    els.feedback.innerHTML = '';
  }

  /* 把一道题置为“已作答”状态；用于刚作答以及回看上一题 */
  function applyAnswered(item, rec) {
    var isOk = rec.kind === 'correct';
    var hadFocus = document.activeElement === els.input;
    state.status = isOk ? 'correct' : 'wrong';
    state.hintUsed = !!rec.hint;

    els.input.value = rec.raw || '';
    els.input.readOnly = true;
    els.input.className = 'answer-input ' + (isOk ? 'is-ok' : 'is-bad');
    els.input.setAttribute('aria-invalid', isOk ? 'false' : 'true');

    els.btnSubmit.hidden = true;
    els.btnNext.hidden = false;
    els.btnNext.disabled = false;
    els.btnHint.disabled = true;
    els.btnReveal.disabled = true;
    els.enterTip.textContent = '按回车继续';

    if (rec.hint) {
      els.btnHint.textContent = '已提示';
      els.hintBox.innerHTML = '<span class="sk">' + escapeHtml(item.sk.text) + '</span>' +
        '<span class="hint-note">' + item.sk.words + ' 个单词 · ' + item.sk.letters + ' 个字母</span>';
      els.hintBox.hidden = false;
    } else {
      els.btnHint.textContent = '提示';
      els.hintBox.hidden = true;
      els.hintBox.innerHTML = '';
    }

    if (isOk) {
      showFeedback('ok', '<span class="fb-title">✓ 拼写正确</span><span class="fb-answer">' + escapeHtml(item.disp) + '</span>');
    } else {
      var title = rec.kind === 'revealed'
        ? (rec.raw ? '正确答案' : '未作答 · 正确答案')
        : '✗ 正确答案';
      showFeedback('bad', '<span class="fb-title">' + title + '</span><span class="fb-answer">' + escapeHtml(item.disp) + '</span><span class="fb-note">已收进错题本，答对后会自动移出</span>');
    }

    if (!hadFocus) els.btnNext.focus();
  }

  function render() {
    if (state.queue.length === 0) {
      renderEmptyWrong();
      return;
    }
    if (state.idx >= state.queue.length) {
      renderDone();
      return;
    }
    var item = currentItem();
    if (!item) { renderDone(); return; }

    els.doneCard.hidden = true;
    els.card.hidden = false;

    els.crumb.textContent = item.topic.zh + ' · ' + item.topic.en;
    els.prompt.textContent = item.zh;

    els.hintBox.hidden = true;
    els.hintBox.innerHTML = '';

    clearFeedback();
    els.input.disabled = false;
    els.input.readOnly = false;
    els.input.value = '';
    els.input.className = 'answer-input';
    els.input.setAttribute('aria-invalid', 'false');

    els.btnSubmit.hidden = false;
    els.btnSubmit.disabled = false;
    els.btnNext.hidden = true;
    els.btnNext.disabled = false;
    els.btnHint.hidden = false;
    els.btnHint.disabled = false;
    els.btnHint.textContent = '提示';
    els.btnReveal.hidden = false;
    els.btnReveal.disabled = false;
    els.enterTip.textContent = ENTER_IDLE_TIP;

    state.status = 'idle';
    state.hintUsed = false;

    var rec = state.records[state.idx];
    if (rec) {
      // 回看已作答的题目：还原当时的结果
      applyAnswered(item, rec);
      updateChrome();
      els.btnNext.focus();
      return;
    }

    updateChrome();

    // 移动端不强行唤起键盘：仅在非触屏设备上自动聚焦
    var touch = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
    if (!touch) els.input.focus();
  }

  function showFeedback(kind, html) {
    els.feedback.className = 'feedback ' + kind;
    els.feedback.innerHTML = html;
    els.feedback.hidden = false;
  }

  function renderDone() {
    els.card.hidden = true;
    els.doneCard.hidden = false;

    // 还原默认完成页结构
    els.doneBadge.hidden = false;
    els.doneTitle.textContent = '本轮完成';
    els.doneGrid.hidden = false;
    els.doneNote.hidden = false;
    els.btnAgain.hidden = false;
    els.btnAllShuffle.hidden = false;

    var total = state.queue.length;
    var st = statsOf();
    var c = st.correct;
    var w = st.wrong;
    var rate = (c + w) ? Math.round((c / (c + w)) * 100) + '%' : '—';
    var lab = scopeLabel(state.scope);

    els.doneScope.textContent = lab.zh + ' · ' + total + ' 题';
    els.doneTotal.textContent = total;
    els.doneCorrect.textContent = c;
    els.doneWrong.textContent = w;
    els.doneRate.textContent = rate;

    var remaining = wrongSize();
    if (remaining > 0) {
      els.doneNote.textContent = '错题本里现在有 ' + remaining + ' 个词，答对后会自动移出。';
      els.btnAgainWrong.hidden = false;
      els.btnAgainWrong.textContent = '重练错题（' + remaining + '）';
    } else {
      els.doneNote.textContent = w === 0 ? '全部答对，本轮的词都掌握了。' : '练习中出现的错题已全部订正，错题本已清空。';
      els.btnAgainWrong.hidden = true;
    }
    els.btnAgain.textContent = state.scope === 'wrong' ? '再练一遍' : '再练一轮';
    updateChrome();
    els.scopeZh.textContent = lab.zh;
    els.scopeEn.textContent = lab.en;
  }

  function renderEmptyWrong() {
    els.card.hidden = true;
    els.doneCard.hidden = false;

    els.doneBadge.hidden = true;
    els.doneTitle.textContent = '错题本还是空的';
    els.doneScope.textContent = '练习中答错的词会自动收进这里，之后答对会自动移出。';
    els.doneGrid.hidden = true;
    els.doneNote.hidden = true;
    els.btnAgainWrong.hidden = true;
    els.btnAgain.hidden = true;
    els.btnAllShuffle.hidden = false;
    els.btnAllShuffle.textContent = '随机练全部';
    updateChrome();
  }

  /* ---------- 判题 ---------- */

  function isCorrect(item, raw) {
    var a = normalize(raw, false);
    var b = normalize(raw, true);
    if (a && item.forms[a]) return true;
    if (b && item.forms[b]) return true;
    return false;
  }

  function addWrong(id) {
    wrongBook[id] = (wrongBook[id] || 0) + 1;
    writeJSON(LS_WRONG, wrongBook);
    updateWrongBadge();
  }

  function removeWrong(id) {
    if (wrongBook[id] === undefined) return false;
    delete wrongBook[id];
    writeJSON(LS_WRONG, wrongBook);
    updateWrongBadge();
    return true;
  }

  /* ---------- 交互 ---------- */

  function submitAnswer() {
    if (state.status !== 'idle') { next(); return; }
    var item = currentItem();
    if (!item) return;

    var raw = els.input.value.trim();
    if (!raw) {
      // 空着直接回车：自动展示答案，记为错题
      reveal(true);
      return;
    }

    if (isCorrect(item, raw)) {
      state.records[state.idx] = { kind: 'correct', raw: raw, hint: state.hintUsed };
      removeWrong(item.id);
      applyAnswered(item, state.records[state.idx]);

      saveSession();
      updateChrome();
      clearTimeout(advanceTimer);
      advanceTimer = setTimeout(next, 620);
    } else {
      state.records[state.idx] = { kind: 'wrong', raw: raw, hint: state.hintUsed };
      addWrong(item.id);
      applyAnswered(item, state.records[state.idx]);

      saveSession();
      updateChrome();
    }
  }

  function reveal(byEmptyEnter) {
    if (state.status !== 'idle') return;
    var item = currentItem();
    if (!item) return;

    var raw = byEmptyEnter ? '' : els.input.value.trim();
    state.records[state.idx] = { kind: 'revealed', raw: raw, hint: state.hintUsed };
    addWrong(item.id);
    applyAnswered(item, state.records[state.idx]);

    saveSession();
    updateChrome();
  }

  function showHint() {
    if (state.status !== 'idle' || state.hintUsed) return;
    var item = currentItem();
    if (!item) return;
    state.hintUsed = true;
    els.btnHint.disabled = true;
    els.btnHint.textContent = '已提示';

    els.hintBox.innerHTML = '<span class="sk">' + escapeHtml(item.sk.text) + '</span>' +
      '<span class="hint-note">' + item.sk.words + ' 个单词 · ' + item.sk.letters + ' 个字母</span>';
    els.hintBox.hidden = false;
    if (!els.input.readOnly) els.input.focus();
  }

  function next() {
    clearTimeout(advanceTimer);
    if (state.idx < state.queue.length) state.idx += 1;
    state.status = 'idle';
    state.hintUsed = false;
    saveSession();
    render();
  }

  function goPrev() {
    clearTimeout(advanceTimer);
    if (state.idx <= 0) return;
    state.idx -= 1;
    state.status = 'idle';
    state.hintUsed = false;
    saveSession();
    render();
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /* ---------- 事件绑定 ---------- */

  els.form.addEventListener('submit', function (e) {
    e.preventDefault();
    submitAnswer();
  });

  els.btnNext.addEventListener('click', function (e) {
    e.preventDefault();
    next();
  });

  els.btnHint.addEventListener('click', showHint);
  els.btnReveal.addEventListener('click', function () { reveal(false); });
  els.btnPrev.addEventListener('click', goPrev);

  els.btnRestart.addEventListener('click', function () {
    startRound(state.scope, state.order);
  });

  els.orderSeq.addEventListener('click', function () {
    if (state.order === 'seq') return;
    startRound(state.scope, 'seq');
  });

  els.orderShuffle.addEventListener('click', function () {
    if (state.order === 'shuffle') return;
    startRound(state.scope, 'shuffle');
  });

  els.btnWrong.addEventListener('click', function () {
    startRound('wrong', state.order);
  });

  els.btnClearWrong.addEventListener('click', function () {
    if (wrongSize() === 0) return;
    if (!window.confirm('确定清空错题本吗？清空后无法恢复。')) return;
    wrongBook = {};
    writeJSON(LS_WRONG, wrongBook);
    updateWrongBadge();
    if (state.scope === 'wrong') {
      startRound('wrong', state.order);
      return;
    }
    if (state.queue.length > 0 && state.idx >= state.queue.length) renderDone();
  });

  els.btnAgainWrong.addEventListener('click', function () {
    startRound('wrong', state.order);
  });

  els.btnAgain.addEventListener('click', function () {
    startRound(state.scope, state.order);
  });

  els.btnAllShuffle.addEventListener('click', function () {
    startRound('all', 'shuffle');
  });

  // 输入时清除“错误”配色，便于重新尝试（仅限尚未判定时）
  els.input.addEventListener('input', function () {
    if (state.status === 'idle') els.input.classList.remove('is-bad', 'is-ok');
  });

  /* ---------- 启动 ---------- */

  function restoreOrStart() {
    var saved = readJSON(LS_SESSION, null);
    var savedOrder = readJSON(LS_ORDER, 'seq');
    var order = savedOrder === 'shuffle' ? 'shuffle' : 'seq';

    if (saved && typeof saved === 'object' && Array.isArray(saved.queue) && saved.queue.length > 0) {
      var validQueue = saved.queue.every(function (id) { return !!BY_ID[id]; });
      var validScope = saved.scope === 'all' || saved.scope === 'wrong' || DATA.sections.some(function (s) { return s.id === saved.scope; });
      var idx = Number(saved.idx);
      if (validQueue && validScope && isFinite(idx) && idx >= 0 && idx < saved.queue.length) {
        state.scope = saved.scope;
        state.order = saved.order === 'shuffle' ? 'shuffle' : 'seq';
        state.queue = saved.queue;
        state.idx = idx;
        var recs = [];
        if (Array.isArray(saved.records)) {
          for (var i = 0; i < saved.queue.length; i++) {
            var r = saved.records[i];
            if (r && (r.kind === 'correct' || r.kind === 'wrong' || r.kind === 'revealed')) {
              recs[i] = {
                kind: r.kind,
                raw: typeof r.raw === 'string' ? r.raw : '',
                hint: !!r.hint
              };
            }
          }
        }
        state.records = recs;
        state.status = 'idle';
        state.hintUsed = false;
        syncActive();
        updateWrongBadge();
        render();
        return;
      }
      if (validQueue && validScope && isFinite(idx) && idx >= saved.queue.length) {
        // 上一轮已经完成，直接按同一范围重新开始
        startRound(saved.scope, saved.order === 'shuffle' ? 'shuffle' : 'seq');
        return;
      }
    }
    startRound('all', order);
  }

  renderScopeList();
  updateWrongBadge();
  restoreOrStart();
})();
