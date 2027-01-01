(() => {
  const $ = (id) => document.getElementById(id);
  const SESSION_KEY = 'okfbench_session_id';
  const THEME_KEY = 'okfbench_theme';

  const MODES = ['okf', 'bm25', 'hybrid'];
  const MODE_META = {
    okf: {
      label: 'OKF concepts',
      short: 'OKF',
      desc: 'Finds relevant concept pages, then follows their Markdown links (up to 2 hops).',
    },
    bm25: {
      label: 'BM25 search',
      short: 'BM25',
      desc: 'Ranks longer corpus documents by keyword relevance (no dense vectors).',
    },
    hybrid: {
      label: 'Hybrid',
      short: 'Hybrid',
      desc: 'Alternates OKF concept pages and BM25 documents up to the source limit.',
    },
  };

  let sessionId = localStorage.getItem(SESSION_KEY) || '';
  let currentMode = 'okf';
  let busy = false;
  let lastQuestion = '';
  let selectedRunId = null;
  let elapsedTimer = null;

  // In-memory cache of full responses returned in this tab so clicking runs restores metrics + sources.
  const runCache = new Map();
  // Comparison map: normalized question -> Map(mode -> runData)
  const compareByQuestion = new Map();

  const messagesEl = $('messages');
  const emptyStateEl = $('empty-state');
  const belowSamplesEl = $('below-samples');
  const form = $('chat-form');
  const input = $('question');
  const askBtn = $('ask-btn');
  const compareBtn = $('compare-all');
  const clearBtn = $('clear-chat');
  const modeGroup = $('mode-group');
  const modeDescEl = $('mode-desc');
  const statusEl = $('status');
  const metricsEl = $('metrics');
  const metricsBadgeEl = $('metrics-badge');
  const comparisonWrapEl = $('comparison-wrap');
  const sourcesEl = $('sources');
  const sourcesCountEl = $('sources-count');
  const runsEl = $('runs');
  const runsCountEl = $('runs-count');
  const starterEl = $('starter-prompts');
  const sampleEl = $('sample-questions');
  const sampleDrawerEl = $('sample-questions-drawer');

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function normQ(q) {
    return String(q || '').trim().toLowerCase();
  }

  function setStatus(text, kind = '') {
    statusEl.textContent = text;
    statusEl.className = 'status-line' + (kind === 'err' ? ' err' : '');
  }

  function setBusy(state) {
    busy = state;
    askBtn.disabled = state;
    compareBtn.disabled = state;
    clearBtn.disabled = state;
    modeGroup.querySelectorAll('.seg-btn').forEach((b) => { b.disabled = state; });
    messagesEl.querySelectorAll('.link-btn').forEach((b) => { b.disabled = state; });
  }

  function setMode(mode) {
    if (!MODE_META[mode]) return;
    currentMode = mode;
    modeGroup.querySelectorAll('.seg-btn').forEach((btn) => {
      const active = btn.dataset.mode === mode;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-checked', String(active));
      btn.tabIndex = active ? 0 : -1;
    });
    modeDescEl.textContent = MODE_META[mode].desc;
  }

  function syncEmptyState() {
    const hasMessages = messagesEl.children.length > 0;
    emptyStateEl.hidden = hasMessages;
    belowSamplesEl.hidden = !hasMessages;
  }

  function formatAnswerHtml(rawText, sources) {
    const sourceIds = new Set((sources || []).map((s) => s.id));
    const inline = (line) => {
      let safe = escapeHtml(line);
      safe = safe.replace(/`([^`]+)`/g, '<code>$1</code>');
      safe = safe.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
      safe = safe.replace(/\[([a-z0-9][a-z0-9_/-]*)\]/gi, (match, id) => {
        if (!sourceIds.has(id)) return match;
        return '<button type="button" class="cite-chip" data-cite="' + escapeHtml(id) + '" title="Highlight source ' + escapeHtml(id) + '">' + escapeHtml(id) + '</button>';
      });
      return safe;
    };

    const lines = String(rawText || '').split(/\r?\n/);
    const out = [];
    let listItems = [];
    let paraLines = [];

    const flushList = () => {
      if (!listItems.length) return;
      out.push('<ul>' + listItems.map((item) => '<li>' + inline(item) + '</li>').join('') + '</ul>');
      listItems = [];
    };
    const flushPara = () => {
      if (!paraLines.length) return;
      out.push('<p>' + paraLines.map(inline).join('<br />') + '</p>');
      paraLines = [];
    };

    for (const rawLine of lines) {
      const trimmed = rawLine.trim();
      if (!trimmed) {
        flushList();
        flushPara();
        continue;
      }
      const bullet = trimmed.match(/^[-*]\s+(.*)$/);
      if (bullet) {
        flushPara();
        listItems.push(bullet[1]);
      } else {
        flushList();
        paraLines.push(trimmed);
      }
    }
    flushList();
    flushPara();
    return out.join('') || '<p></p>';
  }

  function renderMetrics(run) {
    if (!run || !run.metrics) {
      metricsBadgeEl.textContent = '';
      metricsEl.innerHTML = '<p class="empty-soft">Metrics appear after your first run.</p>';
      comparisonWrapEl.hidden = true;
      comparisonWrapEl.innerHTML = '';
      return;
    }
    const m = run.metrics;
    metricsBadgeEl.textContent = run.run_id ? 'run #' + run.run_id : '';
    const cells = [
      ['Total time', m.latency_ms + ' ms'],
      ['Model', run.llm_provider || '-'],
      ['Retrieval', m.retrieval_ms + ' ms'],
      ['LLM time', m.llm_ms + ' ms'],
      ['Prompt tokens', m.prompt_tokens],
      ['Output tokens', m.completion_tokens],
    ];
    metricsEl.innerHTML = '<div class="metrics-grid">' + cells.map(([k, v]) =>
      '<div class="metric-cell"><div class="metric-key">' + escapeHtml(k) + '</div><div class="metric-val">' + escapeHtml(v) + '</div></div>'
    ).join('') + '</div>' +
      (run.retrieval_label ? '<p class="metrics-note">' + escapeHtml(run.retrieval_label) + ' &middot; ' + escapeHtml(m.source_count) + ' sources</p>' : '');

    renderComparison(run.question);
  }

  function renderComparison(question) {
    const bucket = compareByQuestion.get(normQ(question));
    if (!bucket || bucket.size < 2) {
      comparisonWrapEl.hidden = true;
      comparisonWrapEl.innerHTML = '';
      return;
    }
    const entries = MODES.filter((m) => bucket.has(m)).map((m) => bucket.get(m));
    const fastest = Math.min(...entries.map((r) => r.metrics.latency_ms));

    const rows = entries.map((r) => {
      const isSel = r.run_id === selectedRunId;
      const isFast = r.metrics.latency_ms === fastest;
      const tokens = r.metrics.prompt_tokens + r.metrics.completion_tokens;
      return '<tr class="cmp-row' + (isSel ? ' is-selected' : '') + '" data-run-id="' + r.run_id + '" tabindex="0">' +
        '<td><span class="mode-pill ' + escapeHtml(r.mode) + '">' + escapeHtml(MODE_META[r.mode].short) + '</span></td>' +
        '<td>' + escapeHtml(Math.round(r.metrics.retrieval_ms)) + ' ms</td>' +
        '<td class="' + (isFast ? 'cmp-fastest' : '') + '">' + escapeHtml(Math.round(r.metrics.latency_ms)) + ' ms</td>' +
        '<td>' + escapeHtml(tokens) + '</td>' +
        '<td>' + escapeHtml(r.metrics.source_count) + '</td>' +
        '</tr>';
    }).join('');

    comparisonWrapEl.hidden = false;
    comparisonWrapEl.innerHTML =
      '<div class="cmp-wrap">' +
      '<p class="cmp-title">Same-question comparison</p>' +
      '<table class="cmp-table">' +
      '<thead><tr><th>Mode</th><th>Retr.</th><th>Total</th><th>Tok</th><th>Src</th></tr></thead>' +
      '<tbody>' + rows + '</tbody>' +
      '</table>' +
      '<p class="metrics-note">First run after idle may include TLS/DB warmup.</p>' +
      '</div>';

    comparisonWrapEl.querySelectorAll('.cmp-row').forEach((row) => {
      const pick = () => selectRun(Number(row.dataset.runId));
      row.addEventListener('click', pick);
      row.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); pick(); }
      });
    });
  }

  function renderSources(sources) {
    if (!sources || !sources.length) {
      sourcesCountEl.textContent = '';
      sourcesEl.innerHTML = '<p class="empty-soft">No sources returned for this run.</p>';
      return;
    }
    sourcesCountEl.textContent = sources.length + ' shown';
    sourcesEl.innerHTML = sources.map((s) => {
      const kindClass = s.kind === 'concept' ? 'concept' : s.kind === 'hop' ? 'hop' : '';
      const kindLabel = s.kind === 'concept' ? 'seed' : s.kind === 'hop' ? 'hop ' + s.hops : 'doc';
      return '<article class="source-card" data-source-id="' + escapeHtml(s.id) + '">' +
        '<div class="source-top">' +
        '<h3 class="source-title">' + escapeHtml(s.title) + '</h3>' +
        '<span class="source-kind ' + kindClass + '">' + escapeHtml(kindLabel) + '</span>' +
        '</div>' +
        '<p class="source-meta">' + escapeHtml(s.id) + ' &middot; local score ' + escapeHtml(s.score) + '</p>' +
        '<p class="source-snip">' + escapeHtml(s.snippet) + '</p>' +
        '</article>';
    }).join('');
  }

  function highlightSource(sourceId) {
    let target = null;
    sourcesEl.querySelectorAll('.source-card').forEach((card) => {
      const match = card.dataset.sourceId === sourceId;
      card.classList.toggle('is-highlighted', match);
      if (match) target = card;
    });
    if (target) {
      target.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      setTimeout(() => target.classList.remove('is-highlighted'), 2200);
    }
  }

  function selectRun(runId) {
    const run = runCache.get(runId);
    if (!run) return;
    selectedRunId = runId;
    renderMetrics(run);
    renderSources(run.sources);
    messagesEl.querySelectorAll('.msg-assistant[data-run-id]').forEach((el) => {
      el.classList.toggle('is-selected', Number(el.dataset.runId) === runId);
    });
    runsEl.querySelectorAll('.run-card[data-run-id]').forEach((el) => {
      el.classList.toggle('is-selected', Number(el.dataset.runId) === runId);
    });
  }

  function appendUserMessage(question) {
    const el = document.createElement('div');
    el.className = 'msg-user';
    el.textContent = question;
    messagesEl.appendChild(el);
    syncEmptyState();
    messagesEl.scrollTop = messagesEl.scrollHeight;
  }

  function createLoadingCard(mode) {
    const card = document.createElement('article');
    card.className = 'msg-assistant is-loading';
    card.innerHTML =
      '<div class="msg-head">' +
      '<div class="msg-head-left">' +
      '<span class="mode-pill ' + escapeHtml(mode) + '">' + escapeHtml(MODE_META[mode].short) + '</span>' +
      '<span class="msg-stat" data-role="loading-label">Retrieving...</span>' +
      '</div></div>' +
      '<div class="skel-stack">' +
      '<div class="skel-line w-90"></div>' +
      '<div class="skel-line w-75"></div>' +
      '<div class="skel-line w-50"></div>' +
      '</div>';
    messagesEl.appendChild(card);
    syncEmptyState();
    messagesEl.scrollTop = messagesEl.scrollHeight;

    const started = performance.now();
    const labelEl = card.querySelector('[data-role="loading-label"]');
    clearInterval(elapsedTimer);
    elapsedTimer = setInterval(() => {
      const secs = (performance.now() - started) / 1000;
      if (secs >= 2.5) {
        labelEl.textContent = 'Waking server (' + secs.toFixed(1) + 's)...';
      } else {
        labelEl.textContent = 'Retrieving (' + secs.toFixed(1) + 's)...';
      }
    }, 200);
    return card;
  }

  function populateAnswerCard(card, run) {
    card.className = 'msg-assistant';
    card.dataset.runId = String(run.run_id);

    const otherModes = MODES.filter((m) => m !== run.mode);
    const rerunButtons = otherModes.map((m) =>
      '<button type="button" class="link-btn" data-rerun-mode="' + m + '" data-q="' + escapeHtml(run.question) + '">' +
      escapeHtml(MODE_META[m].short) + '</button>'
    ).join('');

    card.innerHTML =
      '<div class="msg-head">' +
      '<div class="msg-head-left">' +
      '<span class="mode-pill ' + escapeHtml(run.mode) + '">' + escapeHtml(MODE_META[run.mode].short) + '</span>' +
      '<span class="msg-stat">' + escapeHtml(Math.round(run.metrics.latency_ms)) + ' ms &middot; ' +
      escapeHtml(run.metrics.source_count) + ' sources &middot; run #' + escapeHtml(run.run_id) + '</span>' +
      '</div>' +
      '<button type="button" class="icon-btn tiny" data-role="copy" title="Copy answer" aria-label="Copy answer">' +
      '<svg class="i sm" aria-hidden="true"><use href="#i-copy"/></svg></button>' +
      '</div>' +
      '<div class="msg-body">' + formatAnswerHtml(run.answer, run.sources) + '</div>' +
      '<div class="msg-foot">' +
      '<div class="rerun-links"><span class="rerun-label">Try same question:</span>' + rerunButtons + '</div>' +
      '<span class="msg-stat">' + escapeHtml(run.llm_provider || '') + '</span>' +
      '</div>';

    card.addEventListener('click', (ev) => {
      if (ev.target.closest('button')) return;
      selectRun(run.run_id);
    });

    card.querySelectorAll('.cite-chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        selectRun(run.run_id);
        highlightSource(chip.dataset.cite);
      });
    });

    card.querySelectorAll('[data-rerun-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (busy) return;
        const m = btn.dataset.rerunMode;
        const q = btn.dataset.q;
        setMode(m);
        runQuery(q, m, { echoUser: q !== lastQuestion });
      });
    });

    const copyBtn = card.querySelector('[data-role="copy"]');
    copyBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(run.answer);
        copyBtn.innerHTML = '<svg class="i sm" aria-hidden="true"><use href="#i-check"/></svg>';
        copyBtn.setAttribute('aria-label', 'Copied');
        setTimeout(() => {
          copyBtn.innerHTML = '<svg class="i sm" aria-hidden="true"><use href="#i-copy"/></svg>';
          copyBtn.setAttribute('aria-label', 'Copy answer');
        }, 1600);
      } catch {
        setStatus('Could not copy to clipboard', 'err');
      }
    });
  }

  function populateErrorCard(card, message, question, mode) {
    card.className = 'msg-assistant is-error';
    card.innerHTML =
      '<div class="msg-head">' +
      '<span class="mode-pill ' + escapeHtml(mode) + '">' + escapeHtml(MODE_META[mode].short) + '</span>' +
      '<button type="button" class="link-btn" data-role="retry">' +
      '<svg class="i sm" aria-hidden="true"><use href="#i-rotate"/></svg> Retry</button>' +
      '</div>' +
      '<p class="error-text">' + escapeHtml(message) + '</p>';

    card.querySelector('[data-role="retry"]').addEventListener('click', () => {
      if (busy) return;
      card.remove();
      runQuery(question, mode, { echoUser: false });
    });
  }

  async function executeSingle(question, mode) {
    const card = createLoadingCard(mode);
    setStatus('Running ' + MODE_META[mode].short + '...');
    try {
      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question, mode, session_id: sessionId || null }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || 'Request failed (' + res.status + ')');
      }
      const data = await res.json();
      clearInterval(elapsedTimer);
      sessionId = data.session_id;
      localStorage.setItem(SESSION_KEY, sessionId);

      const run = { ...data, question };
      runCache.set(run.run_id, run);
      const qKey = normQ(question);
      if (!compareByQuestion.has(qKey)) compareByQuestion.set(qKey, new Map());
      compareByQuestion.get(qKey).set(mode, run);

      populateAnswerCard(card, run);
      selectRun(run.run_id);
      messagesEl.scrollTop = messagesEl.scrollHeight;
      setStatus('Done in ' + data.metrics.latency_ms + ' ms');
      return run;
    } catch (err) {
      clearInterval(elapsedTimer);
      const msg = String(err.message || err);
      populateErrorCard(card, msg, question, mode);
      setStatus(msg, 'err');
      return null;
    }
  }

  async function runQuery(question, mode, { echoUser = true } = {}) {
    const q = String(question || '').trim();
    if (!q || busy) return;
    setBusy(true);
    if (echoUser) appendUserMessage(q);
    lastQuestion = q;
    input.value = '';
    try {
      await executeSingle(q, mode);
      await loadRuns();
    } finally {
      setBusy(false);
    }
  }

  async function runCompareAll(question) {
    const q = String(question || input.value || lastQuestion || '').trim();
    if (!q || busy) {
      input.focus();
      setStatus('Enter a question first to compare all 3 modes', 'err');
      return;
    }
    const prevMode = currentMode;
    setBusy(true);
    const echo = q !== lastQuestion || messagesEl.children.length === 0;
    if (echo) appendUserMessage(q);
    lastQuestion = q;
    input.value = '';
    try {
      for (const m of MODES) {
        setMode(m);
        await executeSingle(q, m);
      }
      await loadRuns();
      const bucket = compareByQuestion.get(normQ(q));
      if (bucket && bucket.size) {
        setStatus('Compared ' + bucket.size + ' modes — click any row or card to inspect sources');
      }
    } finally {
      setMode(prevMode);
      setBusy(false);
    }
  }

  async function loadRuns() {
    if (!sessionId) {
      runsCountEl.textContent = '';
      runsEl.innerHTML = '<p class="empty-soft">No runs in this session yet.</p>';
      return;
    }
    try {
      const res = await fetch('/api/runs?limit=15&session_id=' + encodeURIComponent(sessionId));
      if (!res.ok) throw new Error('Could not load runs');
      const data = await res.json();
      const runs = data.runs || [];
      if (!runs.length) {
        runsCountEl.textContent = '';
        runsEl.innerHTML = '<p class="empty-soft">No runs in this session yet.</p>';
        return;
      }
      runsCountEl.textContent = runs.length + ' saved';
      runsEl.innerHTML = runs.map((r) => {
        const cached = runCache.has(r.id);
        const sel = r.id === selectedRunId ? ' is-selected' : '';
        return '<button type="button" class="run-card' + sel + '" data-run-id="' + r.id + '" data-q="' + escapeHtml(r.question) + '" data-mode="' + escapeHtml(r.mode) + '" title="' + (cached ? 'Inspect this run' : 'Open saved answer and sources') + '">' +
          '<div class="run-top">' +
          '<span class="mode-pill ' + escapeHtml(r.mode) + '">' + escapeHtml(MODE_META[r.mode] ? MODE_META[r.mode].short : r.mode) + '</span>' +
          '<span class="run-lat">' + Math.round(r.latency_ms) + ' ms</span>' +
          '</div>' +
          '<p class="run-q">' + escapeHtml(r.question) + '</p>' +
          '<p class="run-meta">' + r.source_count + ' sources &middot; ' + (r.prompt_tokens + r.completion_tokens) + ' tok</p>' +
          '</button>';
      }).join('');

      runsEl.querySelectorAll('.run-card').forEach((card) => {
        card.addEventListener('click', async () => {
          const rid = Number(card.dataset.runId);
          if (runCache.has(rid)) {
            selectRun(rid);
            const targetMsg = messagesEl.querySelector('.msg-assistant[data-run-id="' + rid + '"]');
            if (targetMsg) targetMsg.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
            return;
          }
          try {
            setStatus('Loading saved run #' + rid + '...');
            const res = await fetch('/api/runs/' + encodeURIComponent(rid) + '?session_id=' + encodeURIComponent(sessionId));
            if (!res.ok) throw new Error('Could not load saved run');
            const run = await res.json();
            runCache.set(run.run_id, run);
            const qKey = normQ(run.question);
            if (!compareByQuestion.has(qKey)) compareByQuestion.set(qKey, new Map());
            if (!compareByQuestion.get(qKey).has(run.mode)) compareByQuestion.get(qKey).set(run.mode, run);

            let msgCard = messagesEl.querySelector('.msg-assistant[data-run-id="' + rid + '"]');
            if (!msgCard) {
              if (qKey !== normQ(lastQuestion)) {
                appendUserMessage(run.question);
                lastQuestion = run.question;
              }
              msgCard = document.createElement('article');
              populateAnswerCard(msgCard, run);
              messagesEl.appendChild(msgCard);
              syncEmptyState();
            }
            selectRun(run.run_id);
            msgCard.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
            setStatus('Loaded saved run #' + rid);
          } catch {
            input.value = card.dataset.q;
            if (MODE_META[card.dataset.mode]) setMode(card.dataset.mode);
            input.focus();
            setStatus('Could not load saved run #' + rid + ' — question loaded into composer', 'err');
          }
        });
      });
    } catch {
      runsEl.innerHTML = '<p class="status-line err">Could not load recent runs.</p>';
    }
  }

  async function loadSamples() {
    try {
      const res = await fetch('/static/sample_questions.json');
      if (!res.ok) throw new Error('missing');
      const items = await res.json();
      const starters = items.slice(0, 3);
      const rest = items.slice(3);

      starterEl.innerHTML = starters.map((q) =>
        '<button type="button" class="starter-btn" data-q="' + escapeHtml(q.question) + '">' +
        '<span>' + escapeHtml(q.question) + '</span>' +
        '<svg class="i sm" aria-hidden="true"><use href="#i-arrow-right"/></svg></button>'
      ).join('');

      starterEl.querySelectorAll('.starter-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          runQuery(btn.dataset.q, currentMode);
        });
      });

      const fillHtml = (list) => list.map((q) =>
        '<button type="button" class="sample-btn" data-q="' + escapeHtml(q.question) + '">' + escapeHtml(q.question) + '</button>'
      ).join('');

      sampleEl.innerHTML = fillHtml(rest);
      sampleDrawerEl.innerHTML = fillHtml(items);

      [sampleEl, sampleDrawerEl].forEach((container) => {
        container.querySelectorAll('.sample-btn').forEach((btn) => {
          btn.addEventListener('click', () => {
            input.value = btn.dataset.q;
            input.focus();
            if (container === sampleDrawerEl) belowSamplesEl.open = false;
          });
        });
      });
    } catch {
      starterEl.innerHTML = '<p class="empty-soft">Sample questions unavailable.</p>';
    }
  }

  // Segmented mode radio group with keyboard navigation.
  modeGroup.querySelectorAll('.seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!busy) setMode(btn.dataset.mode);
    });
    btn.addEventListener('keydown', (ev) => {
      const idx = MODES.indexOf(currentMode);
      let next = null;
      if (ev.key === 'ArrowRight') next = MODES[(idx + 1) % MODES.length];
      else if (ev.key === 'ArrowLeft') next = MODES[(idx - 1 + MODES.length) % MODES.length];
      else if (ev.key === 'Home') next = MODES[0];
      else if (ev.key === 'End') next = MODES[MODES.length - 1];
      if (!next) return;
      ev.preventDefault();
      setMode(next);
      modeGroup.querySelector('[data-mode="' + next + '"]').focus();
    });
  });

  form.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const q = input.value.trim();
    if (!q) {
      input.focus();
      setStatus('Enter a question about Infant Guard first', 'err');
      return;
    }
    runQuery(q, currentMode);
  });

  input.addEventListener('keydown', (ev) => {
    if ((ev.ctrlKey || ev.metaKey) && ev.key === 'Enter') {
      ev.preventDefault();
      runCompareAll(input.value);
    }
  });

  compareBtn.addEventListener('click', () => runCompareAll());

  clearBtn.addEventListener('click', () => {
    if (busy) return;
    clearInterval(elapsedTimer);
    messagesEl.innerHTML = '';
    sessionId = '';
    lastQuestion = '';
    selectedRunId = null;
    runCache.clear();
    compareByQuestion.clear();
    localStorage.removeItem(SESSION_KEY);
    renderMetrics(null);
    renderSources([]);
    syncEmptyState();
    loadRuns();
    setStatus('New session ready');
    input.focus();
  });

  $('themeBtn').addEventListener('click', () => {
    const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    try { localStorage.setItem(THEME_KEY, next); } catch {}
  });

  syncEmptyState();
  loadRuns();
  loadSamples();
  setStatus('Ready');
})();
