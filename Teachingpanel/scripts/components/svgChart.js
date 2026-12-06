// svgChart.js —— 手写 SVG 小图表（折线图 / 柱状图 / 堆叠柱 / 箱线图），不引入第三方图表库
// 全局命名空间：window.SvgChart
// 返回 SVG 字符串，宽度 100% 自适应容器（固定 viewBox 坐标系，等比缩放）。
// 颜色一律写进 style 而不是 fill/stroke 属性，这样才能传 var(--primary-color) 这类 CSS 变量

(function () {
    'use strict';

    const esc = (s) => Utils.escapeHtml(s);
    const W = 640;

    // line({labels, series:[{name, color, values:[number|null], dashed}], yMin, yMax, height, yFormat})
    // 右侧副坐标轴（可选）：series 里 axis: 'right' 的线按 y2Min～y2Max 画，刻度写在右边，用 y2Format；
    //   yTitle / y2Title 是左右坐标轴顶上的小标题（两种量纲同框时用来区分）
    function line(opts) {
        const { labels = [], height = 220, yFormat = (v) => Utils.formatNumber(v, 0) } = opts;
        const series = opts.series || [];
        const isRight = (s) => s.axis === 'right';
        const hasRight = series.some((s) => isRight(s) && s.values.some((v) => v != null));
        const all = [];
        series.forEach((s) => { if (!isRight(s)) s.values.forEach((v) => { if (v != null) all.push(v); }); });
        if (!labels.length || (!all.length && !hasRight)) return '<div class="chart-empty">暂无数据</div>';
        if (!all.length) all.push(opts.yMin != null ? opts.yMin : 0, opts.yMax != null ? opts.yMax : 1);

        let yMin = opts.yMin != null ? opts.yMin : Math.min.apply(null, all);
        let yMax = opts.yMax != null ? opts.yMax : Math.max.apply(null, all);
        if (yMax === yMin) { yMax += 1; yMin -= 1; }

        const y2Min = opts.y2Min != null ? opts.y2Min : 0;
        const y2Max = opts.y2Max != null ? opts.y2Max : 100;
        const y2Format = opts.y2Format || yFormat;
        const titled = !!(opts.yTitle || (hasRight && opts.y2Title));
        const pad = { l: 44, r: hasRight ? 44 : 16, t: titled ? 24 : 14, b: 40 };
        const iw = W - pad.l - pad.r;
        const ih = height - pad.t - pad.b;
        const x = (i) => pad.l + (labels.length === 1 ? iw / 2 : (iw * i) / (labels.length - 1));
        const y = (v) => pad.t + ih - ((v - yMin) / (yMax - yMin)) * ih;
        const y2 = (v) => pad.t + ih - ((v - y2Min) / (y2Max - y2Min)) * ih;

        let grid = '';
        for (let k = 0; k <= 4; k++) {
            const v = yMin + ((yMax - yMin) * k) / 4;
            grid += `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y(v)}" y2="${y(v)}" class="chart-grid"/>`;
            grid += `<text x="${pad.l - 6}" y="${y(v) + 4}" text-anchor="end" class="chart-axis">${esc(yFormat(v))}</text>`;
            if (hasRight) {
                const v2 = y2Min + ((y2Max - y2Min) * k) / 4;
                grid += `<text x="${W - pad.r + 6}" y="${y2(v2) + 4}" text-anchor="start" class="chart-axis chart-axis-right">${esc(y2Format(v2))}</text>`;
            }
        }
        if (opts.yTitle) grid += `<text x="${pad.l - 6}" y="12" text-anchor="end" class="chart-axis chart-axis-title">${esc(opts.yTitle)}</text>`;
        if (hasRight && opts.y2Title) grid += `<text x="${W - pad.r + 6}" y="12" text-anchor="start" class="chart-axis chart-axis-title">${esc(opts.y2Title)}</text>`;

        // 标签太多时抽稀显示
        const step = Math.ceil(labels.length / 8);
        const xLabels = labels.map((lb, i) => (i % step === 0 || i === labels.length - 1)
            ? `<text x="${x(i)}" y="${height - pad.b + 18}" text-anchor="middle" class="chart-axis">${esc(lb)}</text>` : '').join('');

        const lines = series.map((s) => {
            const yy = isRight(s) ? y2 : y;
            const fmt = s.format || (isRight(s) ? y2Format : yFormat);   // series.format(v, i)：这条线悬停时的显示（画的值和显示的值不同时用）
            let d = '';
            let pen = false;
            s.values.forEach((v, i) => {
                if (v == null) { pen = false; return; }
                d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)},${yy(v).toFixed(1)} `;
                pen = true;
            });
            const dots = s.values.map((v, i) => v == null ? '' :
                `<circle cx="${x(i)}" cy="${yy(v)}" r="3.5" style="fill:${s.color}"><title>${esc(labels[i])} ${esc(s.name)}: ${esc(fmt(v, i))}</title></circle>`).join('');
            return `<path d="${d}" style="fill:none;stroke:${s.color};stroke-width:2.2" ${s.dashed ? 'stroke-dasharray="5 4"' : ''}/>${dots}`;
        }).join('');

        const legend = series.length > 1 ? `<div class="chart-legend">${series.map((s) =>
            `<span><i style="background:${s.color}"></i>${esc(s.name)}${isRight(s) ? '<small>（右轴）</small>' : ''}</span>`).join('')}</div>` : '';

        return `<div class="chart-wrap"><svg viewBox="0 0 ${W} ${height}" class="chart-svg" role="img">${grid}${xLabels}${lines}</svg>${legend}</div>`;
    }

    // bars({labels, values, color, height})
    function bars(opts) {
        const { labels = [], values = [], color = 'var(--primary-color)', height = 200 } = opts;
        if (!values.length) return '<div class="chart-empty">暂无数据</div>';
        const max = Math.max(1, Math.max.apply(null, values));
        const pad = { l: 16, r: 16, t: 20, b: 30 };
        const iw = W - pad.l - pad.r;
        const ih = height - pad.t - pad.b;
        const bw = iw / values.length;
        const rects = values.map((v, i) => {
            const h = (v / max) * ih;
            const x = pad.l + i * bw + bw * 0.15;
            const yTop = pad.t + ih - h;
            return `<rect x="${x}" y="${yTop}" width="${bw * 0.7}" height="${h}" rx="4" style="fill:${color}"><title>${esc(labels[i])}: ${v}</title></rect>
                ${v ? `<text x="${x + bw * 0.35}" y="${yTop - 5}" text-anchor="middle" class="chart-value">${v}</text>` : ''}
                <text x="${x + bw * 0.35}" y="${height - 10}" text-anchor="middle" class="chart-axis">${esc(labels[i])}</text>`;
        }).join('');
        return `<div class="chart-wrap"><svg viewBox="0 0 ${W} ${height}" class="chart-svg" role="img">${rects}</svg></div>`;
    }

    // 横轴标签：太多时抽稀；每个标签可以是两行（数组）
    function xLabelsHtml(labels, xAt, yTop) {
        const step = Math.ceil(labels.length / 10);
        return labels.map((lb, i) => {
            if (!(i % step === 0 || i === labels.length - 1)) return '';
            const lines = Array.isArray(lb) ? lb : [lb];
            return `<text x="${xAt(i)}" y="${yTop}" text-anchor="middle" class="chart-axis">${lines.map((t, k) => `<tspan x="${xAt(i)}" dy="${k ? 13 : 0}">${esc(t)}</tspan>`).join('')}</text>`;
        }).join('');
    }
    const plain = (lb) => (Array.isArray(lb) ? lb.join(' ') : lb);

    // stacked({labels, series:[{name, color, values}], height, percent}) —— 堆叠柱状图（1.57.0）
    //   percent: true 时每根柱按自己的合计画成 100%（看占比）；悬停显示人数和占比
    function stacked(opts) {
        const { labels = [], series = [], height = 220, percent = false } = opts;
        if (!labels.length || !series.length) return '<div class="chart-empty">暂无数据</div>';
        const totals = labels.map((_, i) => series.reduce((a, s) => a + (s.values[i] || 0), 0));
        const max = percent ? 1 : Math.max(1, ...totals);
        const twoLine = labels.some((lb) => Array.isArray(lb));
        const pad = { l: 36, r: 12, t: 12, b: twoLine ? 40 : 28 };
        const iw = W - pad.l - pad.r;
        const ih = height - pad.t - pad.b;
        const bw = iw / labels.length;
        const barW = Math.min(56, bw * 0.62);
        let grid = '';
        for (let k = 0; k <= 4; k++) {
            const yy = pad.t + ih - (ih * k) / 4;
            grid += `<line x1="${pad.l}" x2="${W - pad.r}" y1="${yy}" y2="${yy}" class="chart-grid"/>`;
            grid += `<text x="${pad.l - 6}" y="${yy + 4}" text-anchor="end" class="chart-axis">${percent ? `${k * 25}%` : Math.round((max * k) / 4)}</text>`;
        }
        const cx = (i) => pad.l + i * bw + bw / 2;
        let rects = '';
        labels.forEach((lb, i) => {
            let acc = 0;
            series.forEach((s) => {
                const v = s.values[i] || 0;
                if (!v) return;
                const frac = percent ? (totals[i] ? v / totals[i] : 0) : v / max;
                const h = frac * ih;
                const yTop = pad.t + ih - acc - h;
                const share = totals[i] ? Math.round((v / totals[i]) * 100) : 0;
                rects += `<rect x="${cx(i) - barW / 2}" y="${yTop}" width="${barW}" height="${Math.max(0, h - 0.6)}" style="fill:${s.color}"><title>${esc(plain(lb))} ${esc(s.name)}: ${v} 人（${share}%）</title></rect>`;
                if (h >= 13) rects += `<text x="${cx(i)}" y="${yTop + h / 2 + 4}" text-anchor="middle" class="chart-in">${v}</text>`;
                acc += h;
            });
        });
        const legend = `<div class="chart-legend">${series.map((s) => `<span><i style="background:${s.color}"></i>${esc(s.name)}</span>`).join('')}</div>`;
        return `<div class="chart-wrap"><svg viewBox="0 0 ${W} ${height}" class="chart-svg" role="img">${grid}${xLabelsHtml(labels, cx, height - pad.b + 16)}${rects}</svg>${legend}</div>`;
    }

    // box({labels, boxes:[{min, q1, median, q3, max, mean}|null], yMin, yMax, invert, height, yFormat, yTitle}) —— 箱线图（1.57.0）
    //   盒子 = 中间一半人（四分位 Q1～Q3），中线 = 中位数，菱形 = 平均数，须 = 最好～最差。invert: 小的值画在上面（名次 / 位置）
    function box(opts) {
        const { labels = [], boxes = [], height = 230, yFormat = (v) => Utils.formatNumber(v, 0), invert = false } = opts;
        const vals = [];
        boxes.forEach((b) => { if (b) vals.push(b.min, b.max); });
        if (!labels.length || !vals.length) return '<div class="chart-empty">暂无数据</div>';
        let yMin = opts.yMin != null ? opts.yMin : Math.min(...vals);
        let yMax = opts.yMax != null ? opts.yMax : Math.max(...vals);
        if (yMax === yMin) { yMax += 1; yMin -= 1; }
        const twoLine = labels.some((lb) => Array.isArray(lb));
        const pad = { l: 48, r: 12, t: opts.yTitle ? 24 : 12, b: twoLine ? 40 : 28 };
        const iw = W - pad.l - pad.r;
        const ih = height - pad.t - pad.b;
        const bw = iw / labels.length;
        const y = (v) => (invert ? pad.t + ((v - yMin) / (yMax - yMin)) * ih : pad.t + ih - ((v - yMin) / (yMax - yMin)) * ih);
        const cx = (i) => pad.l + i * bw + bw / 2;
        let grid = '';
        for (let k = 0; k <= 4; k++) {
            const v = yMin + ((yMax - yMin) * k) / 4;
            grid += `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y(v)}" y2="${y(v)}" class="chart-grid"/>`;
            grid += `<text x="${pad.l - 6}" y="${y(v) + 4}" text-anchor="end" class="chart-axis">${esc(yFormat(v))}</text>`;
        }
        if (opts.yTitle) grid += `<text x="${pad.l - 6}" y="12" text-anchor="end" class="chart-axis chart-axis-title">${esc(opts.yTitle)}</text>`;
        const color = opts.color || 'var(--primary-color)';
        const bwid = Math.min(44, bw * 0.5);
        const shapes = boxes.map((b, i) => {
            if (!b) return '';
            const x0 = cx(i) - bwid / 2;
            const t = `${esc(plain(labels[i]))}
最好 ${yFormat(b.min)} · Q1 ${yFormat(b.q1)} · 中位数 ${yFormat(b.median)} · Q3 ${yFormat(b.q3)} · 最差 ${yFormat(b.max)}${b.mean != null ? ` · 平均 ${yFormat(b.mean)}` : ''}`;
            const top = Math.min(y(b.q1), y(b.q3));
            const hgt = Math.abs(y(b.q3) - y(b.q1));
            return `<g><title>${t}</title>
                <line x1="${cx(i)}" x2="${cx(i)}" y1="${y(b.min)}" y2="${y(b.max)}" style="stroke:#9ca3af;stroke-width:1.4"/>
                <line x1="${cx(i) - bwid / 4}" x2="${cx(i) + bwid / 4}" y1="${y(b.min)}" y2="${y(b.min)}" style="stroke:#9ca3af;stroke-width:1.4"/>
                <line x1="${cx(i) - bwid / 4}" x2="${cx(i) + bwid / 4}" y1="${y(b.max)}" y2="${y(b.max)}" style="stroke:#9ca3af;stroke-width:1.4"/>
                <rect x="${x0}" y="${top}" width="${bwid}" height="${Math.max(1, hgt)}" rx="3" style="fill:${color};fill-opacity:0.22;stroke:${color};stroke-width:1.4"/>
                <line x1="${x0}" x2="${x0 + bwid}" y1="${y(b.median)}" y2="${y(b.median)}" style="stroke:${color};stroke-width:2.6"/>
                ${b.mean != null ? `<path d="M${cx(i)},${y(b.mean) - 5} L${cx(i) + 5},${y(b.mean)} L${cx(i)},${y(b.mean) + 5} L${cx(i) - 5},${y(b.mean)} Z" style="fill:#fff;stroke:#2b2420;stroke-width:1.2"/>` : ''}
            </g>`;
        }).join('');
        const legend = '<div class="chart-legend"><span><i style="background:rgba(232,119,34,0.3)"></i>中间一半人（Q1～Q3）</span><span>━ 中位数</span><span>◇ 平均数</span><span>│ 最好～最差</span></div>';
        return `<div class="chart-wrap"><svg viewBox="0 0 ${W} ${height}" class="chart-svg" role="img">${grid}${xLabelsHtml(labels, cx, height - pad.b + 16)}${shapes}</svg>${legend}</div>`;
    }

    // stackRows({rows:[{label(html), title}], series:[{name, color, values}], percent}) —— 横向堆叠条（1.57.1，HTML 不是 SVG）
    //   每次考试一行，条子能拉长，字号不随图缩放；每段至少能放下数字（flex 按人数分，min-width 保底），悬停看人数和占比
    function stackRows(opts) {
        const { rows = [], series = [], percent = false } = opts;
        if (!rows.length || !series.length) return '<div class="chart-empty">暂无数据</div>';
        const totals = rows.map((_, i) => series.reduce((a, s) => a + (s.values[i] || 0), 0));
        const max = Math.max(1, ...totals);
        const body = rows.map((row, i) => {
            const segs = series.map((s) => {
                const v = s.values[i] || 0;
                if (!v) return '';
                const share = totals[i] ? Math.round((v / totals[i]) * 100) : 0;
                return `<span class="cr-seg" style="flex:${v} 1 0;background:${s.color}" title="${esc(row.title || '')} ${esc(s.name)}: ${v} 人（${share}%）">${v}</span>`;
            }).join('');
            const width = percent ? 100 : (totals[i] / max) * 100;
            return `<div class="cr-row"><div class="cr-label">${row.label}</div><div class="cr-track"><div class="cr-bar" style="width:${width.toFixed(1)}%">${segs}</div></div><div class="cr-total">${totals[i]}</div></div>`;
        }).join('');
        const legend = `<div class="chart-legend">${series.map((s) => `<span><i style="background:${s.color}"></i>${esc(s.name)}</span>`).join('')}</div>`;
        return `<div class="chart-rows">${body}</div>${legend}`;
    }

    window.SvgChart = { line, bars, stacked, box, stackRows };
})();
