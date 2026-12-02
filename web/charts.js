// Lightweight zero-dependency SVG chart renderers with Claude-style aesthetics.

const tooltipEl = document.getElementById("chart-tooltip");

function showTooltip(evt, title, rows) {
  if (!tooltipEl) return;
  tooltipEl.innerHTML =
    `<div class="tt-date">${title}</div>` +
    rows
      .map(
        (r) =>
          `<div class="tt-row"><span style="color:${r.color || "inherit"}">${r.label}</span><strong>${r.value}</strong></div>`
      )
      .join("");
  tooltipEl.classList.remove("hidden");
  const pad = 14;
  let x = evt.clientX + pad;
  let y = evt.clientY + pad;
  const rect = tooltipEl.getBoundingClientRect();
  if (x + rect.width > window.innerWidth - 8) x = evt.clientX - rect.width - pad;
  if (y + rect.height > window.innerHeight - 8) y = evt.clientY - rect.height - pad;
  tooltipEl.style.left = `${Math.max(8, x)}px`;
  tooltipEl.style.top = `${Math.max(8, y)}px`;
}

function hideTooltip() {
  if (tooltipEl) tooltipEl.classList.add("hidden");
}

function shortDate(iso) {
  if (!iso || iso.length < 10) return iso || "";
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const m = parseInt(iso.slice(5, 7), 10) - 1;
  const d = parseInt(iso.slice(8, 10), 10);
  return `${months[m] || ""} ${d}`;
}

function niceMax(val) {
  if (val <= 0) return 4;
  const exp = Math.pow(10, Math.floor(Math.log10(val)));
  const norm = val / exp;
  let nice = 1;
  if (norm <= 1) nice = 1;
  else if (norm <= 2) nice = 2;
  else if (norm <= 5) nice = 5;
  else nice = 10;
  return nice * exp;
}

export function renderAreaLineChart(container, { data, series, formatY = (v) => String(v) }) {
  if (!data || !data.length) {
    container.innerHTML = `<div class="limit-note">No data for this window.</div>`;
    return;
  }

  const W = 540;
  const H = 205;
  const pad = { t: 14, r: 12, b: 26, l: 42 };
  const iw = W - pad.l - pad.r;
  const ih = H - pad.t - pad.b;

  let rawMax = 0;
  for (const pt of data) {
    for (const s of series) {
      rawMax = Math.max(rawMax, Number(pt[s.key] || 0));
    }
  }
  const yMax = niceMax(rawMax * 1.08);
  const xStep = data.length > 1 ? iw / (data.length - 1) : 0;
  const xAt = (i) => pad.l + (data.length > 1 ? i * xStep : iw / 2);
  const yAt = (v) => pad.t + ih - (v / yMax) * ih;

  // Gridlines
  const ticks = 4;
  let gridSvg = "";
  for (let i = 0; i <= ticks; i++) {
    const val = (yMax / ticks) * i;
    const y = yAt(val);
    gridSvg += `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y}" y2="${y}" stroke="var(--border)" stroke-width="1" />`;
    gridSvg += `<text x="${pad.l - 6}" y="${y + 3}" text-anchor="end" fill="var(--ink-faint)" font-family="var(--mono)" font-size="10">${formatY(val)}</text>`;
  }

  // X labels (max ~5 labels)
  const labelEvery = Math.max(1, Math.ceil(data.length / 5));
  let xLabelsSvg = "";
  data.forEach((pt, i) => {
    if (i === 0 || i === data.length - 1 || i % labelEvery === 0) {
      xLabelsSvg += `<text x="${xAt(i)}" y="${H - 6}" text-anchor="middle" fill="var(--ink-faint)" font-family="var(--mono)" font-size="10">${shortDate(pt.date)}</text>`;
    }
  });

  // Series paths
  let pathsSvg = "";
  series.forEach((s, idx) => {
    const pts = data.map((pt, i) => [xAt(i), yAt(Number(pt[s.key] || 0))]);
    const lineD = pts.map(([x, y], i) => `${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
    if (s.area) {
      const areaD = `${lineD} L${pts[pts.length - 1][0].toFixed(1)},${(pad.t + ih).toFixed(1)} L${pts[0][0].toFixed(1)},${(pad.t + ih).toFixed(1)} Z`;
      pathsSvg += `<path d="${areaD}" fill="${s.color}" fill-opacity="0.12" />`;
    }
    pathsSvg += `<path d="${lineD}" fill="none" stroke="${s.color}" stroke-width="${s.width || 2}" stroke-linejoin="round" stroke-linecap="round" />`;
    if (data.length <= 35) {
      pts.forEach(([x, y]) => {
        pathsSvg += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="2.2" fill="${s.color}" />`;
      });
    }
  });

  // Interactive hover columns
  const colW = data.length > 1 ? iw / data.length : iw;
  let hitSvg = "";
  data.forEach((_, i) => {
    const cx = xAt(i);
    hitSvg += `<rect data-idx="${i}" x="${(cx - colW / 2).toFixed(1)}" y="${pad.t}" width="${Math.max(4, colW).toFixed(1)}" height="${ih}" fill="transparent" style="cursor:crosshair" />`;
  });

  const legendHtml = `<div class="chart-legend">${series
    .map((s) => `<span class="legend-item"><span class="legend-swatch" style="background:${s.color}"></span>${s.label}</span>`)
    .join("")}</div>`;

  container.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}" style="display:block;overflow:visible">${gridSvg}${xLabelsSvg}${pathsSvg}${hitSvg}</svg>${legendHtml}`;

  container.querySelectorAll("rect[data-idx]").forEach((rect) => {
    rect.addEventListener("mousemove", (e) => {
      const pt = data[Number(rect.dataset.idx)];
      showTooltip(
        e,
        pt.date,
        series.map((s) => ({
          label: s.label,
          value: formatY(Number(pt[s.key] || 0)),
          color: s.color,
        }))
      );
    });
    rect.addEventListener("mouseleave", hideTooltip);
  });
}

