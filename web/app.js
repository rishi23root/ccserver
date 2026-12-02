import { renderAreaLineChart, renderStackedBarChart } from "/charts.js";

const state = {
  days: "30",
  prMode: "cumulative",  // Default: Cumulative
  prFilter: "attention", // Default: Needs Attention
  sessionsMode: "lines", // Default: Trend
  ccusageMode: "cost",
  sideTab: "providers",
  lastPullMs: null,
  highlightTimer: null,
  highlightedEl: null,
  activeAlertBtn: null,
  risksOpen: false,
  data: {
    system: null,
    limits: null,
    prs: null,
    sessions: null,
    ccusage: null,
  },
};

// Official / distinct brand colors per provider (bound to CSS theme tokens)
const COLORS = {
  claude: "var(--c-claude)",           // Anthropic terracotta
  claudeAgent: "var(--c-claude)",
  antigravity: "var(--c-antigravity)", // Google Antigravity blue
  codex: "var(--c-codex)",             // OpenAI emerald
  cursor: "var(--c-cursor)",           // Cursor neutral gray
  pi: "var(--c-pi)",                   // Warm amber
  other: "var(--c-other)",             // Muted warm gray
};

function providerColor(name, fallback = COLORS.other) {
  if (!name) return fallback;
  return COLORS[name] || COLORS[String(name).toLowerCase()] || fallback;
}

function fmtBytes(b) {
  if (b == null) return "—";
  const u = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  let v = b;
  while (v >= 1024 && i < u.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v >= 100 ? 0 : 1)} ${u[i]}`;
}

function fmtTokens(n) {
  if (!n) return "0";
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(0)}K`;
  return String(Math.round(n));
}

function fmtUsd(v) {
  if (!v) return "$0";
  return v >= 100 ? `$${Math.round(v).toLocaleString()}` : `$${v.toFixed(2)}`;
}

function fmtAge(secs) {
  if (secs == null) return "";
  if (secs < 60) return `${secs}s`;
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return m < 60 ? `${m}m ${s}s` : `${Math.floor(m / 60)}h ${m % 60}m`;
}

