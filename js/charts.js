/* ==========================================================================
   CHARTS — configuração do Chart.js, adaptável a tema claro/escuro.
   Cores de marca (mint/coral/amber/blue) permanecem fixas; grade, texto e
   tooltip são lidos das variáveis CSS a cada renderização, então os gráficos
   se atualizam sozinhos quando o usuário troca de tema em Configurações.
   ========================================================================== */

const ChartTheme = {
    mint: '#2FE6A0',
    mintDim: '#1B8F63',
    coral: '#FF6B6B',
    amber: '#FFB84D',
    blue: '#5B9EFF',
    violet: '#9B8CFF',
    categoryPalette: ['#2FE6A0', '#5B9EFF', '#FFB84D', '#9B8CFF', '#FF6B6B', '#4DD0E1', '#F06292', '#AED581', '#FFD54F', '#7986CB'],
};

function cssVar(name) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function chromeColors() {
    return {
        grid: cssVar('--border-color'),
        text: cssVar('--text-secondary'),
        tooltipBg: cssVar('--bg-surface-3'),
        tooltipBorder: cssVar('--border-color'),
        cardBg: cssVar('--bg-surface'),
    };
}

if (window.Chart) {
    Chart.defaults.font.family = "'Outfit', sans-serif";
}

const ChartRegistry = {}; // title -> Chart instance, para destruir antes de recriar

function upsertChart(canvasId, config) {
    const el = document.getElementById(canvasId);
    if (!el) return null;
    if (ChartRegistry[canvasId]) {
        ChartRegistry[canvasId].destroy();
    }
    ChartRegistry[canvasId] = new Chart(el.getContext('2d'), config);
    return ChartRegistry[canvasId];
}

function buildDoughnut(canvasId, labels, data, colors) {
    const c = chromeColors();
    return upsertChart(canvasId, {
        type: 'doughnut',
        data: {
            labels,
            datasets: [{
                data,
                backgroundColor: colors,
                borderColor: c.cardBg,
                borderWidth: 3,
                hoverOffset: 6,
            }],
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            cutout: '68%',
            plugins: {
                legend: { display: false },
                tooltip: {
                    backgroundColor: c.tooltipBg,
                    borderColor: c.tooltipBorder,
                    borderWidth: 1,
                    padding: 10,
                    callbacks: {
                        label: (ctx) => ` ${ctx.label}: ${formatBRL(ctx.parsed)}`,
                    },
                },
            },
        },
    });
}

function buildLine(canvasId, labels, datasets) {
    const c = chromeColors();
    return upsertChart(canvasId, {
        type: 'line',
        data: {
            labels,
            datasets: datasets.map(ds => ({
                ...ds,
                tension: 0.35,
                fill: ds.fill ?? false,
                pointRadius: 0,
                pointHoverRadius: 4,
                borderWidth: 2.5,
            })),
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            interaction: { mode: 'index', intersect: false },
            plugins: {
                legend: {
                    display: datasets.length > 1,
                    labels: { color: c.text, boxWidth: 10, boxHeight: 10, usePointStyle: true, pointStyle: 'circle' },
                },
                tooltip: {
                    backgroundColor: c.tooltipBg,
                    borderColor: c.tooltipBorder,
                    borderWidth: 1,
                    padding: 10,
                    callbacks: { label: (ctx) => ` ${ctx.dataset.label}: ${formatBRL(ctx.parsed.y)}` },
                },
            },
            scales: {
                x: { grid: { color: c.grid }, ticks: { color: c.text, font: { size: 11 } } },
                y: {
                    grid: { color: c.grid },
                    ticks: {
                        color: c.text, font: { size: 11 },
                        callback: (v) => 'R$ ' + (v / 1000 >= 1 ? (v / 1000) + 'k' : v),
                    },
                },
            },
        },
    });
}

function buildBar(canvasId, labels, datasets) {
    const c = chromeColors();
    return upsertChart(canvasId, {
        type: 'bar',
        data: { labels, datasets },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                legend: { labels: { color: c.text, boxWidth: 10, boxHeight: 10, usePointStyle: true, pointStyle: 'circle' } },
                tooltip: {
                    backgroundColor: c.tooltipBg, borderColor: c.tooltipBorder, borderWidth: 1, padding: 10,
                    callbacks: { label: (ctx) => ` ${ctx.dataset.label}: ${formatBRL(ctx.parsed.y)}` },
                },
            },
            scales: {
                x: { grid: { display: false }, ticks: { color: c.text, font: { size: 11 } } },
                y: {
                    grid: { color: c.grid },
                    ticks: { color: c.text, font: { size: 11 }, callback: (v) => 'R$ ' + (v / 1000 >= 1 ? (v / 1000) + 'k' : v) },
                },
            },
        },
    });
}

// Mini sparkline (SVG puro, sem Chart.js) usada nos stat cards
function drawSparkline(svgId, values, color) {
    const svg = document.getElementById(svgId);
    if (!svg || !values.length) return;
    const w = 200, h = 40;
    const max = Math.max(...values, 1);
    const min = Math.min(...values, 0);
    const range = (max - min) || 1;
    const step = w / (values.length - 1 || 1);
    const points = values.map((v, i) => {
        const x = i * step;
        const y = h - ((v - min) / range) * h;
        return `${x.toFixed(1)},${y.toFixed(1)}`;
    }).join(' ');
    svg.innerHTML = `
    <polyline points="${points}" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
    <polygon points="0,${h} ${points} ${w},${h}" fill="${color}" opacity="0.12"/>
  `;
}