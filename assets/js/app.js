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
          pos: raw.pos || '',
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
  var LS_HISTORY = 'vocab.history.v1';
  var LS_LAST = 'vocab.last.v1';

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

  // 历史错题：独立于错题本，答对也不会删除，永远累计错误次数
  var storedHistory = readJSON(LS_HISTORY, null);
  var historyBook = storedHistory;
  var historyWasSeeded = !!(historyBook && typeof historyBook === 'object' && Object.prototype.toString.call(historyBook) !== '[object Array]');
  if (!historyWasSeeded) historyBook = {};

  // 兼容旧数据：仅在从未保存过历史记录时，用错题本的次数初始化一次；
  // 之后即便用户手动移除了某条历史，刷新也不会被重新写回
  (function seedHistory() {
    if (historyWasSeeded) return;
    Object.keys(wrongBook).forEach(function (k) {
      if (historyBook[k] || !BY_ID[k]) return;
      var n = Number(wrongBook[k]) || 0;
      if (n > 0) historyBook[k] = { n: n, t: 0 };
    });
    writeJSON(LS_HISTORY, historyBook);
  })();

  function wrongEntries() {
    var list = [];
    Object.keys(wrongBook).forEach(function (k) {
      var id = Number(k);
      var item = BY_ID[id];
      var n = Number(wrongBook[k]) || 0;
      if (!item || n <= 0) return;
      list.push({ id: id, zh: item.zh, pos: item.pos || '', en: item.disp, n: n });
    });
    list.sort(function (a, b) {
      if (b.n !== a.n) return b.n - a.n;
      return a.id - b.id;
    });
    return list;
  }

  function wrongIds() {
    return Object.keys(wrongBook).map(Number).filter(function (id) { return !!BY_ID[id]; }).sort(function (a, b) { return a - b; });
  }
  function wrongSize() { return wrongIds().length; }

  function historyEntries() {
    var list = [];
    Object.keys(historyBook).forEach(function (k) {
      var id = Number(k);
      var item = BY_ID[id];
      var rec = historyBook[k];
      if (!item || !rec) return;
      var n = Number(rec.n) || 0;
      if (n <= 0) return;
      list.push({
        id: id,
        zh: item.zh,
        pos: item.pos || '',
        en: item.disp,
        n: n,
        t: Number(rec.t) || 0
      });
    });
    return list;
  }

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
  var toastTimer = null;
  var ENTER_IDLE_TIP = '回车提交 · 留空回车看答案';
  var histSort = 'count';
  var histQuery = '';
  var wrongQuery = '';
  var lastFocusBeforeModal = null;
  var removeTargetId = null;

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
    wrongModal: $('wrongModal'),
    wrongSummary: $('wrongSummary'),
    wrongSearch: $('wrongSearch'),
    wrongList: $('wrongList'),
    btnWrongClose: $('btnWrongClose'),
    btnWrongPractice: $('btnWrongPractice'),
    btnWrongExport: $('btnWrongExport'),
    btnWrongClear: $('btnWrongClear'),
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
    posTag: $('posTag'),
    hintBox: $('hintBox'),
    form: $('answerForm'),
    input: $('answerInput'),
    btnSubmit: $('btnSubmit'),
    btnNext: $('btnNext'),
    feedback: $('feedback'),
    btnHint: $('btnHint'),
    btnReveal: $('btnReveal'),
    btnPrev: $('btnPrev'),
    btnAddWrong: $('btnAddWrong'),
    btnRemove: $('btnRemove'),
    removeMenu: $('removeMenu'),
    removeWord: $('removeWord'),
    optWrongRow: $('optWrongRow'),
    optWrong: $('optWrong'),
    optWrongNote: $('optWrongNote'),
    optHistoryRow: $('optHistoryRow'),
    optHistory: $('optHistory'),
    optHistoryNote: $('optHistoryNote'),
    btnRemoveConfirm: $('btnRemoveConfirm'),
    btnRemoveCancel: $('btnRemoveCancel'),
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
    btnAllShuffle: $('btnAllShuffle'),
    btnHistory: $('btnHistory'),
    histCount: $('histCount'),
    resumeBanner: $('resumeBanner'),
    resumeText: $('resumeText'),
    historyModal: $('historyModal'),
    histSummary: $('histSummary'),
    histSearch: $('histSearch'),
    histList: $('histList'),
    histSortCount: $('histSortCount'),
    histSortRecent: $('histSortRecent'),
    btnHistClose: $('btnHistClose'),
    btnHistExport: $('btnHistExport'),
    btnHistClear: $('btnHistClear'),
    toast: $('toast')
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
    updateRemoveBtn();
    if (!els.wrongModal.hidden) renderWrongBook();
  }

  function updateHistoryBadge() {
    var n = historyEntries().length;
    els.histCount.textContent = n;
    els.histCount.classList.toggle('has', n > 0);
    updateRemoveBtn();
  }

  function showToast(msg) {
    els.toast.textContent = msg;
    els.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { els.toast.hidden = true; }, 2600);
  }

  /* ---------- 上次进度快照 ---------- */

  function cleanRecords(records, len) {
    var out = [];
    if (Array.isArray(records)) {
      for (var i = 0; i < len; i++) {
        var r = records[i];
        if (r && (r.kind === 'correct' || r.kind === 'wrong' || r.kind === 'revealed')) {
          out[i] = {
            kind: r.kind,
            raw: typeof r.raw === 'string' ? r.raw : '',
            hint: !!r.hint
          };
        }
      }
    }
    return out;
  }

  function hasProgress(s) {
    if (!s || !Array.isArray(s.queue) || s.queue.length === 0) return false;
    if (s.idx >= s.queue.length) return false;
    if (s.idx > 0) return true;
    if (Array.isArray(s.records)) {
      for (var i = 0; i < s.records.length; i++) {
        if (s.records[i]) return true;
      }
    }
    return false;
  }

  function snapshotCurrent() {
    return {
      scope: state.scope,
      order: state.order,
      queue: state.queue.slice(),
      idx: state.idx,
      records: state.records.slice(),
      at: Date.now()
    };
  }

  function validSnapshot(s) {
    if (!s || typeof s !== 'object') return false;
    if (!Array.isArray(s.queue) || s.queue.length === 0) return false;
    if (s.scope !== 'all' && s.scope !== 'wrong' && !DATA.sections.some(function (sec) { return sec.id === s.scope; })) return false;
    if (!s.queue.every(function (id) { return !!BY_ID[id]; })) return false;
    var idx = Number(s.idx);
    return isFinite(idx) && idx >= 0 && idx < s.queue.length;
  }

  function loadLastValid() {
    var snap = readJSON(LS_LAST, null);
    if (!validSnapshot(snap)) return null;
    snap.idx = Number(snap.idx);
    return snap;
  }

  function updateResumeBanner() {
    var snap = loadLastValid();
    if (!snap) {
      els.resumeBanner.hidden = true;
      return;
    }
    var lab = scopeLabel(snap.scope);
    els.resumeText.textContent = '继续上次进度：' + lab.zh + ' · 第 ' + (snap.idx + 1) + ' / ' + snap.queue.length + ' 题';
    els.resumeBanner.hidden = false;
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
    // 开始新一轮之前，先把当前未完成的进度存成“上次进度”，随时可以继续
    if (hasProgress(state)) writeJSON(LS_LAST, snapshotCurrent());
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
    updateResumeBanner();
    updateChrome();
    render();
  }

  function resumeLast() {
    var snap = loadLastValid();
    if (!snap) {
      updateResumeBanner();
      return;
    }
    var prev = hasProgress(state) ? snapshotCurrent() : null;
    state.scope = snap.scope;
    state.order = snap.order === 'shuffle' ? 'shuffle' : 'seq';
    state.queue = snap.queue;
    state.idx = snap.idx;
    state.records = cleanRecords(snap.records, snap.queue.length);
    state.status = 'idle';
    state.hintUsed = false;
    if (prev) writeJSON(LS_LAST, prev);
    else { try { window.localStorage.removeItem(LS_LAST); } catch (e) {} }
    saveSession();
    syncActive();
    updateWrongBadge();
    updateResumeBanner();
    updateChrome();
    render();
    showToast('已接着上次进度：第 ' + (state.idx + 1) + ' / ' + state.queue.length + ' 题');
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
    updateRemoveBtn();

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
      showFeedback('ok', '<span class="fb-title">✓ 拼写正确</span><span class="fb-answer">' + posTagHtml(item) + escapeHtml(item.disp) + '</span>');
    } else {
      var title = rec.kind === 'revealed'
        ? (rec.raw ? '正确答案' : '未作答 · 正确答案')
        : '✗ 正确答案';
      showFeedback('bad', '<span class="fb-title">' + title + '</span><span class="fb-answer">' + posTagHtml(item) + escapeHtml(item.disp) + '</span><span class="fb-note">' + wrongFeedbackNoteText(item) + '</span>');
    }

    if (!hadFocus) els.btnNext.focus();
  }

  function render() {
    closeRemoveMenu(false);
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
    els.posTag.textContent = item.pos || '';
    els.posTag.hidden = !item.pos;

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

    // 同步累计到历史错题（永久保留，答对也不清除）
    var h = historyBook[id];
    if (!h || typeof h !== 'object') h = { n: 0, t: 0 };
    h.n = (Number(h.n) || 0) + 1;
    h.t = Date.now();
    historyBook[id] = h;
    writeJSON(LS_HISTORY, historyBook);

    updateWrongBadge();
    updateHistoryBadge();
    if (!els.historyModal.hidden) renderHistory();
  }

  function removeWrong(id) {
    if (wrongBook[id] === undefined) return false;
    delete wrongBook[id];
    writeJSON(LS_WRONG, wrongBook);
    updateWrongBadge();
    return true;
  }

  /* ---------- 将当前词移出错题（二级菜单） ---------- */

  function removeStateOf(item) {
    if (!item) return { inWrong: false, wrongN: 0, histN: 0 };
    var inWrong = wrongBook[item.id] !== undefined;
    var h = historyBook[item.id];
    return {
      inWrong: inWrong,
      wrongN: inWrong ? (Number(wrongBook[item.id]) || 0) : 0,
      histN: h ? (Number(h.n) || 0) : 0
    };
  }

  function canRemove(item) {
    if (!item || state.idx >= state.queue.length) return false;
    var st = removeStateOf(item);
    return st.inWrong || st.histN > 0;
  }

  function wrongFeedbackNoteText(item) {
    return wrongBook[item.id] !== undefined
      ? '已收进错题本，答对后会自动移出'
      : '已从错题本移出';
  }

  function refreshFeedbackNote(item) {
    if (!item) return;
    var note = els.feedback.querySelector('.fb-note');
    if (!note) return;
    var rec = state.records[state.idx];
    if (!rec || rec.kind === 'correct') return;
    note.textContent = wrongFeedbackNoteText(item);
  }

  function updateRemoveBtn() {
    var item = currentItem();
    var ok = canRemove(item);
    var active = !!item && state.idx < state.queue.length;
    var inWrong = active && wrongBook[item.id] !== undefined;

    els.btnRemove.hidden = !ok;
    els.btnRemove.disabled = !ok;
    els.btnRemove.title = '把当前词从错题本或历史错题中移除';

    var canAdd = active && !inWrong;
    els.btnAddWrong.hidden = !canAdd;
    els.btnAddWrong.disabled = !canAdd;
    els.btnAddWrong.title = '把当前词加入错题本';

    if (!ok && !els.removeMenu.hidden) closeRemoveMenu(false);
  }

  /* ---------- 将当前词加入错题本 ---------- */

  function addToWrongManual() {
    var item = currentItem();
    if (!item || state.idx >= state.queue.length) return;
    if (wrongBook[item.id] !== undefined) return;

    // 手动加入：不计为一次新错误，也不写入历史错题；
    // 若历史错题里已有累计次数，就沿用该次数作为错题本里的初始错误次数
    var h = historyBook[item.id];
    var n = Math.max(1, (h && Number(h.n)) || 0);
    wrongBook[item.id] = n;
    writeJSON(LS_WRONG, wrongBook);

    updateWrongBadge();
    updateChrome();
    refreshFeedbackNote(item);
    showToast('已加入错题本：' + item.zh);

    var touch = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
    if (!touch && !els.btnRemove.hidden && !els.btnRemove.disabled) {
      els.btnRemove.focus();
    } else if (!touch && !els.input.readOnly) {
      els.input.focus();
    }
  }

  function updateRemoveConfirm() {
    var any = (els.optWrong.checked && !els.optWrong.disabled) ||
      (els.optHistory.checked && !els.optHistory.disabled);
    els.btnRemoveConfirm.disabled = !any;
  }

  function positionRemoveMenu() {
    if (els.removeMenu.hidden) return;
    var r = els.btnRemove.getBoundingClientRect();
    var mw = els.removeMenu.offsetWidth;
    var mh = els.removeMenu.offsetHeight;
    var vw = window.innerWidth;
    var vh = window.innerHeight;
    var margin = 8;
    var left = r.left + r.width / 2 - mw / 2;
    left = Math.max(margin, Math.min(left, vw - mw - margin));
    // 优先展开在按钮（及其所在操作行）下方，下方放不下再翻到上方
    var bottom = r.bottom;
    var row = els.btnRemove.parentNode;
    if (row && row.getBoundingClientRect) bottom = Math.max(bottom, row.getBoundingClientRect().bottom);
    var top = bottom + 8;
    if (top + mh > vh - margin) {
      top = r.top - mh - 8;
      if (top < margin) top = Math.max(margin, vh - mh - margin);
    }
    els.removeMenu.style.left = Math.round(left) + 'px';
    els.removeMenu.style.top = Math.round(top) + 'px';
  }

  function openRemoveMenu() {
    var item = currentItem();
    if (!item) return;
    var st = removeStateOf(item);
    if (!st.inWrong && st.histN <= 0) {
      showToast('当前词不在错题本或历史错题中');
      return;
    }
    removeTargetId = item.id;
    els.removeWord.textContent = item.zh + ' · ' + item.disp;

    els.optWrong.checked = st.inWrong;
    els.optWrong.disabled = !st.inWrong;
    els.optWrongRow.classList.toggle('is-disabled', !st.inWrong);
    els.optWrongNote.textContent = st.inWrong
      ? '错题本内 · 错误 ' + st.wrongN + ' 次，重练错题时不再出现'
      : '当前错题本里没有这个词';

    var inHist = st.histN > 0;
    els.optHistory.checked = inHist;
    els.optHistory.disabled = !inHist;
    els.optHistoryRow.classList.toggle('is-disabled', !inHist);
    els.optHistoryNote.textContent = inHist
      ? '累计错误 ' + st.histN + ' 次 · 导出 Word 将不再包含'
      : '没有历史错题记录';

    updateRemoveConfirm();
    els.removeMenu.hidden = false;
    els.btnRemove.setAttribute('aria-expanded', 'true');
    positionRemoveMenu();
    var first = !els.optWrong.disabled ? els.optWrong : els.optHistory;
    try { first.focus({ preventScroll: true }); } catch (e) { first.focus(); }
  }

  function closeRemoveMenu(restoreFocus) {
    if (els.removeMenu.hidden) return;
    els.removeMenu.hidden = true;
    els.btnRemove.setAttribute('aria-expanded', 'false');
    removeTargetId = null;
    if (!restoreFocus) return;
    if (!els.btnRemove.hidden && !els.btnRemove.disabled) els.btnRemove.focus();
    else if (!els.btnAddWrong.hidden && !els.btnAddWrong.disabled) els.btnAddWrong.focus();
    else if (!els.btnNext.hidden) els.btnNext.focus();
    else if (!els.input.readOnly) els.input.focus();
  }

  function confirmRemove() {
    var id = removeTargetId;
    if (id === null || !BY_ID[id]) { closeRemoveMenu(false); return; }
    var item = BY_ID[id];
    var doWrong = els.optWrong.checked && !els.optWrong.disabled && wrongBook[id] !== undefined;
    var doHist = els.optHistory.checked && !els.optHistory.disabled && !!historyBook[id];
    if (!doWrong && !doHist) { updateRemoveConfirm(); return; }

    var parts = [];
    if (doWrong) {
      delete wrongBook[id];
      writeJSON(LS_WRONG, wrongBook);
      parts.push('错题本');
    }
    if (doHist) {
      delete historyBook[id];
      writeJSON(LS_HISTORY, historyBook);
      parts.push('历史错题');
      if (!els.historyModal.hidden) renderHistory();
    }

    if (doWrong) updateWrongBadge();
    if (doHist) updateHistoryBadge();
    closeRemoveMenu(false);

    // 正在练习错题本时，把已移出错题本的当前词从本轮队列中摘掉，直接看下一题
    var dropFromRound = doWrong && state.scope === 'wrong' && state.queue[state.idx] === id;
    if (dropFromRound) {
      state.queue.splice(state.idx, 1);
      state.records.splice(state.idx, 1);
      state.status = 'idle';
      state.hintUsed = false;
      saveSession();
      render();
    } else {
      updateRemoveBtn();
      updateChrome();
      refreshFeedbackNote(item);

      if (!els.btnRemove.hidden && !els.btnRemove.disabled) {
        els.btnRemove.focus();
      } else if (!els.btnAddWrong.hidden && !els.btnAddWrong.disabled) {
        els.btnAddWrong.focus();
      } else if (!els.btnNext.hidden) {
        els.btnNext.focus();
      } else {
        var touch = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
        if (!touch && !els.input.readOnly) els.input.focus();
      }
    }
    showToast('已移出' + parts.join('和') + '：' + item.zh);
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
    if (state.idx < state.queue.length) state.idx += 1;
    state.status = 'idle';
    state.hintUsed = false;
    saveSession();
    render();
  }

  function goPrev() {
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

  function posTagHtml(item) {
    return (item && item.pos) ? '<span class="pos-tag">' + escapeHtml(item.pos) + '</span>' : '';
  }

  /* ---------- 历史错题面板 ---------- */

  function sortHistory(list) {
    return list.sort(function (a, b) {
      if (histSort === 'recent') {
        if (b.t !== a.t) return b.t - a.t;
        if (b.n !== a.n) return b.n - a.n;
      } else {
        if (b.n !== a.n) return b.n - a.n;
        if (b.t !== a.t) return b.t - a.t;
      }
      return a.id - b.id;
    });
  }

  function makeVocabRow(e, i) {
    var row = document.createElement('div');
    row.className = 'hist-item';

    var no = document.createElement('span');
    no.className = 'hist-no';
    no.textContent = String(i + 1);

    var words = document.createElement('div');
    words.className = 'hist-words';
    var zh = document.createElement('div');
    zh.className = 'hist-zh';
    zh.textContent = e.zh;
    if (e.pos) {
      var posEl = document.createElement('span');
      posEl.className = 'pos-tag';
      posEl.textContent = e.pos;
      zh.appendChild(posEl);
    }
    var en = document.createElement('div');
    en.className = 'hist-en';
    en.textContent = e.en;
    words.appendChild(zh);
    words.appendChild(en);

    var cnt = document.createElement('span');
    cnt.className = 'hist-count';
    cnt.textContent = '×' + e.n;
    cnt.title = '错误 ' + e.n + ' 次';

    row.appendChild(no);
    row.appendChild(words);
    row.appendChild(cnt);
    return row;
  }

  function renderHistory() {
    var all = historyEntries();
    var sum = all.reduce(function (acc, e) { return acc + e.n; }, 0);
    els.histSummary.textContent = all.length
      ? '共 ' + all.length + ' 个词 · 累计错误 ' + sum + ' 次'
      : '还没有错题记录';

    var isCount = histSort === 'count';
    els.histSortCount.classList.toggle('is-on', isCount);
    els.histSortRecent.classList.toggle('is-on', !isCount);
    els.histSortCount.setAttribute('aria-pressed', isCount ? 'true' : 'false');
    els.histSortRecent.setAttribute('aria-pressed', isCount ? 'false' : 'true');

    els.btnHistExport.disabled = all.length === 0;
    els.btnHistClear.disabled = all.length === 0;

    var list = sortHistory(all.slice());
    var q = histQuery.trim().toLowerCase();
    if (q) {
      list = list.filter(function (e) {
        return e.zh.toLowerCase().indexOf(q) !== -1 || e.en.toLowerCase().indexOf(q) !== -1;
      });
    }

    els.histList.innerHTML = '';
    if (all.length === 0) {
      els.histList.innerHTML = '<div class="hist-empty">还没有历史错题。<br>练习中答错或查看答案的词会自动记录在这里，并累计错误次数。</div>';
      return;
    }
    if (list.length === 0) {
      els.histList.innerHTML = '<div class="hist-empty">没有匹配「' + escapeHtml(histQuery.trim()) + '」的词。</div>';
      return;
    }

    var frag = document.createDocumentFragment();
    list.forEach(function (e, i) {
      frag.appendChild(makeVocabRow(e, i));
    });
    els.histList.appendChild(frag);
  }

  /* ---------- 错题本（查看 / 导出 / 重练） ---------- */

  function renderWrongBook() {
    var all = wrongEntries();
    var sum = all.reduce(function (acc, e) { return acc + e.n; }, 0);
    els.wrongSummary.textContent = all.length
      ? '共 ' + all.length + ' 个词 · 累计错误 ' + sum + ' 次'
      : '错题本还是空的';

    var has = all.length > 0;
    els.btnWrongPractice.disabled = !has;
    els.btnWrongExport.disabled = !has;
    els.btnWrongClear.disabled = !has;

    var list = all;
    var q = wrongQuery.trim().toLowerCase();
    if (q) {
      list = all.filter(function (e) {
        return e.zh.toLowerCase().indexOf(q) !== -1 || e.en.toLowerCase().indexOf(q) !== -1;
      });
    }

    els.wrongList.innerHTML = '';
    if (!has) {
      els.wrongList.innerHTML = '<div class="hist-empty">错题本还是空的。<br>练习中答错或查看答案的词会自动收进这里，之后答对会自动移出。</div>';
      return;
    }
    if (list.length === 0) {
      els.wrongList.innerHTML = '<div class="hist-empty">没有匹配「' + escapeHtml(wrongQuery.trim()) + '」的词。</div>';
      return;
    }

    var frag = document.createDocumentFragment();
    list.forEach(function (e, i) {
      frag.appendChild(makeVocabRow(e, i));
    });
    els.wrongList.appendChild(frag);
  }

  function openWrongBook() {
    if (!els.historyModal.hidden) closeHistory();
    lastFocusBeforeModal = document.activeElement;
    clearTimeout(toastTimer);
    els.toast.hidden = true;
    closeRemoveMenu(false);
    els.wrongSearch.value = wrongQuery;
    renderWrongBook();
    els.wrongModal.hidden = false;
    document.body.classList.add('modal-open');
    els.btnWrongClose.focus();
  }

  function closeWrongBook() {
    if (els.wrongModal.hidden) return;
    els.wrongModal.hidden = true;
    document.body.classList.remove('modal-open');
    if (lastFocusBeforeModal && lastFocusBeforeModal.focus) {
      try { lastFocusBeforeModal.focus(); } catch (e) {}
    }
    lastFocusBeforeModal = null;
  }

  function clearWrongBook() {
    if (wrongSize() === 0) return;
    if (!window.confirm('确定清空错题本吗？清空后无法恢复。')) return;
    wrongBook = {};
    writeJSON(LS_WRONG, wrongBook);
    updateWrongBadge();
    refreshFeedbackNote(currentItem());
    if (state.scope === 'wrong') {
      startRound('wrong', state.order);
      return;
    }
    if (state.queue.length > 0 && state.idx >= state.queue.length) renderDone();
  }

  function openHistory() {
    if (!els.wrongModal.hidden) closeWrongBook();
    lastFocusBeforeModal = document.activeElement;
    clearTimeout(toastTimer);
    els.toast.hidden = true;
    closeRemoveMenu(false);
    els.histSearch.value = histQuery;
    renderHistory();
    els.historyModal.hidden = false;
    document.body.classList.add('modal-open');
    els.btnHistClose.focus();
  }

  function closeHistory() {
    if (els.historyModal.hidden) return;
    els.historyModal.hidden = true;
    document.body.classList.remove('modal-open');
    if (lastFocusBeforeModal && lastFocusBeforeModal.focus) {
      try { lastFocusBeforeModal.focus(); } catch (e) {}
    }
    lastFocusBeforeModal = null;
  }

  /* ---------- 导出 Word（纯前端生成标准 .docx） ---------- */

  function pad2(n) { return n < 10 ? '0' + n : String(n); }

  function fmtDateTime(d) {
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' +
      pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }

  function fmtDateCompact(d) {
    return String(d.getFullYear()) + pad2(d.getMonth() + 1) + pad2(d.getDate());
  }

  function xmlEscape(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  var CRC_TABLE = (function () {
    var table = new Uint32Array(256);
    for (var i = 0; i < 256; i++) {
      var c = i;
      for (var k = 0; k < 8; k++) {
        c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      }
      table[i] = c >>> 0;
    }
    return table;
  })();

  function crc32(bytes) {
    var crc = 0xFFFFFFFF;
    for (var i = 0; i < bytes.length; i++) {
      crc = CRC_TABLE[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
    }
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }

  // 无压缩（store）方式打包 ZIP，供 .docx 使用；不依赖任何外部库
  function zipStore(files) {
    var encoder = new TextEncoder();
    var now = new Date();
    var dosTime = ((now.getHours() & 31) << 11) | ((now.getMinutes() & 63) << 5) | ((now.getSeconds() >> 1) & 31);
    var dosDate = (((now.getFullYear() - 1980) & 127) << 9) | (((now.getMonth() + 1) & 15) << 5) | (now.getDate() & 31);

    function u16(v) { return [v & 255, (v >>> 8) & 255]; }
    function u32(v) { return [v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255]; }

    var chunks = [];
    var central = [];
    var offset = 0;

    files.forEach(function (f) {
      var name = encoder.encode(f.name);
      var data = typeof f.data === 'string' ? encoder.encode(f.data) : f.data;
      var crc = crc32(data);
      var header = [].concat(
        u32(0x04034b50), u16(20), u16(0x0800), u16(0), u16(dosTime), u16(dosDate),
        u32(crc), u32(data.length), u32(data.length), u16(name.length), u16(0)
      );
      var head = new Uint8Array(header);
      chunks.push(head, name, data);
      central.push({ name: name, crc: crc, size: data.length, offset: offset });
      offset += head.length + name.length + data.length;
    });

    var cdStart = offset;
    var cdChunks = [];
    central.forEach(function (c) {
      var header = [].concat(
        u32(0x02014b50), u16(20), u16(20), u16(0x0800), u16(0), u16(dosTime), u16(dosDate),
        u32(c.crc), u32(c.size), u32(c.size), u16(c.name.length), u16(0), u16(0), u16(0), u16(0),
        u32(0), u32(c.offset)
      );
      var head = new Uint8Array(header);
      cdChunks.push(head, c.name);
      offset += head.length + c.name.length;
    });
    var cdSize = offset - cdStart;

    var eocd = new Uint8Array([].concat(
      u32(0x06054b50), u16(0), u16(0), u16(central.length), u16(central.length),
      u32(cdSize), u32(cdStart), u16(0)
    ));

    var out = new Uint8Array(offset + eocd.length);
    var pos = 0;
    chunks.forEach(function (c) { out.set(c, pos); pos += c.length; });
    cdChunks.forEach(function (c) { out.set(c, pos); pos += c.length; });
    out.set(eocd, pos);
    return out;
  }

  var DOCX_FONT = '<w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="微软雅黑" w:cs="Calibri"/>';

  function wordRun(text, o) {
    o = o || {};
    var rPr = DOCX_FONT;
    if (o.bold) rPr += '<w:b/><w:bCs/>';
    if (o.color) rPr += '<w:color w:val="' + o.color + '"/>';
    var size = o.size || 20;
    rPr += '<w:sz w:val="' + size + '"/><w:szCs w:val="' + size + '"/>';
    return '<w:r><w:rPr>' + rPr + '</w:rPr><w:t xml:space="preserve">' + xmlEscape(text) + '</w:t></w:r>';
  }

  function wordPara(runsXml, o) {
    o = o || {};
    var pPr = '<w:pPr>' +
      '<w:spacing w:before="' + (o.before || 0) + '" w:after="' + (o.after != null ? o.after : 80) + '"/>' +
      (o.align ? '<w:jc w:val="' + o.align + '"/>' : '') +
      '</w:pPr>';
    return '<w:p>' + pPr + runsXml + '</w:p>';
  }

  function wordCell(text, width, o) {
    o = o || {};
    var tcPr = '<w:tcPr><w:tcW w:w="' + width + '" w:type="dxa"/>' +
      (o.fill ? '<w:shd w:val="clear" w:color="auto" w:fill="' + o.fill + '"/>' : '') +
      '<w:vAlign w:val="center"/></w:tcPr>';
    var p = '<w:p><w:pPr><w:spacing w:before="40" w:after="40"/>' +
      '<w:jc w:val="' + (o.align || 'left') + '"/></w:pPr>' +
      wordRun(text, { bold: o.bold, color: o.color, size: o.size || 20 }) + '</w:p>';
    return '<w:tc>' + tcPr + p + '</w:tc>';
  }

  function buildVocabDocx(entries, now, opts) {
    opts = opts || {};
    var sum = entries.reduce(function (acc, e) { return acc + e.n; }, 0);
    var cols = [
      { label: '序号', w: 700, align: 'center' },
      { label: '中文', w: 2600, align: 'left' },
      { label: '词性', w: 900, align: 'center' },
      { label: '英文', w: 4038, align: 'left' },
      { label: '错误次数', w: 1400, align: 'center' }
    ];

    var title = wordPara(wordRun(opts.title || '词汇列表', { bold: true, size: 34, color: '1A1F29' }), { after: 100 });
    var meta = wordPara(wordRun('导出时间：' + fmtDateTime(now) + ' · 共 ' + entries.length + ' 个词 · 累计错误 ' + sum + ' 次', { size: 19, color: '5B6472' }), { after: 40 });
    var note = wordPara(wordRun(opts.note || '', { size: 18, color: '7A8494' }), { after: 160 });

    var tblPr = '<w:tblPr>' +
      '<w:tblW w:w="9638" w:type="dxa"/>' +
      '<w:jc w:val="center"/>' +
      '<w:tblBorders>' +
      ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(function (side) {
        return '<w:' + side + ' w:val="single" w:sz="4" w:space="0" w:color="D5DCE6"/>';
      }).join('') +
      '</w:tblBorders>' +
      '<w:tblLayout w:type="fixed"/>' +
      '<w:tblCellMar>' +
      '<w:top w:w="60" w:type="dxa"/><w:left w:w="110" w:type="dxa"/>' +
      '<w:bottom w:w="60" w:type="dxa"/><w:right w:w="110" w:type="dxa"/>' +
      '</w:tblCellMar>' +
      '<w:tblLook w:val="04A0" w:firstRow="1" w:lastRow="0" w:firstColumn="0" w:lastColumn="0" w:noHBand="0" w:noVBand="1"/>' +
      '</w:tblPr>';

    var grid = '<w:tblGrid>' + cols.map(function (c) { return '<w:gridCol w:w="' + c.w + '"/>'; }).join('') + '</w:tblGrid>';

    var headerRow = '<w:tr><w:trPr><w:cantSplit/><w:tblHeader/></w:trPr>' +
      cols.map(function (c) {
        return wordCell(c.label, c.w, { bold: true, color: 'FFFFFF', size: 20, align: 'center', fill: '2F6FED' });
      }).join('') + '</w:tr>';

    var bodyRows = entries.map(function (e, i) {
      var fill = i % 2 === 1 ? 'F5F8FD' : '';
      return '<w:tr><w:trPr><w:cantSplit/></w:trPr>' +
        wordCell(String(i + 1), cols[0].w, { size: 19, color: '6B7280', align: 'center', fill: fill }) +
        wordCell(e.zh, cols[1].w, { size: 21, bold: true, color: '1F2328', align: 'left', fill: fill }) +
        wordCell(e.pos || '', cols[2].w, { size: 19, color: '5B6472', align: 'center', fill: fill }) +
        wordCell(e.en, cols[3].w, { size: 20, color: '2B3340', align: 'left', fill: fill }) +
        wordCell(String(e.n), cols[4].w, { size: 20, bold: true, color: 'C02626', align: 'center', fill: fill }) +
        '</w:tr>';
    }).join('');

    var table = '<w:tbl>' + tblPr + grid + headerRow + bodyRows + '</w:tbl>';

    var sectPr = '<w:sectPr>' +
      '<w:pgSz w:w="11906" w:h="16838"/>' +
      '<w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="720" w:footer="720" w:gutter="0"/>' +
      '</w:sectPr>';

    var doc = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      '<w:body>' + title + meta + note + table +
      '<w:p><w:pPr><w:spacing w:before="0" w:after="0"/></w:pPr></w:p>' +
      sectPr + '</w:body></w:document>';

    var contentTypes = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
      '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
      '</Types>';

    var rootRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
      '</Relationships>';

    var docRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
      '</Relationships>';

    var styles = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      '<w:docDefaults>' +
      '<w:rPrDefault><w:rPr>' + DOCX_FONT + '<w:sz w:val="21"/><w:szCs w:val="21"/><w:lang w:val="en-US" w:eastAsia="zh-CN"/></w:rPr></w:rPrDefault>' +
      '<w:pPrDefault><w:pPr><w:spacing w:after="80" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault>' +
      '</w:docDefaults>' +
      '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>' +
      '</w:styles>';

    return zipStore([
      { name: '[Content_Types].xml', data: contentTypes },
      { name: '_rels/.rels', data: rootRels },
      { name: 'word/document.xml', data: doc },
      { name: 'word/_rels/document.xml.rels', data: docRels },
      { name: 'word/styles.xml', data: styles }
    ]);
  }

  function downloadDocx(bytes, filename) {
    var blob = new Blob([bytes], {
      type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 5000);
  }

  var DOCX_NOTE_SUFFIX = '；词性标注为 n. 名词 / v. 动词 / adj. 形容词 / phr. 短语。';

  function exportHistoryDocx() {
    var entries = sortHistory(historyEntries());
    if (entries.length === 0) return;
    var now = new Date();
    var bytes;
    try {
      bytes = buildVocabDocx(entries, now, {
        title: '历史错题记录',
        note: '说明：错误次数为练习中答错或查看答案的累计次数' + DOCX_NOTE_SUFFIX
      });
    } catch (e) {
      showToast('导出失败，请重试');
      return;
    }
    var filename = '历史错题_' + fmtDateCompact(now) + '.docx';
    downloadDocx(bytes, filename);
    showToast('已导出 Word：' + filename);
  }

  function exportWrongDocx() {
    var entries = wrongEntries();
    if (entries.length === 0) return;
    var now = new Date();
    var bytes;
    try {
      bytes = buildVocabDocx(entries, now, {
        title: '错题本',
        note: '说明：错误次数为当前错题本内答错或查看答案的次数，答对后会移出错题本' + DOCX_NOTE_SUFFIX
      });
    } catch (e) {
      showToast('导出失败，请重试');
      return;
    }
    var filename = '错题本_' + fmtDateCompact(now) + '.docx';
    downloadDocx(bytes, filename);
    showToast('已导出 Word：' + filename);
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

  // 加入错题本 / 将当前词移出错题本或历史错题
  els.btnAddWrong.addEventListener('click', addToWrongManual);
  els.btnRemove.addEventListener('click', function () {
    if (els.removeMenu.hidden) openRemoveMenu();
    else closeRemoveMenu(true);
  });
  els.btnRemoveCancel.addEventListener('click', function () { closeRemoveMenu(true); });
  els.btnRemoveConfirm.addEventListener('click', confirmRemove);
  els.optWrong.addEventListener('change', updateRemoveConfirm);
  els.optHistory.addEventListener('change', updateRemoveConfirm);
  document.addEventListener('pointerdown', function (e) {
    if (els.removeMenu.hidden) return;
    var t = e.target;
    if (t && t.closest && (t.closest('#removeMenu') || t.closest('#btnRemove'))) return;
    closeRemoveMenu(false);
  }, true);
  window.addEventListener('resize', positionRemoveMenu);
  window.addEventListener('scroll', function () {
    if (!els.removeMenu.hidden) positionRemoveMenu();
  }, true);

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

  els.btnWrong.addEventListener('click', openWrongBook);

  els.btnClearWrong.addEventListener('click', clearWrongBook);

  // 错题本弹窗（查看 / 导出 / 重练）
  els.btnWrongClose.addEventListener('click', closeWrongBook);
  els.wrongModal.addEventListener('click', function (e) {
    if (e.target === els.wrongModal || e.target.classList.contains('modal-backdrop')) closeWrongBook();
  });
  els.wrongSearch.addEventListener('input', function () {
    wrongQuery = els.wrongSearch.value;
    renderWrongBook();
  });
  els.btnWrongPractice.addEventListener('click', function () {
    closeWrongBook();
    startRound('wrong', state.order);
  });
  els.btnWrongExport.addEventListener('click', exportWrongDocx);
  els.btnWrongClear.addEventListener('click', clearWrongBook);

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

  // 继续上次进度
  els.resumeBanner.addEventListener('click', resumeLast);

  // 历史错题
  els.btnHistory.addEventListener('click', openHistory);
  els.btnHistClose.addEventListener('click', closeHistory);
  els.historyModal.addEventListener('click', function (e) {
    if (e.target === els.historyModal || e.target.classList.contains('modal-backdrop')) closeHistory();
  });
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape') return;
    if (!els.removeMenu.hidden) { closeRemoveMenu(true); return; }
    if (!els.wrongModal.hidden) { closeWrongBook(); return; }
    if (!els.historyModal.hidden) closeHistory();
  });
  els.histSearch.addEventListener('input', function () {
    histQuery = els.histSearch.value;
    renderHistory();
  });
  els.histSortCount.addEventListener('click', function () {
    if (histSort === 'count') return;
    histSort = 'count';
    renderHistory();
  });
  els.histSortRecent.addEventListener('click', function () {
    if (histSort === 'recent') return;
    histSort = 'recent';
    renderHistory();
  });
  els.btnHistClear.addEventListener('click', function () {
    if (historyEntries().length === 0) return;
    if (!window.confirm('确定清空全部历史错题记录吗？清空后无法恢复。')) return;
    historyBook = {};
    writeJSON(LS_HISTORY, historyBook);
    updateHistoryBadge();
    refreshFeedbackNote(currentItem());
    renderHistory();
    showToast('历史错题记录已清空');
  });
  els.btnHistExport.addEventListener('click', exportHistoryDocx);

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
        var recs = cleanRecords(saved.records, saved.queue.length);
        var hadProgress = hasProgress({ queue: saved.queue, idx: idx, records: recs });
        state.scope = saved.scope;
        state.order = saved.order === 'shuffle' ? 'shuffle' : 'seq';
        state.queue = saved.queue;
        state.idx = idx;
        state.records = recs;
        state.status = 'idle';
        state.hintUsed = false;
        syncActive();
        updateWrongBadge();
        updateResumeBanner();
        render();
        if (hadProgress) {
          showToast('已接着上次进度：第 ' + (idx + 1) + ' / ' + saved.queue.length + ' 题');
        }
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
  updateHistoryBadge();
  restoreOrStart();
  updateResumeBanner();
})();