function shortDate(iso) {
  if (!iso || iso.length < 10) return iso || "";
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${months[parseInt(iso.slice(5, 7), 10) - 1] || ""} ${parseInt(iso.slice(8, 10), 10)}`;
}

function windowLabel() {
  if (state.days === "all") return "All time";
  return state.days === "1" ? "Today" : `${state.days}d`;
}

function esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// Default to Light Mode unless user explicitly chose dark
function initTheme() {
  const saved = localStorage.getItem("ccserver-theme");
  document.documentElement.setAttribute("data-theme", saved === "dark" ? "dark" : "light");
}

document.getElementById("theme-toggle").addEventListener("click", () => {
  const cur = document.documentElement.getAttribute("data-theme");
  const next = cur === "dark" ? "light" : "dark";
  document.documentElement.setAttribute("data-theme", next);
  localStorage.setItem("ccserver-theme", next);
});

// Live client-only seconds ticker (zero network calls)
function updatePullTicker() {
  const el = document.getElementById("last-updated");
  if (!el) return;
  if (!state.lastPullMs) {
    el.textContent = "pulling…";
    return;
  }
  const secs = Math.max(0, Math.floor((Date.now() - state.lastPullMs) / 1000));
  el.textContent = `pulled ${fmtAge(secs)} ago`;
}
setInterval(updatePullTicker, 1000);

function clearHighlight() {
  if (state.highlightTimer) {
    clearTimeout(state.highlightTimer);
    state.highlightTimer = null;
  }
  if (state.highlightedEl) {
    state.highlightedEl.classList.remove("is-highlighted", "high");
    state.highlightedEl = null;
  }
  if (state.activeAlertBtn) {
    state.activeAlertBtn.classList.remove("active-alert");
    state.activeAlertBtn = null;
  }
}

// Crisp, unmistakable 2.2s highlight
function highlightElement(el, level = "medium", btn = null) {
  clearHighlight();
  if (!el) return;
  el.scrollIntoView({ behavior: "smooth", block: "center" });
  void el.offsetWidth;
  el.classList.add("is-highlighted");
  if (level === "high") el.classList.add("high");
  state.highlightedEl = el;
  if (btn) {
    btn.classList.add("active-alert");
    state.activeAlertBtn = btn;
  }
  state.highlightTimer = setTimeout(clearHighlight, 2200);
}

document.addEventListener("click", (e) => {
  if (state.highlightedEl && !e.target.closest(".risk-btn") && !state.highlightedEl.contains(e.target)) {
    clearHighlight();
  }
});

// Clickable top risk notifications
const PHONE_MQ = window.matchMedia("(max-width: 720px)");
PHONE_MQ.addEventListener("change", () => {
  if (state.data.system || state.data.limits) renderRisks();
});
function renderRisks() {
  const banner = document.getElementById("risks-banner");
  const dot = document.getElementById("host-dot");
  const risks = [
    ...(state.data.system?.data?.risks || []).map((r) => ({ ...r, target: r.target || "system" })),
    ...(state.data.limits?.data?.risks || []),
    ...(state.data.sessions?.data?.risks || []),
    ...(state.data.prs?.data?.risks || []),
  ];
  dot.classList.toggle("warn", risks.length > 0);
  if (!risks.length) {
    banner.classList.add("hidden");
    banner.innerHTML = "";
    return;
  }
  banner.classList.remove("hidden");
  // On phones high alerts come first (stable within each level); desktop keeps collector order
  if (PHONE_MQ.matches) risks.sort((a, b) => (b.level === "high") - (a.level === "high"));
  const highCount = risks.filter((r) => r.level === "high").length;
  const warnCount = risks.length - highCount;
  const summary = `${risks.length} alert${risks.length === 1 ? "" : "s"}`;
  banner.classList.toggle("open", state.risksOpen);
  banner.innerHTML =
    `<button type="button" class="risks-toggle ${highCount ? "has-high" : ""}" id="risks-toggle" aria-expanded="${state.risksOpen}" aria-controls="risks-list">
      <span class="risk-dot ${highCount ? "high" : ""}"></span>
      <strong>${summary}</strong>
      ${highCount ? `<span class="risks-count high">${highCount} high</span>` : ""}
      ${warnCount ? `<span class="risks-count">${warnCount} warning${warnCount === 1 ? "" : "s"}</span>` : ""}
      <span class="risks-chev" aria-hidden="true">▾</span>
    </button>
    <div class="risks-list" id="risks-list">` +
    risks
      .map(
        (r) =>
          `<button type="button" class="risk-btn ${r.level === "high" ? "high" : ""}" data-target="${esc(r.target || "")}" data-level="${esc(r.level || "medium")}" title="${esc(r.source)}: ${esc(r.message)}">
          <span class="risk-dot ${r.level === "high" ? "high" : ""}"></span>
          <span class="risk-text"><strong>${esc(r.source)}:</strong> <span class="risk-msg">${esc(r.message)}</span></span>
          <span class="risk-arrow">↗</span>
        </button>`
      )
      .join("") +
    `</div>`;

  banner.querySelector("#risks-toggle").addEventListener("click", () => {
    state.risksOpen = !state.risksOpen;
    banner.classList.toggle("open", state.risksOpen);
    banner.querySelector("#risks-toggle").setAttribute("aria-expanded", String(state.risksOpen));
  });

  banner.querySelectorAll(".risk-btn").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const target = btn.dataset.target || "";
      const level = btn.dataset.level || "medium";
      // On phones the list is a dropdown: close it so the jump target is visible
      if (state.risksOpen && PHONE_MQ.matches) {
        state.risksOpen = false;
        banner.classList.remove("open");
        const tg = banner.querySelector("#risks-toggle");
        tg.setAttribute("aria-expanded", "false");
        tg.focus({ preventScroll: true });
      }
      if (target === "prs:attention") {
        state.prFilter = "attention";
        if (state.data.prs) renderPrs(state.data.prs);
        highlightElement(document.getElementById("prs-open-list"), level, btn);
      } else if (target.startsWith("limits:")) {
        const prov = target.split(":")[1];
        highlightElement(document.getElementById(`quota-${prov}`) || document.getElementById("panel-limits"), level, btn);
      } else if (target === "sessions") {
        highlightElement(document.getElementById("panel-sessions"), level, btn);
      } else {
        highlightElement(document.getElementById("panel-system"), level, btn);
      }
    });
  });
}

// 1. Machine & Services (uptime in topbar + compact 3-row stack to the left of Provider Limits)
function renderSystem(res) {
  const body = document.getElementById("system-body");
  const meta = document.getElementById("system-meta");
  const uptimeEl = document.getElementById("host-uptime");

  if (!res?.ok || !res.data) {
    body.innerHTML = `<div class="muted-note warn">Host unavailable: ${esc(res?.error || "unknown")}</div>`;
    return;
  }
  const d = res.data;
  if (uptimeEl) {
    uptimeEl.innerHTML = `up <strong>${esc(d.uptimeHuman)}</strong> · load ${d.load.m1}`;
    uptimeEl.title = `${d.hostname} · 1m ${d.load.m1} · 5m ${d.load.m5} · 15m ${d.load.m15}`;
  }
  meta.textContent = `${d.hostname} · ${d.cpuCores}c`;

  const memCls = d.memory.usedPct >= 90 ? "high" : d.memory.usedPct >= 75 ? "warn" : "";
  const pctCls = (p) => (p >= 90 ? "high" : p >= 75 ? "warn" : "");
  const diskItemsHtml = (d.disks || [])
    .map((k) => {
      const name = k.mount === "/" ? "/ (NVMe)" : k.mount;
      return `
    <div class="sys-disk">
      <div class="sys-row-top">
        <span class="sys-disk-lbl" title="${esc(name)}">${esc(name)}</span>
        <span class="sys-row-val">${fmtBytes(k.freeBytes)} free</span>
      </div>
      <div class="sys-bar"><span class="${pctCls(k.usedPct)}" style="width:${k.usedPct}%"></span></div>
      <div class="sys-row-sub"><span>${fmtBytes(k.usedBytes)} of ${fmtBytes(k.totalBytes)}</span><span>${k.usedPct}% used</span></div>
    </div>`;
    })
    .join("");
  const storageHtml = diskItemsHtml
    ? `
    <div class="sys-row sys-storage">
      <div class="sys-row-top"><span class="sys-row-lbl">Storage</span></div>${diskItemsHtml}
    </div>`
    : "";

  const svcsHtml = (d.services || [])
    .map(
      (s) =>
        `<span><span class="svc-dot ${s.active ? "up" : "down"}"></span>${esc(s.name.replace(".service", ""))}</span>`
    )
    .join("");

  body.innerHTML = `
    <div class="sys-row">
      <div class="sys-row-top">
        <span class="sys-row-lbl">RAM</span>
        <span class="sys-row-val">${fmtBytes(d.memory.usedBytes)} <span class="sys-row-meta">/ ${fmtBytes(d.memory.totalBytes)}</span></span>
      </div>
      <div class="sys-bar"><span class="${memCls}" style="width:${d.memory.usedPct}%"></span></div>
      <div class="sys-row-sub"><span>${fmtBytes(d.memory.availableBytes)} available</span><span>${d.memory.usedPct}% used</span></div>
    </div>

    ${storageHtml}

    <div class="sys-row">
      <div class="sys-row-top">
        <span class="sys-row-lbl">Services</span>
        <span class="sys-row-meta">${esc(d.tailscale?.ipv4 || "local")}</span>
      </div>
      <div class="svc-inline">${svcsHtml}</div>
      <div class="sys-row-sub"><span>load 5m ${d.load.m5} · 15m ${d.load.m15}</span><span>systemd</span></div>
    </div>
  `;
}

// 2. Individual Provider Limit Cards (2x2 grid on Top Right)
function renderLimits(res) {
  const body = document.getElementById("limits-body");
  if (!res?.ok || !res.data) {
    body.innerHTML = `<div class="muted-note warn">Failed to load limits: ${esc(res?.error || "unknown")}</div>`;
    return;
  }

  const providers = res.data.providers || [];
  body.innerHTML = providers
    .map((p) => {
      const color = providerColor(p.id, "var(--accent)");
      const d = p.data;
      const age = p.ageSeconds != null ? fmtAge(p.ageSeconds) : p.ok ? "live" : "err";

      if (!d) {
        return `
          <article class="provider-card" id="quota-${esc(p.id)}" style="--prov-color:${color}">
            <div class="p-head">
              <span class="p-name"><span class="swatch" style="background:${color}"></span>${esc(p.id)}</span>
              <span class="p-age">${esc(age)}</span>
            </div>
            <div class="muted-note warn">${esc(p.error || "Unavailable")}</div>
          </article>`;
      }

      const allWindows = (d.groups || []).flatMap((g) => g.windows || []);
      const minRem = allWindows.length ? Math.min(...allWindows.map((w) => w.remainingPct)) : 100;
      let statusCls = "ok";
      let statusTxt = "Healthy";
      const emptyCount = allWindows.filter((w) => w.remainingPct <= 0).length;
      if (allWindows.length && emptyCount === allWindows.length) {
        statusCls = "bad";
        statusTxt = "Depleted";
      } else if (emptyCount > 0) {
        statusCls = "warn";
        statusTxt = "Partial";
      } else if (minRem <= 15) {
        statusCls = "bad";
        statusTxt = "Low";
      } else if (minRem <= 30) {
        statusCls = "warn";
        statusTxt = "Watch";
      }

      const groupsHtml = (d.groups || [])
        .map((g) => {
          const rows = (g.windows || [])
            .map((w) => {
              const barColor = w.remainingPct <= 15 ? "var(--danger)" : w.remainingPct <= 30 ? "var(--amber)" : color;
              const valCls = w.remainingPct <= 15 ? "bad" : w.remainingPct <= 30 ? "warn" : "";
              const expRem = w.pace?.expectedRemainingPct;
              const paceTick =
                expRem != null
                  ? `<div class="q-pace" style="left:${Math.min(99, Math.max(1, expRem))}%" title="Expected remaining at even pace: ${expRem}%"></div>`
                  : "";
              const resetTxt = w.resetsIn ? ` · ${w.resetsIn}` : "";

              return `
                <div class="q-bar-item">
                  <div class="q-bar-top">
                    <span class="q-bar-lbl">${esc(w.label)}</span>
                    <span class="q-bar-val"><strong class="${valCls}">${w.remainingPct.toFixed(0)}%</strong>${esc(resetTxt)}</span>
                  </div>
                  <div class="q-track">
                    <div class="q-fill" style="width:${w.remainingPct}%;background:${barColor}"></div>
                    ${paceTick}
                  </div>
                </div>`;
            })
            .join("");

          const title = (d.groups || []).length > 1 ? `<div class="q-group-label">${esc(g.name)}</div>` : "";
          return `<div class="p-group">${title}${rows}</div>`;
        })
        .join("");

      const warn = p.warning ? `<div class="muted-note warn">${esc(p.warning)}</div>` : "";
      return `
        <article class="provider-card" id="quota-${esc(p.id)}" style="--prov-color:${color}">
          <div class="p-head">
            <span class="p-name"><span class="swatch" style="background:${color}"></span>${esc(d.name)}</span>
            <div class="p-meta-right">
              <span class="p-status ${statusCls}">${statusTxt}</span>
              <span class="p-age">${esc(p.stale ? `stale · ${age}` : age)}</span>
            </div>
          </div>
          <div class="p-groups">${groupsHtml}</div>
          ${warn}
        </article>`;
    })
    .join("");
}

// 3. PR Growth + Hero Card #1
function renderPrs(res) {
  const chart = document.getElementById("prs-chart");
  const openWrap = document.getElementById("prs-open-list");
  const meta = document.getElementById("prs-meta");

  if (!res?.ok || !res.data) {
    chart.innerHTML = `<div class="muted-note warn">Failed to load PRs: ${esc(res?.error || "unknown")}</div>`;
    return;
  }

  const d = res.data;
  const s = d.summary;
  const isAll = state.days === "all";
  const created = isAll ? s.totalCreated : s.windowCreated;
  const merged = isAll ? s.merged : s.windowMerged;
  const closed = isAll ? s.closed : s.windowClosed;
  const rate = merged + closed > 0 ? Math.round((merged / (merged + closed)) * 100) : Math.round(s.mergeRatePct);

  document.getElementById("hero-pr-val").textContent = merged.toLocaleString();
  const prChip = document.getElementById("hero-pr-chip");
  prChip.textContent = `${rate}% merge`;
  prChip.className = "hero-chip good";
  document.getElementById("hero-pr-sub").textContent = `${created} created · ${closed} closed · ${s.open} open`;

  meta.textContent = `${windowLabel()} · ${s.open} open`;

  if (state.prMode === "cumulative") {
    renderAreaLineChart(chart, {
      data: d.series || [],
      height: 230,
      series: [
        { key: "cumulativeMerged", label: "Merged", color: "var(--pr-merged)", area: true, areaOpacity: 0.28, areaBottomOpacity: 0.03, width: 2.5 },
        { key: "cumulativeCreated", label: "Created", color: "var(--pr-created)", bandTo: "cumulativeMerged", bandOpacity: 0.16, bandBottomOpacity: 0.04, width: 2.0 },
      ],
      formatY: (v) => String(Math.round(v)),
    });
  } else {
    renderStackedBarChart(chart, {
      data: d.series || [],
      height: 230,
      series: [
        { key: "merged", label: "Merged", color: "var(--pr-merged)" },
        { key: "created", label: "Created", color: "var(--pr-created)" },
        { key: "closed", label: "Closed", color: COLORS.other },
      ],
      formatY: (v) => String(Math.round(v)),
    });
  }

  const openList = d.openPRs || [];
  if (!openList.length) {
    openWrap.innerHTML = `<span class="section-micro">No open PRs</span>`;
    return;
  }

  const attention = openList.filter(
    (pr) => pr.mergeable === "CONFLICTING" || pr.checks === "FAILURE" || pr.checks === "ERROR"
  );
  const shown = state.prFilter === "attention" ? attention : openList;

  openWrap.innerHTML =
    `<div class="open-prs-bar">
      <span class="section-micro">Open PRs (${s.open})</span>
      <div class="segmented xs" id="pr-filter-selector">
        <button type="button" data-filter="attention" class="${state.prFilter === "attention" ? "active" : ""}">Needs Attention (${attention.length})</button>
        <button type="button" data-filter="all" class="${state.prFilter === "all" ? "active" : ""}">All</button>
      </div>
    </div>` +
    (shown.length
      ? `<div class="pr-list-scroll">${shown
          .map((pr) => {
            const repo = (pr.repo || "").split("/").pop();
            let badge = `<span class="tag ok">clean</span>`;
            if (pr.mergeable === "CONFLICTING") badge = `<span class="tag bad">conflict</span>`;
            else if (pr.checks === "FAILURE" || pr.checks === "ERROR") badge = `<span class="tag bad">CI fail</span>`;
            else if (pr.checks === "PENDING") badge = `<span class="tag warn">pending</span>`;
            else if (pr.isDraft) badge = `<span class="tag muted">draft</span>`;
            return `<a class="pr-row" href="${esc(pr.url)}" target="_blank" rel="noreferrer">
              <span class="pr-title"><span class="pr-repo">${esc(repo)}#${pr.number}</span>${esc(pr.title)}</span>
              ${badge}
            </a>`;
          })
          .join("")}</div>`
      : `<div class="muted-note">No open PRs currently need attention.</div>`);

  openWrap.querySelector("#pr-filter-selector")?.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-filter]");
    if (!btn) return;
    state.prFilter = btn.dataset.filter;
    renderPrs(state.data.prs);
  });
}

function fmtDur(secs) {
  if (!secs || secs <= 0) return "—";
  if (secs < 60) return `${Math.round(secs)}s`;
  const m = Math.floor(secs / 60);
  const s = Math.round(secs % 60);
  return m < 60 ? `${m}m ${s}s` : `${Math.floor(m / 60)}h ${m % 60}m`;
}

// 4. Orchestration + Hero Card #2 (Trend | Bars | Providers Scorecard | Projects)
function renderSessions(res) {
  const chart = document.getElementById("sessions-chart");
  const kpisWrap = document.getElementById("sessions-kpis");
  const shareWrap = document.getElementById("sessions-providers");
  const meta = document.getElementById("sessions-meta");

  if (!res?.ok || !res.data) {
    chart.innerHTML = `<div class="muted-note warn">Failed to load sessions: ${esc(res?.error || "unknown")}</div>`;
    return;
  }

  const d = res.data;
  const s = d.summary;
  const isAll = state.days === "all";
  const isToday = state.days === "1";
  const threads = isAll ? s.totalThreads : s.windowThreads;
  const sessions = isAll ? s.totalSessions : s.windowSessions;
  const subagents = isAll ? s.totalSubagents : s.windowSubagents;
  const runs = isAll ? s.totalRuns : s.windowRuns;

  document.getElementById("hero-ses-val").textContent = subagents.toLocaleString();
  const sesChip = document.getElementById("hero-ses-chip");
  sesChip.textContent = `${s.orchestrationLeverage}× lev`;
  sesChip.className = "hero-chip accent";
  document.getElementById("hero-ses-sub").textContent = `${threads.toLocaleString()} threads · ${s.runSuccessPct ?? 100}% ok · ${s.activeRuns} active`;

  kpisWrap.innerHTML = `
    <div class="orch-kpi"><span class="orch-kpi-lbl">Runs (${s.runSuccessPct ?? 100}% ok)</span><span class="orch-kpi-val">${runs.toLocaleString()}</span></div>
    <div class="orch-kpi"><span class="orch-kpi-lbl">Avg Run</span><span class="orch-kpi-val">${fmtDur(s.avgRunSec)}</span></div>
    <div class="orch-kpi"><span class="orch-kpi-lbl">Sub-agents</span><span class="orch-kpi-val">${subagents.toLocaleString()}</span></div>
    <div class="orch-kpi"><span class="orch-kpi-lbl">Active / Warm</span><span class="orch-kpi-val">${s.activeRuns} / ${s.warmSessions ?? 0}</span></div>
  `;

  // Trim dead flat leading-zero days so the chart fills 100% of the canvas
  const rawDaily = d.daily || [];
  const firstActiveIdx = rawDaily.findIndex(
    (pt) => (pt.subagents || 0) > 0 || (pt.threads || 0) > 0 || (pt.sessions || 0) > 0
  );
  let chartData = rawDaily;
  let trimmedNote = "";
  if (firstActiveIdx > 1) {
    chartData = rawDaily.slice(firstActiveIdx - 1);
    trimmedNote = ` · since ${shortDate(rawDaily[firstActiveIdx].date)}`;
  }

  meta.textContent = isToday ? windowLabel() : `${windowLabel()} · +${s.todaySubagents} today${trimmedNote}`;

  const orchSeries = [
    { key: "subagents", label: "Sub-agents", color: COLORS.antigravity, area: true },
    { key: "threads", label: "Threads", color: COLORS.claude, area: false },
    { key: "sessions", label: "Sessions", color: COLORS.cursor, area: false },
  ];

  if (state.sessionsMode === "providers") {
    const sc = d.providerScorecard || [];
    if (!sc.length) {
      chart.innerHTML = `<div class="muted-note">No sub-agent data in this window.</div>`;
    } else {
      chart.innerHTML = `
        <table class="clean-table">
          <thead><tr><th>Provider</th><th>Sub-agents</th><th>Success</th><th>Avg Time</th><th>Deleg / Native</th></tr></thead>
          <tbody>
            ${sc
              .map((r) => {
                const okCls = r.successPct < 70 ? "bad" : r.successPct < 90 ? "warn" : "ok";
                return `<tr>
                  <td><span class="swatch" style="background:${providerColor(r.provider)};margin-right:6px"></span>${esc(r.provider)}</td>
                  <td><strong>${r.total}</strong>${r.failed ? ` <span class="sub-num">${r.failed} failed</span>` : ""}</td>
                  <td><span class="tag ${okCls}">${r.successPct}%</span></td>
                  <td>${fmtDur(r.avgSec)}</td>
                  <td>${r.appOwned} / ${r.native}</td>
                </tr>`;
              })
              .join("")}
          </tbody>
        </table>`;
    }
  } else if (state.sessionsMode === "projects") {
    const projs = d.topProjects || [];
    if (!projs.length) {
      chart.innerHTML = `<div class="muted-note">No project activity in this window.</div>`;
    } else {
      const maxRuns = Math.max(...projs.map((p) => p.runs), 1);
      chart.innerHTML = `<div class="models-list">${projs
        .map((p) => {
          const pct = Math.max(4, Math.round((p.runs / maxRuns) * 100));
          return `
            <div class="model-item">
              <div class="model-top">
                <span class="model-name">${esc(p.project)}</span>
                <span class="model-val"><strong>${p.runs} runs</strong> · ${p.subagents} sub · ${p.threads} thr</span>
              </div>
              <div class="model-track"><span style="width:${pct}%;background:var(--c-antigravity)"></span></div>
            </div>`;
        })
        .join("")}</div>`;
    }
  } else if (state.sessionsMode === "bars") {
    renderStackedBarChart(chart, {
      data: chartData,
      height: 270,
      series: orchSeries,
      formatY: (v) => String(Math.round(v)),
    });
  } else {
    renderAreaLineChart(chart, {
      data: chartData,
      height: 270,
      series: orchSeries,
      formatY: (v) => String(Math.round(v)),
    });
  }

  const entries = Object.entries(d.byProvider?.threads || {});
  const total = entries.reduce((acc, [, v]) => acc + v, 0) || 1;
  const segs = entries
    .map(([k, v]) => `<div class="share-seg" style="width:${((v / total) * 100).toFixed(1)}%;background:${providerColor(k)}" title="${esc(k)}: ${v}"></div>`)
    .join("");
  const lbls = entries
    .map(([k, v]) => `<span><span class="swatch" style="background:${providerColor(k)};margin-right:5px"></span>${esc(k)} <strong>${Math.round((v / total) * 100)}%</strong></span>`)
    .join("");

  shareWrap.innerHTML = `<span class="section-micro">Thread share by provider (${windowLabel()})</span><div class="share-bar">${segs}</div><div class="share-labels">${lbls}</div>`;
}

// 5. Spend & Tokens (ccusage) + Top Models + Breakdown
function renderCcusage(res) {
  const chart = document.getElementById("ccusage-chart");
  const meta = document.getElementById("ccusage-meta");
  const modelsMeta = document.getElementById("models-meta");
  const note = document.getElementById("ccusage-note");
  const modelsEl = document.getElementById("top-models-list");

  if (!res?.ok || !res.data) {
    chart.innerHTML = `<div class="muted-note warn">Failed to load ccusage: ${esc(res?.error || "unknown")}</div>`;
    return;
  }

  const d = res.data;
  const t = d.totals;
  const win = d.windowTotal || t.all;
  const dataDays = (d.daily || []).length;

  document.getElementById("hero-cc-val").textContent = fmtUsd(win.cost);
  document.getElementById("hero-cc-chip").textContent = fmtTokens(win.tokens);
  document.getElementById("hero-cc-sub").textContent = state.days === "1" ? "1 day logged" : `${fmtUsd(t.today.cost)} today · ${dataDays}d logged`;

  meta.textContent = `ccusage · ${windowLabel()}`;
  if (modelsMeta) modelsMeta.textContent = `${windowLabel()} · spend & tokens`;
  note.textContent = d.note || "";

  const order = d.providerOrder || [];
  const metricKey = state.ccusageMode === "tokens" ? "tokens" : "cost";
  const flat = (d.daily || []).map((row) => {
    const out = { date: row.date };
    order.forEach((p) => (out[p] = row.byProvider?.[p]?.[metricKey] || 0));
    return out;
  });

  const palette = [COLORS.claude, COLORS.antigravity, COLORS.codex, COLORS.cursor, COLORS.pi, COLORS.other];
  const series = order.map((p, i) => ({
    key: p,
    label: p,
    color: providerColor(p, palette[i % palette.length]),
  }));

  renderStackedBarChart(chart, {
    data: flat,
    series,
    height: 225,
    formatY: state.ccusageMode === "tokens" ? fmtTokens : fmtUsd,
  });

  const models = (d.topModels || []).filter((m) => m.cost > 0 || m.tokens > 0).slice(0, 7);
  if (!models.length) {
    modelsEl.innerHTML = `<div class="muted-note">No model breakdown available.</div>`;
  } else {
    const maxCost = Math.max(...models.map((m) => m.cost), 0.01);
    modelsEl.innerHTML = models
      .map((m) => {
        const pct = Math.max(3, Math.round((m.cost / maxCost) * 100));
        const color = providerColor(m.agent);
        return `
          <div class="model-item">
            <div class="model-top">
              <span class="model-name" title="${esc(m.model)} (${esc(m.agent)})"><span class="swatch" style="background:${color};margin-right:6px"></span>${esc(m.model)}</span>
              <span class="model-val"><strong>${m.cost > 0 ? fmtUsd(m.cost) : "unpriced"}</strong> · ${fmtTokens(m.tokens)}</span>
            </div>
            <div class="model-track"><span style="width:${pct}%;background:${color}"></span></div>
          </div>`;
      })
      .join("");
  }

  renderSidePanel();
}

function computeEfficiency() {
  const prs = state.data.prs?.data;
  const cc = state.data.ccusage?.data;
  if (!prs || !cc) return null;

  const spendByDate = new Map((cc.daily || []).map((r) => [r.date, Number(r.totalCost || 0)]));
  const mergedByDate = new Map((prs.series || []).map((r) => [r.date, Number(r.merged || 0)]));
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
      daily: merged > 0 ? Number((cost / merged).toFixed(2)) : 0,
      rolling: totalMerged > 0 ? Number((totalSpend / totalMerged).toFixed(2)) : 0,
    });
  }

  const avg = totalMerged > 0 ? totalSpend / totalMerged : null;
  const last = dates[dates.length - 1];
  const lastCost = last ? spendByDate.get(last) || 0 : 0;
  const lastMerged = last ? mergedByDate.get(last) || 0 : 0;
  const latest = lastMerged > 0 ? lastCost / lastMerged : null;

  return { avg, latest, totalSpend, totalMerged, days: dates.length, series };
}

function renderEfficiencyHero() {
  const eff = computeEfficiency();
  if (!eff) return;
  document.getElementById("hero-eff-val").textContent = eff.avg != null ? fmtUsd(eff.avg) : "—";
  document.getElementById("hero-eff-chip").textContent = (eff.days === 1 ? "1 day overlap" : `${eff.days}d overlap`);
  document.getElementById("hero-eff-sub").textContent =
    eff.latest != null ? `${fmtUsd(eff.latest)} latest · ${eff.totalMerged} merged` : `${eff.totalMerged} merged PRs`;
}

function renderSidePanel() {
  const body = document.getElementById("spend-side-body");
  const cc = state.data.ccusage?.data;
  if (!cc) return;

  if (state.sideTab === "providers") {
    const winByProv = cc.windowByProvider || {};
    const win = cc.windowTotal || cc.totals.all;
    const single = state.days === "1";
    const rows = (cc.providers || [])
      .map((p) => {
        const wp = winByProv[p.provider] || { cost: 0, tokens: 0 };
        return `<tr>
          <td><span class="swatch" style="background:${providerColor(p.provider)};margin-right:6px"></span>${esc(p.provider)}</td>
          ${single ? "" : `<td>${fmtUsd(p.today.cost)}<span class="sub-num">${fmtTokens(p.today.tokens)}</span></td>`}
          <td>${fmtUsd(wp.cost)}<span class="sub-num">${fmtTokens(wp.tokens)}</span></td>
        </tr>`;
      })
      .join("");

    body.innerHTML = `
      <table class="clean-table">
        <thead><tr><th>Provider</th>${single ? "" : "<th>Today</th>"}<th>${esc(windowLabel())}</th></tr></thead>
        <tbody>
          ${rows}
          <tr class="total">
            <td>Total</td>
            ${single ? "" : `<td>${fmtUsd(cc.totals.today.cost)}<span class="sub-num">${fmtTokens(cc.totals.today.tokens)}</span></td>`}
            <td>${fmtUsd(win.cost)}<span class="sub-num">${fmtTokens(win.tokens)}</span></td>
          </tr>
        </tbody>
      </table>`;
    return;
  }

  const eff = computeEfficiency();
  if (!eff || !eff.series.length) {
    body.innerHTML = `<div class="muted-note">Waiting for overlapping spend &amp; PR data…</div>`;
    return;
  }
  renderAreaLineChart(body, {
    data: eff.series,
    height: 220,
    series: [
      { key: "rolling", label: "Cumulative $/PR", color: "var(--pr-merged)", area: true, areaOpacity: 0.26, areaBottomOpacity: 0.03, width: 2.4 },
      { key: "daily", label: "Daily $/PR", color: "var(--pr-created)", area: false, width: 1.8 },
    ],
    formatY: fmtUsd,
  });
}

// On-demand fetching
async function loadEndpoint(name, force = false) {
  const cardBtn = document.querySelector(`[data-refresh="${name}"]`);
  if (cardBtn) {
    cardBtn.classList.add("spinning");
    cardBtn.disabled = true;
  }
  const qs = new URLSearchParams();
  if (force) qs.set("refresh", "1");
  if (name === "prs" || name === "sessions" || name === "ccusage") qs.set("days", state.days);
  const url = `/api/${name}${qs.toString() ? `?${qs}` : ""}`;
  try {
    const resp = await fetch(url);
    state.data[name] = await resp.json();
  } catch (err) {
    state.data[name] = { ok: false, error: err.message };
  } finally {
    if (cardBtn) {
      cardBtn.classList.remove("spinning");
      cardBtn.disabled = false;
    }
  }

  if (name === "system") renderSystem(state.data.system);
  if (name === "limits") renderLimits(state.data.limits);
  if (name === "prs") {
    renderPrs(state.data.prs);
    renderEfficiencyHero();
    if (state.sideTab === "efficiency") renderSidePanel();
  }
  if (name === "sessions") renderSessions(state.data.sessions);
  if (name === "ccusage") {
    renderCcusage(state.data.ccusage);
    renderEfficiencyHero();
  }
  renderRisks();
  state.lastPullMs = Date.now();
  updatePullTicker();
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

// Re-render full-width charts on viewport resize so they always fit edge-to-edge
let resizeTimer = null;
window.addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    if (state.data.prs) renderPrs(state.data.prs);
    if (state.data.sessions) renderSessions(state.data.sessions);
    if (state.data.ccusage) renderCcusage(state.data.ccusage);
  }, 120);
});

// Controls
document.getElementById("refresh-all").addEventListener("click", () => loadAll(true));

document.querySelectorAll("[data-refresh]").forEach((btn) => {
  btn.addEventListener("click", async () => {
    const t = btn.dataset.refresh;
    btn.disabled = true;
    btn.classList.add("spinning");
    await loadEndpoint(t, true);
    btn.classList.remove("spinning");
    btn.disabled = false;
  });
});

document.getElementById("window-selector").addEventListener("click", async (e) => {
  const btn = e.target.closest("button[data-days]");
  if (!btn) return;
  state.days = btn.dataset.days;
  document.querySelectorAll("#window-selector button").forEach((b) => b.classList.toggle("active", b === btn));
  await Promise.all([
    loadEndpoint("prs", false),
    loadEndpoint("sessions", false),
    loadEndpoint("ccusage", false),
  ]);
  renderEfficiencyHero();
});

document.getElementById("pr-mode-selector").addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-mode]");
  if (!btn) return;
  state.prMode = btn.dataset.mode;
  document.querySelectorAll("#pr-mode-selector button").forEach((b) => b.classList.toggle("active", b === btn));
  if (state.data.prs) renderPrs(state.data.prs);
});

document.getElementById("sessions-mode-selector").addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-mode]");
  if (!btn) return;
  state.sessionsMode = btn.dataset.mode;
  document.querySelectorAll("#sessions-mode-selector button").forEach((b) => b.classList.toggle("active", b === btn));
  if (state.data.sessions) renderSessions(state.data.sessions);
});

document.getElementById("ccusage-mode-selector").addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-mode]");
  if (!btn) return;
  state.ccusageMode = btn.dataset.mode;
  document.querySelectorAll("#ccusage-mode-selector button").forEach((b) => b.classList.toggle("active", b === btn));
  if (state.data.ccusage) renderCcusage(state.data.ccusage);
});

document.getElementById("side-tab-selector").addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-tab]");
  if (!btn) return;
  state.sideTab = btn.dataset.tab;
  document.querySelectorAll("#side-tab-selector button").forEach((b) => b.classList.toggle("active", b === btn));
  renderSidePanel();
});

// Keyboard shortcuts: r = refresh, t = toggle theme, Esc = clear alert highlight
document.addEventListener("keydown", (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const tag = (e.target?.tagName || "").toLowerCase();
  if (tag === "input" || tag === "textarea" || tag === "select") return;
  if (e.key === "r") {
    loadAll(true);
  } else if (e.key === "t") {
    document.getElementById("theme-toggle").click();
  } else if (e.key === "Escape") {
    clearHighlight();
  }
});

initTheme();
loadAll(false);
