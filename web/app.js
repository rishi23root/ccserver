import { renderAreaLineChart, renderStackedBarChart } from "/charts.js";

const state = {
  days: "30",
  prMode: "cumulative",
  prFilter: "all",
  ccusageMode: "cost",
  data: {
    system: null,
    limits: null,
    prs: null,
    sessions: null,
    ccusage: null,
  },
};

const PROVIDER_COLORS = {
  claude: "#d97757",
  claudeAgent: "#d97757",
  codex: "#4f6d8c",
  antigravity: "#8c7bd1",
  cursor: "#4f7a65",
  pi: "#c2852f",
  other: "#989387",
};

function fmtBytes(b) {
  if (!b && b !== 0) return "—";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  let v = b;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v >= 100 ? 0 : 1)} ${units[i]}`;
}

function fmtTokens(n) {
  if (!n) return "0";
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
  return String(Math.round(n));
}

function fmtUsd(v) {
  if (!v) return "$0";
  return v >= 100 ? `$${Math.round(v).toLocaleString()}` : `$${v.toFixed(2)}`;
}

function fmtAge(secs) {
  if (secs == null) return "";
  if (secs < 10) return "just now";
  if (secs < 60) return `${secs}s ago`;
  const m = Math.floor(secs / 60);
  return m < 60 ? `${m}m ago` : `${Math.floor(m / 60)}h ${m % 60}m ago`;
}

function escapeHtml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// Theme management
function initTheme() {
  const saved = localStorage.getItem("ccserver-theme");
  const prefersDark = window.matchMedia?.("(prefers-color-scheme: dark)").matches;
  const theme = saved || (prefersDark ? "dark" : "light");
  document.documentElement.setAttribute("data-theme", theme);
}

document.getElementById("theme-toggle").addEventListener("click", () => {
  const cur = document.documentElement.getAttribute("data-theme");
  const next = cur === "dark" ? "light" : "dark";
  document.documentElement.setAttribute("data-theme", next);
  localStorage.setItem("ccserver-theme", next);
});

// Aggregate risks banner across system, limits, and PRs
function renderRisks() {
  const banner = document.getElementById("risks-banner");
  const risks = [
    ...(state.data.system?.data?.risks || []),
    ...(state.data.limits?.data?.risks || []),
    ...(state.data.prs?.data?.risks || []),
  ];
  if (!risks.length) {
    banner.classList.add("hidden");
    banner.innerHTML = "";
    return;
  }
  banner.classList.remove("hidden");
  banner.classList.toggle("has-high", risks.some((r) => r.level === "high"));
  banner.innerHTML = risks
    .map(
      (r) =>
        `<span class="risk-pill"><span class="risk-dot ${r.level === "high" ? "high" : ""}"></span><strong>${escapeHtml(r.source)}:</strong> ${escapeHtml(r.message)}</span>`
    )
    .join("");
}

// 1. Render System
function renderSystem(res) {
  const body = document.getElementById("system-body");
  const meta = document.getElementById("system-meta");
  const sub = document.getElementById("host-subtitle");

  if (!res?.ok || !res.data) {
    body.innerHTML = `<div class="limit-note warn">Failed to load system metrics: ${escapeHtml(res?.error || "unknown")}</div>`;
    return;
  }
  const d = res.data;
  const ts = d.tailscale?.dnsName ? `${d.tailscale.dnsName}` : d.hostname;
  sub.textContent = `${ts} · up ${d.uptimeHuman} · load ${d.load.m1}`;
  meta.textContent = `Kernel ${d.kernel} · ${d.cpuCores} cores · updated ${fmtAge(res.ageSeconds)}`;

  const memCls = d.memory.usedPct >= 90 ? "high" : d.memory.usedPct >= 75 ? "warn" : "ok";
  const diskHtml = (d.disks || [])
    .map((dk) => {
      const cls = dk.usedPct >= 90 ? "high" : dk.usedPct >= 75 ? "warn" : "ok";
      return `
        <div class="stat-tile">
          <div class="stat-label"><span>${escapeHtml(dk.label)}</span><span>${dk.usedPct}%</span></div>
          <div class="stat-value">${fmtBytes(dk.freeBytes)}</div>
          <div class="stat-sub">free of ${fmtBytes(dk.totalBytes)}</div>
          <div class="mini-bar"><span class="${cls}" style="width:${dk.usedPct}%"></span></div>
        </div>`;
    })
    .join("");

  const svcsHtml = (d.services || [])
    .map(
      (s) =>
        `<div class="svc-row"><span><span class="dot ${s.active ? "up" : "down"}"></span>${escapeHtml(s.name.replace(".service", ""))}</span><span style="color:var(--ink-muted)">${escapeHtml(s.state)}</span></div>`
    )
    .join("");

  body.innerHTML = `
    <div class="stat-tile">
      <div class="stat-label"><span>Uptime</span><span>${escapeHtml(d.hostname)}</span></div>
      <div class="stat-value">${escapeHtml(d.uptimeHuman)}</div>
      <div class="stat-sub">load ${d.load.m1} · ${d.load.m5} · ${d.load.m15}</div>
    </div>
    <div class="stat-tile">
      <div class="stat-label"><span>Memory</span><span>${d.memory.usedPct}%</span></div>
      <div class="stat-value">${fmtBytes(d.memory.usedBytes)}</div>
      <div class="stat-sub">${fmtBytes(d.memory.availableBytes)} avail / ${fmtBytes(d.memory.totalBytes)}</div>
      <div class="mini-bar"><span class="${memCls}" style="width:${d.memory.usedPct}%"></span></div>
    </div>
    ${diskHtml}
    <div class="stat-tile">
      <div class="stat-label"><span>Services</span><span>systemd</span></div>
      <div class="svc-list">${svcsHtml}</div>
    </div>
  `;
}

// 2. Render Provider Limits
function renderLimits(res) {
  const body = document.getElementById("limits-body");
  const meta = document.getElementById("limits-meta");
  if (!res?.ok || !res.data) {
    body.innerHTML = `<div class="limit-note warn">Failed to load limits: ${escapeHtml(res?.error || "unknown")}</div>`;
    return;
  }

  const providers = res.data.providers || [];
  meta.textContent = `Antigravity, Codex, Claude & Cursor · cached per provider`;

  body.innerHTML = providers
    .map((p) => {
      const color = PROVIDER_COLORS[p.id] || "var(--accent)";
      const d = p.data;
      const ageBadge = p.ageSeconds != null ? fmtAge(p.ageSeconds) : p.ok ? "live" : "unavailable";

      if (!d) {
        return `
          <div class="limit-card">
            <div class="limit-head">
              <div class="limit-title"><span class="legend-swatch" style="background:${color}"></span>${escapeHtml(p.id.toUpperCase())}</div>
              <span class="limit-badge">${escapeHtml(ageBadge)}</span>
            </div>
            <div class="limit-note warn">${escapeHtml(p.error || "No quota snapshot available yet.")}</div>
          </div>`;
      }

      if (d.kind === "spend" && d.metrics) {
        const m = d.metrics;
        return `
          <div class="limit-card">
            <div class="limit-head">
              <div class="limit-title"><span class="legend-swatch" style="background:${color}"></span>${escapeHtml(d.name)}</div>
              <span class="limit-badge">${escapeHtml(ageBadge)}</span>
            </div>
            <div class="limit-note">${escapeHtml(d.plan || "")}</div>
            <div class="cursor-metrics">
              <div class="cursor-m"><div class="lbl">Today</div><div class="val">${fmtUsd(m.todayCost)}</div><div class="sub">${fmtTokens(m.todayTokens)}</div></div>
              <div class="cursor-m"><div class="lbl">7 Days</div><div class="val">${fmtUsd(m.d7Cost)}</div><div class="sub">${fmtTokens(m.d7Tokens)}</div></div>
              <div class="cursor-m"><div class="lbl">30 Days</div><div class="val">${fmtUsd(m.d30Cost)}</div><div class="sub">${fmtTokens(m.d30Tokens)}</div></div>
            </div>
          </div>`;
      }

      const groupsHtml = (d.groups || [])
        .map((g) => {
          const rows = (g.windows || [])
            .map((w) => {
              const barColor = w.remainingPct <= 15 ? "var(--danger)" : w.remainingPct <= 30 ? "var(--amber)" : color;
              const paceTick =
                w.pace && w.pace.expectedPct != null
                  ? `<div class="quota-pace" style="left:${Math.min(99, Math.max(1, w.pace.expectedPct))}%" title="Expected elapsed: ${w.pace.expectedPct}%"></div>`
                  : "";
              const resetTxt = w.resetsIn ? ` · resets ${w.resetsIn}` : "";
              return `
                <div class="quota-row">
                  <div class="quota-top">
                    <span class="quota-name">${escapeHtml(w.label)}</span>
                    <span class="quota-nums"><strong>${w.remainingPct.toFixed(0)}% left</strong>${escapeHtml(resetTxt)}</span>
                  </div>
                  <div class="quota-track">
                    <div class="quota-fill" style="width:${w.usedPct}%;background:${barColor}"></div>
                    ${paceTick}
                  </div>
                </div>`;
            })
            .join("");

          const showGroupTitle = (d.groups || []).length > 1;
          return `<div class="limit-group">${showGroupTitle ? `<div class="limit-group-name">${escapeHtml(g.name)}</div>` : ""}${rows}</div>`;
        })
        .join("");

      const warnHtml = p.warning ? `<div class="limit-note warn">${escapeHtml(p.warning)}</div>` : "";
      return `
        <div class="limit-card">
          <div class="limit-head">
            <div class="limit-title"><span class="legend-swatch" style="background:${color}"></span>${escapeHtml(d.name)}</div>
            <span class="limit-badge">${escapeHtml(p.stale ? `stale · ${ageBadge}` : ageBadge)}</span>
          </div>
          <div class="limit-note">${escapeHtml(d.plan || "")}</div>
          ${groupsHtml}
          ${warnHtml}
        </div>`;
    })
    .join("");
}

// 3. Render PR Growth
function renderPrs(res) {
  const kpis = document.getElementById("prs-kpis");
  const chart = document.getElementById("prs-chart");
  const openWrap = document.getElementById("prs-open-list");
  const meta = document.getElementById("prs-meta");

  if (!res?.ok || !res.data) {
    kpis.innerHTML = "";
    chart.innerHTML = `<div class="limit-note warn">Failed to load GitHub PRs: ${escapeHtml(res?.error || "unknown")}</div>`;
    return;
  }

  const d = res.data;
  const s = d.summary;
  meta.textContent = `author:${d.author} · ${s.mergeRatePct}% merge rate · updated ${fmtAge(res.ageSeconds)}`;

  kpis.innerHTML = `
    <div class="kpi"><div class="kpi-label">Created</div><div class="kpi-val">${s.totalCreated}</div><div class="kpi-sub">+${s.windowCreated} in window</div></div>
    <div class="kpi"><div class="kpi-label">Merged</div><div class="kpi-val" style="color:var(--sage)">${s.merged}</div><div class="kpi-sub">+${s.windowMerged} in window</div></div>
    <div class="kpi"><div class="kpi-label">Closed</div><div class="kpi-val" style="color:var(--ink-muted)">${s.closed}</div><div class="kpi-sub">+${s.windowClosed} in window</div></div>
    <div class="kpi"><div class="kpi-label">Open Now</div><div class="kpi-val" style="color:var(--accent)">${s.open}</div><div class="kpi-sub">${s.failingCiOpen ? `${s.failingCiOpen} CI fail` : "checks clean"}</div></div>
  `;

  if (state.prMode === "cumulative") {
    renderAreaLineChart(chart, {
      data: d.series || [],
      series: [
        { key: "cumulativeCreated", label: "Total Created", color: "#d97757", area: true },
        { key: "cumulativeMerged", label: "Total Merged", color: "#4f7a65", area: false },
      ],
      formatY: (v) => String(Math.round(v)),
    });
  } else {
    renderStackedBarChart(chart, {
      data: d.series || [],
      series: [
        { key: "merged", label: "Merged", color: "#4f7a65" },
        { key: "created", label: "Created", color: "#d97757" },
        { key: "closed", label: "Closed", color: "#989387" },
      ],
      formatY: (v) => String(Math.round(v)),
    });
  }

  const openList = d.openPRs || [];
  if (!openList.length) {
    openWrap.innerHTML = `<div class="open-prs-head">Open PRs (0)</div>`;
    return;
  }

  const needsAttention = openList.filter(
    (pr) => pr.mergeable === "CONFLICTING" || pr.checks === "FAILURE" || pr.checks === "ERROR"
  );
  const shown = state.prFilter === "attention" ? needsAttention : openList;

  const filterHtml = `
    <div class="open-prs-bar">
      <div class="open-prs-head">Open PRs (${s.open})</div>
      <div class="segmented small" id="pr-filter-selector">
        <button type="button" data-filter="all" class="${state.prFilter === "all" ? "active" : ""}">All (${openList.length})</button>
        <button type="button" data-filter="attention" class="${state.prFilter === "attention" ? "active" : ""}">Needs Attention (${needsAttention.length})</button>
      </div>
    </div>`;

  const rowsHtml = shown.length
    ? shown
        .slice(0, 8)
        .map((pr) => {
          const shortRepo = (pr.repo || "").split("/").pop();
          let badge = `<span class="tag ok">clean</span>`;
          if (pr.mergeable === "CONFLICTING") badge = `<span class="tag bad">conflict</span>`;
          else if (pr.checks === "FAILURE" || pr.checks === "ERROR") badge = `<span class="tag bad">CI fail</span>`;
          else if (pr.checks === "PENDING") badge = `<span class="tag warn">CI pending</span>`;
          else if (pr.isDraft) badge = `<span class="tag muted">draft</span>`;
          return `<a class="open-pr-row" href="${escapeHtml(pr.url)}" target="_blank" rel="noreferrer">
            <span class="open-pr-title"><span class="open-pr-repo">${escapeHtml(shortRepo)}#${pr.number}</span>${escapeHtml(pr.title)}</span>
            ${badge}
          </a>`;
        })
        .join("")
    : `<div class="limit-note">No open PRs currently have conflicts or failing CI.</div>`;

  openWrap.innerHTML = filterHtml + rowsHtml;
  openWrap.querySelector("#pr-filter-selector")?.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-filter]");
    if (!btn) return;
    state.prFilter = btn.dataset.filter;
    renderPrs(state.data.prs);
  });
}

// 4. Render Sessions
function renderSessions(res) {
  const kpis = document.getElementById("sessions-kpis");
  const chart = document.getElementById("sessions-chart");
  const pills = document.getElementById("sessions-providers");
  const meta = document.getElementById("sessions-meta");

  if (!res?.ok || !res.data) {
    kpis.innerHTML = "";
    chart.innerHTML = `<div class="limit-note warn">Failed to load T3 sessions: ${escapeHtml(res?.error || "unknown")}</div>`;
    return;
  }

  const d = res.data;
  const s = d.summary;
  meta.textContent = `${s.activeRuns} active run${s.activeRuns === 1 ? "" : "s"} · ${s.orchestrationLeverage}× sub-agents/thread · updated ${fmtAge(res.ageSeconds)}`;

  kpis.innerHTML = `
    <div class="kpi"><div class="kpi-label">Threads</div><div class="kpi-val">${s.totalThreads.toLocaleString()}</div><div class="kpi-sub">+${s.todayThreads} today</div></div>
    <div class="kpi"><div class="kpi-label">Sessions</div><div class="kpi-val">${s.totalSessions.toLocaleString()}</div><div class="kpi-sub">+${s.todaySessions} today</div></div>
    <div class="kpi"><div class="kpi-label">Sub-agents</div><div class="kpi-val" style="color:var(--violet)">${s.totalSubagents.toLocaleString()}</div><div class="kpi-sub">+${s.todaySubagents} today</div></div>
    <div class="kpi"><div class="kpi-label">Total Runs</div><div class="kpi-val">${s.totalRuns.toLocaleString()}</div><div class="kpi-sub">${s.activeRuns} running now</div></div>
  `;

  renderAreaLineChart(chart, {
    data: d.daily || [],
    series: [
      { key: "subagents", label: "Sub-agents", color: "#8c7bd1", area: true },
      { key: "threads", label: "Threads", color: "#d97757", area: false },
      { key: "sessions", label: "Sessions", color: "#4f6d8c", area: false },
    ],
    formatY: (v) => String(Math.round(v)),
  });

  const provThreads = d.byProvider?.threads || {};
  pills.innerHTML = Object.entries(provThreads)
    .map(([k, v]) => `<span class="pill">${escapeHtml(k)}<strong>${v}</strong></span>`)
    .join("");
}

// 5. Render ccusage
function renderCcusage(res) {
  const chart = document.getElementById("ccusage-chart");
  const tableWrap = document.getElementById("ccusage-table");
  const meta = document.getElementById("ccusage-meta");

  if (!res?.ok || !res.data) {
    chart.innerHTML = `<div class="limit-note warn">Failed to load ccusage: ${escapeHtml(res?.error || "unknown")}</div>`;
    tableWrap.innerHTML = "";
    return;
  }

  const d = res.data;
  const t = d.totals;
  meta.textContent = `Today ${fmtUsd(t.today.cost)} (${fmtTokens(t.today.tokens)}) · 7d ${fmtUsd(t.d7.cost)} · updated ${fmtAge(res.ageSeconds)}`;

  const order = d.providerOrder || [];
  const metricKey = state.ccusageMode === "tokens" ? "tokens" : "cost";
  const flatDaily = (d.daily || []).map((row) => {
    const out = { date: row.date };
    order.forEach((p) => {
      out[p] = row.byProvider?.[p]?.[metricKey] || 0;
    });
    return out;
  });

  const palette = ["#d97757", "#4f6d8c", "#8c7bd1", "#4f7a65", "#c2852f", "#989387"];
  const series = order.map((p, idx) => ({
    key: p,
    label: p,
    color: PROVIDER_COLORS[p] || palette[idx % palette.length],
  }));

  renderStackedBarChart(chart, {
    data: flatDaily,
    series,
    formatY: state.ccusageMode === "tokens" ? fmtTokens : fmtUsd,
  });

  const rowsHtml = (d.providers || [])
    .map(
      (p) => `
      <tr>
        <td><span class="legend-swatch" style="background:${PROVIDER_COLORS[p.provider] || "#989387"};display:inline-block;margin-right:6px"></span>${escapeHtml(p.provider)}</td>
        <td>${fmtUsd(p.today.cost)}<div style="color:var(--ink-faint);font-size:10.5px">${fmtTokens(p.today.tokens)}</div></td>
        <td>${fmtUsd(p.d7.cost)}<div style="color:var(--ink-faint);font-size:10.5px">${fmtTokens(p.d7.tokens)}</div></td>
        <td>${fmtUsd(p.all.cost)}<div style="color:var(--ink-faint);font-size:10.5px">${fmtTokens(p.all.tokens)}</div></td>
      </tr>`
    )
    .join("");

  tableWrap.innerHTML = `
    <table class="data-table">
      <thead>
        <tr>
          <th>Provider</th>
          <th>Today</th>
          <th>Last 7d</th>
          <th>All Time</th>
        </tr>
      </thead>
      <tbody>
        ${rowsHtml}
        <tr class="total-row">
          <td>Total</td>
          <td>${fmtUsd(t.today.cost)}<div style="color:var(--ink-faint);font-size:10.5px">${fmtTokens(t.today.tokens)}</div></td>
          <td>${fmtUsd(t.d7.cost)}<div style="color:var(--ink-faint);font-size:10.5px">${fmtTokens(t.d7.tokens)}</div></td>
          <td>${fmtUsd(t.all.cost)}<div style="color:var(--ink-faint);font-size:10.5px">${fmtTokens(t.all.tokens)}</div></td>
        </tr>
      </tbody>
    </table>
    <div class="limit-note" style="margin-top:8px">${escapeHtml(d.note || "")}</div>
  `;

  // Top Models by Spend
  const modelsEl = document.getElementById("top-models-list");
  const models = (d.topModels || []).filter((m) => m.cost > 0 || m.tokens > 0).slice(0, 6);
  if (!models.length) {
    modelsEl.innerHTML = `<div class="limit-note">No model breakdown available.</div>`;
  } else {
    const maxCost = Math.max(...models.map((m) => m.cost), 0.01);
    modelsEl.innerHTML = models
      .map((m) => {
        const pct = Math.max(2, Math.round((m.cost / maxCost) * 100));
        const color = PROVIDER_COLORS[m.agent] || "var(--accent)";
        return `
          <div class="model-row">
            <div class="model-top">
              <span class="model-name" title="${escapeHtml(m.model)}">${escapeHtml(m.model)}</span>
              <span class="model-nums"><strong>${fmtUsd(m.cost)}</strong> · ${fmtTokens(m.tokens)}</span>
            </div>
            <div class="model-bar"><span style="width:${pct}%;background:${color}"></span></div>
          </div>`;
      })
      .join("");
  }
}

// 6. Render Cost-per-Merged-PR Efficiency (correlates ccusage + prs)
function renderEfficiency() {
  const kpisEl = document.getElementById("efficiency-kpis");
  const chartEl = document.getElementById("efficiency-chart");
  const metaEl = document.getElementById("efficiency-meta");

  const prs = state.data.prs?.data;
  const cc = state.data.ccusage?.data;
  if (!prs || !cc) {
    kpisEl.innerHTML = `<div class="limit-note">Waiting for PR and spend data…</div>`;
    chartEl.innerHTML = "";
    return;
  }

  const spendByDate = new Map((cc.daily || []).map((r) => [r.date, Number(r.totalCost || 0)]));
  const mergedByDate = new Map((prs.series || []).map((r) => [r.date, Number(r.merged || 0)]));

  // Align overlapping dates from the active window
  const dates = (cc.daily || []).map((r) => r.date).filter((d) => mergedByDate.has(d));
  let totalSpend = 0;
  let totalMerged = 0;
  const series = [];

  for (const d of dates) {
    const cost = spendByDate.get(d) || 0;
    const merged = mergedByDate.get(d) || 0;
    totalSpend += cost;
    totalMerged += merged;
    series.push({
      date: d,
      costPerPr: merged > 0 ? Number((cost / merged).toFixed(2)) : 0,
      rollingCostPerPr: totalMerged > 0 ? Number((totalSpend / totalMerged).toFixed(2)) : 0,
    });
  }

  const winAvg = totalMerged > 0 ? totalSpend / totalMerged : null;
  const lastDay = dates[dates.length - 1];
  const todaySpend = lastDay ? spendByDate.get(lastDay) || 0 : 0;
  const todayMerged = lastDay ? mergedByDate.get(lastDay) || 0 : 0;
  const todayRatio = todayMerged > 0 ? todaySpend / todayMerged : null;

  metaEl.textContent = `${dates.length}d overlap · ${totalMerged} merged PRs`;
  kpisEl.innerHTML = `
    <div class="eff-kpi"><div class="lbl">Window Avg</div><div class="val">${winAvg != null ? fmtUsd(winAvg) : "—"}</div><div class="sub">per merged PR</div></div>
    <div class="eff-kpi"><div class="lbl">Latest Day</div><div class="val">${todayRatio != null ? fmtUsd(todayRatio) : "—"}</div><div class="sub">${todayMerged} merged · ${fmtUsd(todaySpend)}</div></div>
    <div class="eff-kpi"><div class="lbl">Window Spend</div><div class="val">${fmtUsd(totalSpend)}</div><div class="sub">${totalMerged} PRs merged</div></div>
  `;

  if (!series.length) {
    chartEl.innerHTML = `<div class="limit-note">No overlapping spend and PR dates yet.</div>`;
    return;
  }

  renderAreaLineChart(chartEl, {
    data: series,
    series: [
      { key: "rollingCostPerPr", label: "Cumulative $/Merged PR", color: "#4f7a65", area: true },
      { key: "costPerPr", label: "Daily $/Merged PR", color: "#d97757", area: false, width: 1.5 },
    ],
    formatY: fmtUsd,
  });
}

// Data fetching (strictly on-demand)
async function loadEndpoint(name, force = false) {
  const qs = new URLSearchParams();
  if (force) qs.set("refresh", "1");
  if (name === "prs" || name === "sessions" || name === "ccusage") {
    qs.set("days", state.days);
  }
  const url = `/api/${name}${qs.toString() ? `?${qs}` : ""}`;
  try {
    const resp = await fetch(url);
    const json = await resp.json();
    state.data[name] = json;
  } catch (err) {
    state.data[name] = { ok: false, error: err.message };
  }

  if (name === "system") renderSystem(state.data.system);
  if (name === "limits") renderLimits(state.data.limits);
  if (name === "prs") {
    renderPrs(state.data.prs);
    renderEfficiency();
  }
  if (name === "sessions") renderSessions(state.data.sessions);
  if (name === "ccusage") {
    renderCcusage(state.data.ccusage);
    renderEfficiency();
  }
  renderRisks();
  document.getElementById("last-updated").textContent = `Last pull: ${new Date().toLocaleTimeString()}`;
}

async function loadAll(force = false) {
  const btn = document.getElementById("refresh-all");
  btn.classList.add("spinning");
  await Promise.all([
    loadEndpoint("system", force),
    loadEndpoint("sessions", force),
    loadEndpoint("limits", force),
    loadEndpoint("prs", force),
    loadEndpoint("ccusage", force),
  ]);
  btn.classList.remove("spinning");
}

// Wire controls
document.getElementById("refresh-all").addEventListener("click", () => loadAll(true));

document.querySelectorAll("[data-refresh]").forEach((btn) => {
  btn.addEventListener("click", async () => {
    const target = btn.dataset.refresh;
    btn.disabled = true;
    btn.textContent = "…";
    await loadEndpoint(target, true);
    btn.disabled = false;
    btn.textContent = "Refresh";
  });
});

document.getElementById("window-selector").addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-days]");
  if (!btn) return;
  state.days = btn.dataset.days;
  document.querySelectorAll("#window-selector button").forEach((b) => b.classList.toggle("active", b === btn));
  loadEndpoint("prs", false);
  loadEndpoint("sessions", false);
  loadEndpoint("ccusage", false);
});

document.getElementById("pr-mode-selector").addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-mode]");
  if (!btn) return;
  state.prMode = btn.dataset.mode;
  document.querySelectorAll("#pr-mode-selector button").forEach((b) => b.classList.toggle("active", b === btn));
  if (state.data.prs) renderPrs(state.data.prs);
});

document.getElementById("ccusage-mode-selector").addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-mode]");
  if (!btn) return;
  state.ccusageMode = btn.dataset.mode;
  document.querySelectorAll("#ccusage-mode-selector button").forEach((b) => b.classList.toggle("active", b === btn));
  if (state.data.ccusage) renderCcusage(state.data.ccusage);
});

initTheme();
loadAll(false);