export function renderStackedBarChart(container, { data, series, formatY = (v) => String(v) }) {
  if (!data || !data.length) {
    container.innerHTML = `<div class="limit-note">No data for this window.</div>`;
    return;
  }

  const W = 540;
  const H = 205;
  const pad = { t: 14, r: 12, b: 26, l: 44 };
  const iw = W - pad.l - pad.r;
  const ih = H - pad.t - pad.b;

  let rawMax = 0;
  for (const pt of data) {
    let sum = 0;
    for (const s of series) sum += Number(pt[s.key] || 0);
    rawMax = Math.max(rawMax, sum);
  }
  const yMax = niceMax(rawMax * 1.1);
  const yAt = (v) => pad.t + ih - (v / yMax) * ih;

  const ticks = 4;
  let gridSvg = "";
  for (let i = 0; i <= ticks; i++) {
    const val = (yMax / ticks) * i;
    const y = yAt(val);
    gridSvg += `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y}" y2="${y}" stroke="var(--border)" stroke-width="1" />`;
    gridSvg += `<text x="${pad.l - 6}" y="${y + 3}" text-anchor="end" fill="var(--ink-faint)" font-family="var(--mono)" font-size="10">${formatY(val)}</text>`;
  }

  const slotW = iw / data.length;
  const barW = Math.max(2, Math.min(20, slotW * 0.68));
  const labelEvery = Math.max(1, Math.ceil(data.length / 5));

  let barsSvg = "";
  let xLabelsSvg = "";
  let hitSvg = "";

  data.forEach((pt, i) => {
    const xCenter = pad.l + i * slotW + slotW / 2;
    const xLeft = xCenter - barW / 2;
    let accum = 0;
    series.forEach((s) => {
      const val = Number(pt[s.key] || 0);
      if (val <= 0) return;
      const yTop = yAt(accum + val);
      const yBot = yAt(accum);
      const h = Math.max(1, yBot - yTop);
      barsSvg += `<rect x="${xLeft.toFixed(1)}" y="${yTop.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="1.5" fill="${s.color}" />`;
      accum += val;
    });

    if (i === 0 || i === data.length - 1 || i % labelEvery === 0) {
      xLabelsSvg += `<text x="${xCenter.toFixed(1)}" y="${H - 6}" text-anchor="middle" fill="var(--ink-faint)" font-family="var(--mono)" font-size="10">${shortDate(pt.date)}</text>`;
    }

    hitSvg += `<rect data-idx="${i}" x="${(pad.l + i * slotW).toFixed(1)}" y="${pad.t}" width="${slotW.toFixed(1)}" height="${ih}" fill="transparent" style="cursor:pointer" />`;
  });

  const legendHtml = `<div class="chart-legend">${series
    .map((s) => `<span class="legend-item"><span class="legend-swatch" style="background:${s.color}"></span>${s.label}</span>`)
    .join("")}</div>`;

  container.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}" style="display:block;overflow:visible">${gridSvg}${xLabelsSvg}${barsSvg}${hitSvg}</svg>${legendHtml}`;

  container.querySelectorAll("rect[data-idx]").forEach((rect) => {
    rect.addEventListener("mousemove", (e) => {
      const pt = data[Number(rect.dataset.idx)];
      const rows = series
        .filter((s) => Number(pt[s.key] || 0) > 0)
        .map((s) => ({
          label: s.label,
          value: formatY(Number(pt[s.key] || 0)),
          color: s.color,
        }));
      const total = series.reduce((acc, s) => acc + Number(pt[s.key] || 0), 0);
      rows.push({ label: "Total", value: formatY(total) });
      showTooltip(e, pt.date, rows);
    });
    rect.addEventListener("mouseleave", hideTooltip);
  });
}
