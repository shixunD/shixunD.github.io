// examAnalysisPage.js —— 成绩页「📊 分析」子标签（1.56.0 起，1.57.0 重做）：多次考试的排名变化分析
// 全局命名空间：window.ExamAnalysisPage
// 计算在 scripts/models/examAnalysis.js（只读）；分析设置（口径、分层线、不参与的考试、只看最近几次）按班级记在
// localStorage teachingPanel.examAnalysis.<班级id>（这台电脑上的查看偏好，不进 state / .db）。
// 唯一会改数据的地方：概况表里的「年级参考人数」输入框，写进考试的 gradeTotal（ExamModel.update）。
// 版面：设置 → 怎么看 → 总结 → 整体走势图（多张） → 每次考试概况 → 每一步的变化 → 分层流动 → 学生类型（含另外留意）→ 全体学生一览（可展开个人小卡片）

(function () {
    'use strict';

    const esc = (s) => Utils.escapeHtml(s);
    const A = () => window.ExamAnalysis;
    // 各层颜色：靠前绿、中间灰、靠后红。层数不是 5 时按位置在这五个颜色之间插值
    const LAYER_PALETTE = ['#1e8e3e', '#7cb342', '#9ca3af', '#f29a4a', '#d93025'];
    function layerColor(i, nL) {
        if (nL <= 1) return LAYER_PALETTE[0];
        const t = (i / (nL - 1)) * (LAYER_PALETTE.length - 1);
        const k = Math.min(LAYER_PALETTE.length - 2, Math.floor(t));
        const f = t - k;
        const hex = (h) => [1, 3, 5].map((o) => parseInt(h.slice(o, o + 2), 16));
        const a = hex(LAYER_PALETTE[k]);
        const b = hex(LAYER_PALETTE[k + 1]);
        return '#' + a.map((v, m) => Math.round(v + (b[m] - v) * f).toString(16).padStart(2, '0')).join('');
    }
    const KIND_COLORS = { bigUp: '#1e8e3e', smallUp: '#8fd19e', flat: '#d6d3d1', smallDown: '#f3a39b', bigDown: '#d93025' };
    let openId = null;   // 全体学生一览里展开的学生

    function lsKey() { return `teachingPanel.examAnalysis.${AppState.getActiveClassId()}`; }
    function loadCfg() {
        try {
            const v = JSON.parse(Utils.lsGet(lsKey(), '') || '{}');
            return v && typeof v === 'object' ? v : {};
        } catch (e) { return {}; }
    }
    function saveCfg(cfg) { Utils.lsSet(lsKey(), JSON.stringify(cfg)); }

    // 考试名：完整显示（可换行），紫色；前面的日期灰色小字。名次、人数这些数字用 .ea-n（深色等宽数字），一眼分开
    const md = (exam) => String(exam.date || '').slice(5);
    const exName = (exam, withDate) => `${withDate === false ? '' : `<span class="ea-date">${esc(md(exam))}</span>`}<span class="ea-exam">${esc(exam.name)}</span>`;
    const n = (v) => `<span class="ea-n">${v}</span>`;
    const na = '<span class="ea-na">—</span>';
    const fmt = (v, d) => (v == null || Number.isNaN(v) ? na : Utils.formatNumber(v, d == null ? 1 : d));
    const pctOf = (v) => (v == null ? na : `${Math.round(v * 100)}%`);
    const rText = (r) => A().rText(r);
    // 名次占参考人数的比例，灰色小字跟在名次后面（1.57.7，Auson）
    const ofTotal = (rank, total) => (rank == null || !total ? '' : `<small class="ea-of">${Math.round((rank / total) * 100)}%</small>`);
    const stepIdx = (i) => `第${i + 1}次`;
    // 比较的两头（1.57.6，Auson）：箭头、标签、日期、考试名各占一栏，上下两行各自左对齐，箭头在第二行最前面
    //   一组考试：一次 = 日期 + 考试名；多次 = 日期（连续且超过 3 次写「首～末」）+「N 次平均」
    const examPart = (exam, tag) => ({ tag, date: esc(md(exam)), name: `<span class="ea-exam">${esc(exam.name)}</span>` });
    const groupPart = (res, G, tag) => {
        if (G.length === 1) return examPart(res.exams[G[0]], tag);
        const ex = G.map((i) => res.exams[i]);
        const contiguous = G.every((v, k) => !k || v === G[k - 1] + 1);
        const date = contiguous && ex.length > 3 ? `${esc(md(ex[0]))}～${esc(md(ex[ex.length - 1]))}` : ex.map((e) => esc(md(e))).join('、');
        return { tag, date, name: `<span class="ea-grp-n">${ex.length} 次平均</span>`, title: ex.map((e) => e.name).join('、') };
    };
    const pairHtml = (a, b) => {
        const hasTag = !!(a.tag || b.tag);
        const line = (x, arrow) => `<span class="ea-pair-arrow">${arrow ? '→' : ''}</span>${hasTag ? `<b class="ea-pair-tag">${x.tag || ''}</b>` : ''}<span class="ea-pair-date">${x.date}</span><span class="ea-pair-name"${x.title ? ` title="${esc(x.title)}"` : ''}>${x.name}</span>`;
        return `<div class="ea-pair${hasTag ? '' : ' ea-pair-notag'}">${line(a, false)}${line(b, true)}</div>`;
    };
    // 对比的标题：相邻两次 / 前后两半 / 自定义两组
    const cmpLabel = (res, t) => {
        if (!Array.isArray(t.from)) return pairHtml(examPart(res.exams[t.from]), examPart(res.exams[t.to]));
        const tag = t.group === 'halves' ? ['前一半', '后一半'] : ['前一组', '后一组'];
        return pairHtml(groupPart(res, t.from, tag[0]), groupPart(res, t.to, tag[1]));
    };
    // 学生的名次走势：5 次以内写数字；更多次画一条小折线（越上越靠前）
    function pathHtml(row, K) {
        if (K <= 5) return `<span class="ea-path">${row.ranks.map((v) => (v == null ? '—' : v)).join(' → ')}</span>`;
        return spark(row.pos);
    }
    function spark(pos) {
        const pts = pos.map((p, i) => ({ p, i })).filter((q) => q.p != null);
        if (pts.length < 2) return na;
        const W = 110;
        const H = 26;
        const x = (i) => 3 + ((W - 6) * i) / (pos.length - 1);
        const lo = Math.min(...pts.map((q) => q.p));
        const hi = Math.max(...pts.map((q) => q.p));
        const y = (p) => 3 + (hi === lo ? (H - 6) / 2 : ((p - lo) / (hi - lo)) * (H - 6));
        const d = pts.map((q, k) => `${k ? 'L' : 'M'}${x(q.i).toFixed(1)},${y(q.p).toFixed(1)}`).join(' ');
        const last = pts[pts.length - 1];
        return `<svg class="ea-spark" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}"><path d="${d}" style="fill:none;stroke:var(--primary-color);stroke-width:1.6"/><circle cx="${x(last.i)}" cy="${y(last.p)}" r="2.6" style="fill:var(--primary-color)"/></svg>`;
    }

    function render(view) {
        const cfg = loadCfg();
        const res = A().analyze(cfg);
        const K = res.exams.length;
        view.innerHTML = `
            <div class="card ea-card">
                ${K ? '<button type="button" class="btn-secondary btn-sm ea-pdf" data-ea-pdf title="生成 A4 版面，在打印窗口里选「另存为 PDF」">🖨️ 导出 PDF</button>' : ''}
                ${controlsHtml(res, cfg)}
                ${guideHtml(res)}
            </div>
            ${!res.all.length ? '<div class="card empty-message">还没有录入成绩的考试。先在「📋 成绩」里新建考试并导入成绩。</div>'
                : !K ? `<div class="card empty-message">${res.skipped.length ? `选中的考试都没有${res.basisLabel}，换成另一种排名口径或多选几场考试。` : '没有选中考试，点上面的考试名称把它加进来。'}</div>`
                : `
                ${sparseHtml(res)}
                ${summaryHtml(res)}
                ${chartsHtml(res)}
                ${overviewHtml(res)}
                ${segmentsHtml(res)}
                ${K >= 2 ? typesHtml(res) : ''}
                ${K >= 2 ? changeCardHtml(res) : ''}
                ${tableHtml(res)}
            `}
        `;
        bind(view, cfg, res);
    }

    // ---------- 设置区 ----------
    function controlsHtml(res, cfg) {
        const gradeOff = !res.anyGrade;
        const K = res.exams.length;
        const last = K ? res.perExam[K - 1] : null;
        const LN = res.layerNames;
        const cuts = last ? last.cuts : [];
        const nL = res.nLayers;
        const cutsRow = last ? `
            <div class="ea-row ea-cuts-row">
                <span class="ea-label">分层</span>
                <label class="ea-layers">分 <input type="number" min="2" max="10" step="1" inputmode="numeric" class="ea-num" data-layers value="${nL}"> 层，每层 ${n(`${Math.round(1000 / nL) / 10}%`)}</label>
                <div class="ea-cuts">
                    ${LN.map((l, i) => `<span class="ea-cut" style="--c:${layerColor(i, nL)}"><span>${l}</span><span class="ea-cut-range">${esc(A().layerRange(i, cuts, last.total))}</span></span>`).join('')}
                </div>
            </div>
            <div class="hint">每次考试按自己的参考人数分层${res.basis === 'grade' ? '（分界取整十）' : ''}；上面的名次是最近一次 ${exName(last.exam, false)} 的。层数可以填 2～10。</div>` : '';
        const recentOpts = res.all.length > 5 ? `
                <label class="ea-recent">只看最近 <select data-recent>
                    ${[0, 5, 10, 20].filter((v) => !v || v < res.all.length).map((v) => `<option value="${v}" ${Number(cfg.recent || 0) === v ? 'selected' : ''}>${v ? `${v} 次` : '全部'}</option>`).join('')}
                </select></label>` : '';
        return `
            <div class="ea-controls">
                <div class="ea-row">
                    <span class="ea-label">按什么排名分析</span>
                    <span class="ea-toggle">
                        <button type="button" class="${res.basis === 'grade' ? 'active' : ''}" data-basis="grade" ${gradeOff ? 'disabled title="选中的考试都没有年级排名"' : ''}>年级排名</button>
                        <button type="button" class="${res.basis === 'class' ? 'active' : ''}" data-basis="class">班级排名</button>
                    </span>
                    ${recentOpts}
                </div>
                <div class="ea-row ea-exams">
                    <span class="ea-label">参与分析的考试</span>
                    ${res.all.map((e) => {
                        const on = res.off.indexOf(e.id) < 0;
                        const skip = res.skipped.some((x) => x.id === e.id);
                        return `<button type="button" class="ea-chip ${on ? 'on' : ''} ${skip ? 'skip' : ''}" data-exam="${e.id}" title="${on ? '点一下：不参与分析' : '点一下：参与分析'}">${exName(e)}${skip ? `<small>（无${res.basisLabel}）</small>` : ''}</button>`;
                    }).join('')}
                </div>
                ${res.basis === 'grade' ? totalsHint(res, cfg) : `<div class="hint">班级排名口径：参考人数 = 那次班里有名次的人数。${res.anyGrade ? '' : '选中的考试都没有年级排名。'}</div>`}
                ${cutsRow}
            </div>`;
    }

    function totalsHint(res, cfg) {
        const miss = res.perExam.filter((p) => p.totalSrc === 'estimate' || p.totalSrc === 'input');
        return `
            <div class="ea-row">
                <span class="ea-label">年级参考人数</span>
                <span class="hint ea-inline-hint">每次考试单独填，在下面「每次考试概况」表里，也可以在新建 / 编辑考试时填。${miss.length ? `<b>${miss.length} 次没填</b>，` : '没填的考试'}按 <input type="number" min="1" class="ea-num" data-cfg="size" value="${cfg.size || ''}" placeholder="自动"> 人算${!cfg.size ? '（不填就按班里出现过的最大年级名次估算，多半偏少）' : ''}。</span>
            </div>`;
    }

    function guideHtml(res) {
        const T = res.T;
        const pct = (x) => `${Math.round((x - 1) * 100)}%`;
        const minAbs = T.minAbs[res.basis];
        return `
            <details class="ea-guide">
                <summary>这个面板怎么看（分析框架和阈值）</summary>
                <ol>
                    <li><b>先换算成「位置」</b>：位置 = 名次 ÷ 参考人数，比如 480 人里第 96 名 = 前 20%。每次参考人数不一样（有人缺考、有班没考），直接比名次会失真，所以趋势、分层都按位置算。${res.basis === 'grade' ? '年级参考人数请在概况表里填准。' : ''}</li>
                    <li><b>分层</b>：填几层就按参考人数平均分几层（默认 5 层，每层 20%），每次考试按自己的参考人数算分界名次${res.basis === 'grade' ? '，取整十（如 480 人分 5 层：100、190、290、380）' : ''}，第 1 层最靠前。</li>
                    <li><b>名次变化按比例看</b>：第 10 名到第 5 名，和第 300 名到第 150 名分量差不多。相邻两次分五档：位置变化在 ${pct(T.flatRatio)} 以内或少于 ${T.minFlat[res.basis]} 名 = 基本不变；变成原来的 ${T.bigRatio} 倍以上或 1/${T.bigRatio} 以内、且至少动了 ${minAbs} 名 = 大幅；中间 = 小幅。「↑12%」= 位置比上次往前了 12%。</li>
                    <li><b>每个学生都归一个类型</b>（3 次及以上；只有 2 次时就是那一步的档位）。按这个顺序判断，先符合哪个就是哪个：
                        <br>① 5 次以上、多数步子都大、大升大降都有 → 大起大落 / 波动中上升 / 波动中下滑；
                        <br>② 有方向一致的趋势（用「两两斜率的中位数」拟合，个别一次偏离影响不大；3 次要求两步同向，4 次以上方向一致程度 ≥ ${T.trendTau}），趋势线首尾累计 ${pct(T.trendRatio)} 以上 → 主要靠一次次小变化累积的叫<b>小步累积进步 / 退步</b>，靠一两次大跳的叫持续进步 / 退步；
                        <br>③ 前后两段各自平稳、两段差 ${pct(T.shiftRatio)} 以上，后一段至少 2 次 → 台阶式上升 / 下滑；
                        <br>④ 前面几次没有走势、最近一次比之前偏 ${pct(T.recentRatio)} 以上 → 最近突然上升 / 下滑；
                        <br>⑤ 某一次和前后两边都差 ${pct(T.spikeRatio)} 以上、方向相同，而前后两边彼此接近 → 偶发失常 / 超常（第一次和最后一次不算；8 次以上只看最近 4 次，更早的只作标签）；
                        <br>⑥ 有大幅升也有大幅降 → 大起大落；首尾相比仍明显前进 / 后退的叫波动中上升 / 下滑；
                        <br>⑦ 位置很稳（标准差约 ${pct(T.stableSd)} 以内、没有一步超过 ${pct(T.stableStep)}）→ 稳定；其余 → 小幅起伏（括号写整体略偏哪边）。</li>
                    <li><b>离分层线很近</b>：最近一次离某条分层线很近（${res.basis === 'grade' ? `年级参考人数的 ${Math.round(T.bandFrac.grade * 100)}% 以内，至少 ${T.minAbs.grade} 名` : `参考人数的 ${Math.round(T.bandFrac.class * 100)}% 以内`}）。「再退 3 名掉到第4层」= 现在在第 3 层的末尾；「再进 5 名升到第2层」= 现在在第 3 层的最前面。</li>
                    <li><b>远超一般波动</b>：某一步的大幅变化，超出这一次全班变化中位数 ± ${T.outlierK} 倍稳健标准差（统计上的异常值），值得核对成绩或找学生聊。</li>
                    <li><b>分数和名次走向不一致</b>：比班级平均高出的百分点变了 5 个点以上，名次却往反方向动了 20% 以上。多半是这次全年级整体变了（试卷难易、本班和年级走得不一样），看名次比看分数可靠。</li>
                    <li><b>统计量</b>：标准差 = 大家离平均有多远（越大越分散）；Q1～Q3 = 中间一半人的范围；偏度 &gt; 0 = 高分少、低分多，&lt; 0 = 低分少、高分多；名次相关 = 相邻两次全班排序有多一致（1 = 完全一样，越低说明这次洗牌越厉害）。</li>
                    <li>模拟检验（3～20 次考试）：植入的持续、小步累积、台阶、偶发、最近突变基本都能认出来；名次再加 3% 的随机抖动，类型大类基本不变。但只有 3 次考试时，起伏大的学生约有一成会碰巧被判成趋势或台阶，考试次数越多越可靠。</li>
                </ol>
            </details>`;
    }

    // ---------- 数据少时的提示 ----------
    function sparseHtml(res) {
        const K = res.exams.length;
        const parts = [];
        if (K === 1) parts.push('只有 1 次考试：只能看分层和离分层线很近的学生。2 次起能看变化，3 次起能判断类型（趋势、台阶、偶发……）。');
        else if (K === 2) parts.push('只有 2 次考试：能看这一次的变化和分层流动；3 次起才能判断趋势、台阶、偶发这些类型。');
        else if (K === 3) parts.push('只有 3 次考试：类型判断只能当参考，起伏大的学生有可能碰巧被判成趋势或台阶，多几次考试会更准。');
        if (res.skipped.length) parts.push(`没有${res.basisLabel}、本次跳过：${res.skipped.map((e) => exName(e)).join('、')}。`);
        return parts.length ? `<div class="card ea-note">${parts.join('<br>')}</div>` : '';
    }

    // ---------- 总结 ----------
    function summaryHtml(res) {
        const K = res.exams.length;
        const pe = res.perExam;
        const items = [];
        items.push(`共 ${n(K)} 次考试（${exName(res.exams[0])}${K > 1 ? `<span class="ea-arrow">→</span>${exName(res.exams[K - 1])}` : ''}），按${res.basisLabel}分析。`);
        const a = pe[0];
        const b = pe[K - 1];
        if (res.basis === 'grade' && K >= 2) {
            items.push(`全班平均位置 ${n(A().posText(a.pos.mean))} → ${n(A().posText(b.pos.mean))}，位置中位数 ${n(A().posText(a.pos.median))} → ${n(A().posText(b.pos.median))}（名次中位数 ${n(Math.round(a.rank.median))} → ${n(Math.round(b.rank.median))}，平均数 ${n(Math.round(a.rank.mean))} → ${n(Math.round(b.rank.mean))}）。`);
            const spread = b.pos.sd > a.pos.sd * 1.1 ? '，全班拉开了' : b.pos.sd < a.pos.sd * 0.9 ? '，全班更集中了' : '';
            items.push(`第1层 ${n(a.layers[0])} → ${n(b.layers[0])} 人，${res.layerNames[res.nLayers - 1]} ${n(a.layers[res.nLayers - 1])} → ${n(b.layers[res.nLayers - 1])} 人；名次离散程度（位置标准差）${n(pctOf(a.pos.sd))} → ${n(pctOf(b.pos.sd))}${spread}。`);
        } else {
            items.push(`最近一次各层人数：${b.layers.map((v, i) => `${res.layerNames[i]} ${n(v)}`).join('、')}。`);
        }
        if (K >= 2) {
            const s = res.stepSummary[K - 2];
            items.push(`最近一步：大幅进步 ${n(s.count.bigUp)} 人、大幅退步 ${n(s.count.bigDown)} 人，其余 ${n(s.n - s.count.bigUp - s.count.bigDown)} 人小幅变化或基本不变${s.rho != null ? `；和上次的名次相关 ${n(fmt(s.rho, 2))}${s.rho < 0.7 ? '，这次洗牌比较厉害' : ''}` : ''}。`);
        }
        if (K >= 3) {
            const c = (k) => res.byType[k].length;
            const good = c('creepUp') + c('trendUp') + c('shiftUp') + c('swingUp');
            const bad = c('creepDown') + c('trendDown') + c('shiftDown') + c('swingDown');
            items.push(`整体往前走的 ${n(good)} 人（其中小步累积 ${n(c('creepUp'))}），往后走的 ${n(bad)} 人（其中小步累积 ${n(c('creepDown'))}、台阶式下滑 ${n(c('shiftDown'))}）；最近突然下滑 ${n(c('recentDown'))} 人，偶发失常 ${n(c('spikeLow'))} 人，大起大落 ${n(c('volatile'))} 人，稳定或小幅起伏 ${n(c('stable') + c('drift'))} 人。`);
        }
        const L = res.lists;
        items.push(`离分层线很近的 ${n(L.boundary.length)} 人${L.mismatch.length ? `，分数和名次走向不一致 ${n(L.mismatch.length)} 次` : ''}${L.missing.length ? `，最近一次缺考或缺排名 ${n(L.missing.length)} 人` : ''}。`);
        return `<div class="card"><h3 class="section-title ea-first">总结</h3><ul class="ea-summary">${items.map((x) => `<li>${x}</li>`).join('')}</ul></div>`;
    }

    // ---------- 整体走势图（多张，分类呈现） ----------
    function chartsHtml(res) {
        const pe = res.perExam;
        const K = pe.length;
        const labels = pe.map((p) => [md(p.exam), p.exam.name.length > 8 ? p.exam.name.slice(0, 7) + '…' : p.exam.name]);
        const pctFmt = (v) => `${Math.round(v)}%`;
        const charts = [];
        const wide = [];   // 各层人数、每一步的变化构成：放在下面一行，横向条，能拉长，数字都放得下（Auson，1.57.1）
        const card = (title, hint, html) => `<div class="ea-chart"><div class="ea-chart-title">${title}</div><div class="hint">${hint}</div>${html}</div>`;
        const add = (title, hint, html) => charts.push(card(title, hint, html));
        // 图下面的数字表：每次考试一列，每条线一行（1.57.7，Auson：不能只靠看长短）
        const dates = pe.map((p) => md(p.exam));
        const numTable = (rows) => `<div class="ea-scroll ea-chart-nums-wrap"><table class="ea-chart-nums">
            <thead><tr><th></th>${dates.map((d) => `<th>${d}</th>`).join('')}</tr></thead>
            <tbody>${rows.map((r) => `<tr><th><i class="ea-key${r.dashed ? ' ea-key-dash' : ''}" style="${r.color ? `border-color:${r.color}` : 'border-color:transparent'}"></i>${r.name}</th>${r.values.map((v) => `<td>${v == null ? '—' : `${Math.round(v)}%`}</td>`).join('')}</tr>`).join('')}</tbody>
        </table></div>`;
        const addWide = (title, hint, html) => wide.push(card(title, hint, html));
        const rowLabel = (exam) => `<span class="ea-date">${md(exam)}</span><span class="ea-exam">${esc(exam.name)}</span>`;
        const isGrade = res.basis === 'grade';
        add(isGrade ? '全班在年级里的位置 · 平均得分率' : '平均得分率',
            isGrade ? '位置换成「超过年级百分之几」，越高越靠前。实线平均数、虚线中位数；灰线是平均得分率（试卷难易会影响它，位置不受影响）。' : '班级口径下名次总在中间，这里只看得分率。',
            SvgChart.line({
                labels: labels.map((l) => l[0]),
                series: [
                    ...(isGrade ? [
                        { name: '位置·平均', color: 'var(--primary-color)', values: pe.map((p) => (p.pos.mean == null ? null : (1 - p.pos.mean) * 100)), format: (v) => `超过 ${Math.round(v)}%` },
                        { name: '位置·中位数', color: '#1f6fb5', dashed: true, values: pe.map((p) => (p.pos.median == null ? null : (1 - p.pos.median) * 100)), format: (v) => `超过 ${Math.round(v)}%` }
                    ] : []),
                    { name: '平均得分率', color: '#9ca3af', values: pe.map((p) => (p.score.meanRatio == null ? null : p.score.meanRatio * 100)) }
                ],
                yMin: 0, yMax: 100, height: 210, yFormat: pctFmt
            }) + numTable([
                ...(isGrade ? [
                    { name: '超过·平均', color: 'var(--primary-color)', values: pe.map((p) => (p.pos.mean == null ? null : (1 - p.pos.mean) * 100)) },
                    { name: '超过·中位', color: '#1f6fb5', dashed: true, values: pe.map((p) => (p.pos.median == null ? null : (1 - p.pos.median) * 100)) }
                ] : []),
                { name: '得分率', color: '#9ca3af', values: pe.map((p) => (p.score.meanRatio == null ? null : p.score.meanRatio * 100)) }
            ]));
        if (isGrade) {
            add('名次分布（箱线图）', '每次考试全班的位置分布，上面 = 靠前。盒子越长 = 中间一半人越分散；盒子整体往上 = 全班往前。',
                SvgChart.box({
                    labels,
                    boxes: pe.map((p) => (p.pos.min == null ? null : { min: p.pos.min * 100, q1: p.pos.q1 * 100, median: p.pos.median * 100, q3: p.pos.q3 * 100, max: p.pos.max * 100, mean: p.pos.mean * 100 })),
                    yMin: 0, yMax: 100, invert: true, height: 230, yFormat: (v) => `前${Math.round(v)}%`
                }) + numTable([
                    { name: '最好', values: pe.map((p) => (p.pos.min == null ? null : p.pos.min * 100)) },
                    { name: '前¼处', values: pe.map((p) => (p.pos.q1 == null ? null : p.pos.q1 * 100)) },
                    { name: '中位数', values: pe.map((p) => (p.pos.median == null ? null : p.pos.median * 100)) },
                    { name: '后¼处', values: pe.map((p) => (p.pos.q3 == null ? null : p.pos.q3 * 100)) },
                    { name: '最差', values: pe.map((p) => (p.pos.max == null ? null : p.pos.max * 100)) }
                ]) + '<div class="ea-chart-nums-note">数字是「在年级前百分之几」，越小越靠前。</div>');
        }
        addWide('各层人数', '每次考试各层有几人（每次按自己的参考人数分层），右边是总人数。绿色多、红色少 = 全班整体靠前。',
            SvgChart.stackRows({ rows: pe.map((p) => ({ label: rowLabel(p.exam), title: `${md(p.exam)} ${p.exam.name}` })), series: res.layerNames.map((name, i) => ({ name, color: layerColor(i, res.nLayers), values: pe.map((p) => p.layers[i]) })) }));
        add('离散程度（标准差）', `${isGrade ? '橙线：名次的标准差（按参考人数换成百分比）；' : ''}灰线：分数的标准差（按满分换成百分比）。线往上 = 全班拉开差距，往下 = 更集中。`,
            SvgChart.line({
                labels: labels.map((l) => l[0]),
                series: [
                    ...(isGrade ? [{ name: '名次标准差', color: 'var(--primary-color)', values: pe.map((p) => (p.pos.sd == null ? null : p.pos.sd * 100)) }] : []),
                    { name: '分数标准差', color: '#6b7280', dashed: true, values: pe.map((p) => (p.score.sd == null || !p.score.full ? null : (p.score.sd / p.score.full) * 100)) }
                ],
                yMin: 0, height: 190, yFormat: pctFmt
            }) + numTable([
                ...(isGrade ? [{ name: '名次', color: 'var(--primary-color)', values: pe.map((p) => (p.pos.sd == null ? null : p.pos.sd * 100)) }] : []),
                { name: '分数', color: '#6b7280', dashed: true, values: pe.map((p) => (p.score.sd == null || !p.score.full ? null : (p.score.sd / p.score.full) * 100)) }
            ]));
        if (K >= 2) {
            const st = res.stepSummary;
            addWide('每一步的变化构成', '相邻两次之间（「→半期考试」= 上一次到半期考试这一步），全班大幅 / 小幅进步、基本不变、小幅 / 大幅退步各几人（按占比画，右边是两次都有名次的人数）。',
                SvgChart.stackRows({
                    rows: st.map((s) => ({ label: `<span class="ea-date">${md(res.exams[s.from])}→${md(res.exams[s.to])}</span><span class="ea-exam">→${esc(res.exams[s.to].name)}</span>`, title: `${res.exams[s.from].name} → ${res.exams[s.to].name}` })),
                    percent: true,
                    series: Object.keys(KIND_COLORS).map((k) => ({ name: A().KIND_LABELS[k], color: KIND_COLORS[k], values: st.map((s) => s.count[k]) }))
                }));
        }
        return `<div class="card"><h3 class="section-title ea-first">整体走势图</h3><div class="ea-charts">${charts.join('')}</div>${wide.length ? `<div class="ea-charts-wide">${wide.join('')}</div>` : ''}</div>`;
    }

    // ---------- 每次考试概况 ----------
    function overviewHtml(res) {
        const pe = res.perExam;
        const grade = res.basis === 'grade';
        const LN = res.layerNames;
        const srcText = { exam: '', fixed: '（填的人数比班里最大名次还少，按最大名次算）', input: '（统一填的人数）', estimate: '（没填，按班里最大名次估算）', class: '' };
        return `
            <div class="card">
                <h3 class="section-title ea-first">每次考试概况</h3>
                <p class="hint">名次的平均数会被个别很靠后的人拉大，中位数不会，两个一起看。标准差越大 = 全班越分散。${grade ? '年级参考人数直接在表里改，改完马上重算（存进这次考试）；标「估」的是没填、按班里最大名次估算的。' : ''}</p>
                <div class="ea-scroll"><table class="simple-table ea-table ea-ov">
                    <thead><tr>
                        <th class="ea-sticky">考试</th>${grade ? '<th>年级<br>参考人数</th>' : '<th>有名次</th>'}
                        <th>名次<br>平均数</th><th>名次<br>中位数</th><th>名次<br>标准差</th><th>中间一半人<br>Q1～Q3</th><th>最好～最差</th>
                        <th>均分/满分</th><th>分数<br>方差</th><th>分数<br>标准差</th><th>偏度</th>
                        ${LN.map((l, i) => `<th style="color:${layerColor(i, res.nLayers)}">${l}</th>`).join('')}
                    </tr></thead>
                    <tbody>${pe.map((p) => `<tr>
                        <td class="ea-sticky ea-exam-cell">${exName(p.exam)}</td>
                        ${grade ? `<td class="ea-nowrap"><input type="number" min="1" class="ea-num ea-total ${p.totalSrc === 'estimate' ? 'ea-est' : ''}" data-total="${p.exam.id}" value="${p.exam.gradeTotal || ''}" placeholder="${p.total}" title="年级参考总人数${esc(srcText[p.totalSrc] || '')}">${p.totalSrc === 'estimate' ? '<small class="ea-warn">估</small>' : ''}</td>` : `<td>${n(p.total)}</td>`}
                        <td class="ea-nowrap">${n(fmt(p.rank.mean, 1))}${ofTotal(p.rank.mean, p.total)}</td><td class="ea-nowrap">${n(fmt(p.rank.median, 1))}${ofTotal(p.rank.median, p.total)}</td><td>${n(fmt(p.rank.sd, 1))}</td>
                        <td>${p.rank.q1 == null ? na : n(`${Math.round(p.rank.q1)}～${Math.round(p.rank.q3)}`)}</td>
                        <td>${p.rank.min == null ? na : n(`${p.rank.min}～${p.rank.max}`)}</td>
                        <td class="ea-nowrap">${n(fmt(p.score.mean, 1))}<small>/${p.score.full}</small> <small>${pctOf(p.score.meanRatio)}</small></td>
                        <td>${n(fmt(p.score.variance, 1))}</td><td>${n(fmt(p.score.sd, 1))}</td><td>${n(fmt(p.score.skew, 2))}</td>
                        ${p.layers.map((v, i) => `<td title="${esc(A().layerRange(i, p.cuts, p.total))}">${n(v)}</td>`).join('')}
                    </tr>`).join('')}</tbody>
                </table></div>
            </div>`;
    }

    // ---------- 两组考试对比 + 每一步的变化 + 分层流动：三块关系紧，放在同一张卡里，中间用分隔线隔开（1.57.5，Auson） ----------
    function changeCardHtml(res) {
        return `
            <div class="card ea-change-card">
                ${compareHtml(res)}
                ${stepsHtml(res)}
                ${transitionsHtml(res)}
            </div>`;
    }

    // 两组考试对比（1.57.3，Auson）：点泡泡选前一组、后一组，前一组必须都早于后一组
    function compareHtml(res) {
        const C = res.compare;
        const K = res.exams.length;
        const maxA = C.a.length ? C.a[C.a.length - 1] : -1;
        const minB = C.b.length ? C.b[0] : K;
        const bubbles = (side) => res.exams.map((e, i) => {
            const on = (side === 'a' ? C.a : C.b).includes(i);
            const blocked = !on && (side === 'a' ? i >= minB : i <= maxA);
            const tip = blocked ? (side === 'a' ? '前一组要早于后一组：先取消后一组里更早的考试' : '后一组要晚于前一组：先取消前一组里更晚的考试') : on ? '点一下：移出这一组' : '点一下：加进这一组';
            return `<button type="button" class="ea-chip ea-cmp-chip ${on ? 'on' : ''}" data-cmp="${side}" data-cmp-id="${e.id}" ${blocked ? 'disabled' : ''} title="${tip}">${exName(e)}</button>`;
        }).join('');
        let status;
        if (C.custom) {
            const s = C.custom.summary;
            const up = s.count.bigUp + s.count.smallUp;
            const down = s.count.bigDown + s.count.smallDown;
            status = `${pairHtml(groupPart(res, C.a, '前一组'), groupPart(res, C.b, '后一组'))}
                <div class="ea-cmp-line">${n(s.n)} 人：进步 ${n(up)} 人（大幅 ${s.count.bigUp}），退步 ${n(down)} 人（大幅 ${s.count.bigDown}），全班中位变化 ${n(rText(s.medianR))}。详细见下面「每一步的变化」和「分层流动」的最后一张表。</div>`;
        } else if (C.a.length && !C.b.length) status = '再在「后一组」里选考试。';
        else if (!C.a.length && C.b.length) status = '再在「前一组」里选考试。';
        else status = '还没选。比如想看期中前后：前一组点期中之前的几次，后一组点期中之后的几次。';
        return `
            <section class="ea-sub ea-sub-top">
                <h3 class="section-title ea-first">两组考试对比</h3>
                <p class="hint">最近一次可能有偶然波动，所以除了拿上一次和最近一次比，还可以拿两组考试的平均来比：每人每组取平均位置（名次 ÷ 参考人数的平均），再看前后变化。${C.halves ? `已经自动算了「前一半 → 后一半」（${K} 次考试${K % 2 ? '，中间那次两边都算' : ''}）。` : ''}</p>
                <p class="hint">下面可以自己选两组，前一组的考试必须都在后一组之前；选了马上算，结果放在下面「每一步的变化」和「分层流动」里。</p>
                <div class="ea-row ea-cmp-row"><span class="ea-label">前一组</span><div class="ea-chips">${bubbles('a')}</div></div>
                <div class="ea-row ea-cmp-row"><span class="ea-label">后一组</span><div class="ea-chips">${bubbles('b')}</div></div>
                <div class="ea-cmp-status">${status}${C.a.length || C.b.length ? ' <button type="button" class="btn-secondary btn-sm" data-cmp-clear>清空</button>' : ''}</div>
            </section>`;
    }

    // ---------- 每一步的变化（1.57.5 重新排版）：比较的两头分两行写，各档人数下面一条构成色条，名次合计拆两行 ----------
    const signed = (v) => (v > 0 ? `+${v}` : v < 0 ? `−${-v}` : '0');
    // groups: [{ title, rows: [{ s: 汇总, label: pairHtml(两头) }] }]
    function stepTable(res, groups) {
        const grade = res.basis === 'grade';
        const cols = grade ? 11 : 10;
        const row = (x) => {
            const s = x.s;
            const c = s.count;
            const tot = s.n || 1;
            const mix = Object.keys(KIND_COLORS).map((k) => (c[k] ? `<i class="ea-mix-${k}" style="flex:${c[k]} 1 0;background:${KIND_COLORS[k]}" title="${A().KIND_LABELS[k]} ${c[k]} 人（${Math.round((c[k] / tot) * 100)}%）">${c[k]}</i>` : '')).join('');
            return `<tr>
                <td class="ea-sticky ea-step-cell">${x.label}<div class="ea-mix">${mix}</div></td>
                <td>${n(s.n)}</td>
                <td class="ea-up">${c.bigUp}</td><td class="ea-up-s">${c.smallUp}</td><td>${c.flat}</td><td class="ea-down-s">${c.smallDown}</td><td class="ea-down">${c.bigDown}</td>
                <td>${s.n ? n(rText(s.medianR)) : na}</td>
                <td>${s.sdR == null ? na : n(`${Math.round((Math.exp(s.sdR) - 1) * 100)}%`)}</td>
                <td>${s.rho == null ? na : n(fmt(s.rho, 2))}</td>
                ${grade ? `<td class="ea-sum-cell">${n(signed(s.sumSmall + s.sumBig))}<div class="ea-sum-parts"><span>小幅 ${signed(s.sumSmall)}</span><span>大幅 ${signed(s.sumBig)}</span></div></td>` : ''}
            </tr>`;
        };
        const body = groups.filter((g) => g.rows.length).map((g) => `
            ${g.title ? `<tr class="ea-tr-group"><td colspan="${cols}"><span>${g.title}</span></td></tr>` : ''}
            ${g.rows.map(row).join('')}`).join('');
        return `
            <div class="ea-scroll"><table class="simple-table ea-table ea-steps">
                <thead><tr><th class="ea-sticky">比较</th><th>人数</th><th class="ea-up">大幅<br>进步</th><th class="ea-up-s">小幅<br>进步</th><th>基本<br>不变</th><th class="ea-down-s">小幅<br>退步</th><th class="ea-down">大幅<br>退步</th><th>全班<br>中位变化</th><th>波动<br>大小</th><th>名次<br>相关</th>${grade ? '<th>名次<br>合计</th>' : ''}</tr></thead>
                <tbody>${body}</tbody>
            </table></div>`;
    }
    function stepLegend(res) {
        const grade = res.basis === 'grade';
        return `<ul class="ea-legend-list">
            <li>大多数人落在小幅和基本不变是正常的；考试名下面的色条是这一行各档人数（从左到右：大幅进步、小幅进步、基本不变、小幅退步、大幅退步，数字是人数）。</li>
            <li><b>全班中位变化</b>：全班位置变化的中位数，↑ = 整体往前。</li>
            <li><b>波动大小</b>：全班位置变化的标准差，越大说明这次名次变动越剧烈。</li>
            <li><b>名次相关</b>：前后排序的相关系数，越接近 1 排序越稳定。</li>
            ${grade ? '<li><b>名次合计</b>：所有人前进（+）后退（−）名数的总和（按参考人数换算），下面拆成小幅、大幅各贡献多少。</li>' : ''}
        </ul>`;
    }
    function stepsHtml(res) {
        // 1.57.5：去掉「累计：最早 → 最近」这一行（Auson：前一半 → 后一半已经能很好地替代它）
        const adj = res.stepSummary.map((s) => ({ s, label: pairHtml(examPart(res.exams[s.from]), examPart(res.exams[s.to])) }));
        const grp = [res.compare.halves, res.compare.custom].filter(Boolean).map((g) => ({ s: g.summary, label: cmpLabel(res, g.transition) }));
        return `
            <section class="ea-sub">
                <h3 class="ea-sub-title">每一步的变化（小幅变化怎么看）</h3>
                <p class="hint">每行是两次考试（或两组考试的平均）之间，全班落在各档的人数。${grp.length ? '「两组平均」比的是两组考试的平均位置，不怕某一次偶然考好考坏。' : ''}</p>
                ${stepTable(res, [{ title: grp.length ? '相邻两次' : '', rows: adj }, { title: '两组平均', rows: grp }])}
                ${stepLegend(res)}
            </section>`;
    }

    function transitionsHtml(res) {
        const LN = res.layerNames;
        const one = (t, ti) => {
            const ups = [];
            const downs = [];
            t.matrix.forEach((row, i) => row.forEach((cell, j) => cell.forEach((r) => {
                const item = { r, i, j };
                if (j < i) ups.push(item); else if (j > i) downs.push(item);
            })));
            const sortBy = (arr) => arr.sort((x, y) => Math.abs(y.j - y.i) - Math.abs(x.j - x.i) || x.j - y.j);
            const avgTag = Array.isArray(t.from) ? '<small>平均</small> ' : '';
            const li = (x) => `<li>${UI.studentLink(x.r.student)} ${avgTag}<span class="ea-n">${t.ra[x.r.student.id]}→${t.rb[x.r.student.id]}</span> <small>${LN[x.i]}→${LN[x.j]}</small></li>`;
            return `
                <div class="ea-matrix-wrap">
                    <div class="ea-matrix-title">${cmpLabel(res, t)}</div>
                    <table class="simple-table ea-matrix">
                        <thead><tr><th class="ea-corner">之前 \\ 之后</th>${LN.map((l, j) => `<th style="color:${layerColor(j, res.nLayers)}">${l}</th>`).join('')}</tr></thead>
                        <tbody>${t.matrix.map((row, i) => `<tr><th style="color:${layerColor(i, res.nLayers)}">${LN[i]}</th>${row.map((cell, j) => {
                            const k = cell.length;
                            // 颜色按跨了几层定（1.57.2，Auson）：同层灰，升层绿、降层红，跨得越多越深；没人的格子淡一些
                            const d = Math.abs(j - i);
                            const tone = d === 0 ? 'stay' : j < i ? 'up' : 'down';
                            const alpha = d === 0 ? 0.28 : 0.18 + 0.62 * (d / Math.max(1, res.nLayers - 1));
                            return `<td class="ea-m-${tone}${k ? ' ea-m-pick' : ' ea-m-empty'}${alpha >= 0.6 ? ' ea-m-deep' : ''}" style="--a:${alpha.toFixed(2)}" ${k ? `data-cell="${ti}-${i}-${j}" title="点一下：框出这 ${k} 人"` : ''}>${k ? n(k) : '<span class="ea-na">·</span>'}</td>`;
                        }).join('')}</tr>`).join('')}</tbody>
                    </table>
                    <div class="ea-sel" data-sel hidden></div>
                    <div class="ea-moves">
                        <div><b class="ea-up">升层 ${ups.length} 人</b>${ups.length ? `<ul>${sortBy(ups).map(li).join('')}</ul>` : ''}</div>
                        <div><b class="ea-down">降层 ${downs.length} 人</b>${downs.length ? `<ul>${sortBy(downs).map(li).join('')}</ul>` : ''}</div>
                    </div>
                </div>`;
        };
        return `
            <section class="ea-sub">
                <h3 class="ea-sub-title">分层流动</h3>
                <p class="hint">行 = 之前在第几层，列 = 之后在第几层。对角线（灰）= 没换层；左下（绿）= 升层，右上（红）= 降层，跨的层数越多颜色越深（比如第3层→第1层和第4层→第2层一样深，第5层→第1层最深），格子里的数字是人数。点有人数的格子，框出这几个人（按 Esc、点页面上别的地方或点另一个格子取消）。${res.exams.length >= 3 ? '依次是：最早 → 最近（长期）、上一次 → 最近（最近一步）' : ''}${res.compare.halves ? '、前一半平均 → 后一半平均（两组各取平均位置，按平均名次分层，不怕某一次偶然波动）' : ''}${res.compare.custom ? '、自定义两组' : ''}${res.exams.length >= 3 ? '。' : ''}</p>
                <div class="ea-matrices">${res.transitions.map(one).join('')}</div>
            </section>`;
    }


    // ---------- 多段考试对比（1.57.5，Auson）：按时间把考试分成等量的几段，看长期平均怎么变 ----------
    function segmentsHtml(res) {
        const S = res.segments;
        if (!S) return '';
        const K = res.exams.length;
        const grade = res.basis === 'grade';
        const LN = res.layerNames;
        const overlap = S.size * S.n > K;
        const segName = (i) => `第${i + 1}段`;
        const segDates = (i) => `<small class="ea-seg-dates">${S.groups[i].map((k) => esc(md(res.exams[k]))).join('、')}</small>`;
        const segList = S.groups.map((G, i) => `
            <div class="ea-seg">
                <div class="ea-seg-name">${segName(i)}<small>${G.length} 次</small></div>
                <div class="ea-seg-exams">${G.map((k) => `<div>${exName(res.exams[k])}</div>`).join('')}</div>
            </div>`).join('');
        // ① 各段全班情况（年级口径才有意义：班级口径下全班平均名次每次都一样）
        let classPart = '';
        if (grade) {
            const mr = S.segs.map((sg) => (sg.meanRank == null ? '—' : Math.round(sg.meanRank)));
            const rowsHtml = S.segs.map((sg, i) => {
                // 按人数分宽度，但每段至少放得下一个数字：1 个人也写出来（1.57.6，Auson）
                const bar = sg.layers.map((v, li) => (v ? `<i style="flex:${v} 1 0;background:${layerColor(li, res.nLayers)}" title="${LN[li]} ${v} 人">${v}</i>` : '')).join('');
                return `<tr>
                    <td class="ea-sticky ea-nowrap"><b>${segName(i)}</b><div>${segDates(i)}</div></td>
                    <td>${n(sg.n)}</td>
                    <td class="ea-nowrap">${n(fmt(sg.meanRank, 1))}${ofTotal(sg.meanRank, sg.total)}</td><td class="ea-nowrap">${n(fmt(sg.medianRank, 1))}${ofTotal(sg.medianRank, sg.total)}</td>
                    <td class="ea-seg-bar-cell"><div class="ea-seg-bar">${bar}</div></td>
                </tr>`;
            }).join('');
            const legend = LN.map((l, i) => `<span><i style="background:${layerColor(i, res.nLayers)}"></i>${l}</span>`).join('');
            classPart = `
                <section class="ea-sub">
                    <h4 class="ea-sub-title">各段全班平均</h4>
                    <p class="ea-seg-trend">全班平均名次：${mr.map((v) => n(v)).join('<span class="ea-arrow">→</span>')}<small>（越小越靠前）</small></p>
                    <div class="ea-scroll"><table class="simple-table ea-table ea-seg-table">
                        <thead><tr><th class="ea-sticky">段</th><th>人数</th><th>平均<br>名次</th><th>名次<br>中位数</th><th class="ea-seg-bar-cell">各层人数（按每人这一段的平均名次分层）</th></tr></thead>
                        <tbody>${rowsHtml}</tbody>
                    </table></div>
                    <div class="ea-layer-legend">${legend}</div>
                </section>`;
        }
        // ② 段与段之间
        const segPart = (i) => groupPart(res, S.groups[i], segName(i));
        const segRows = S.steps.map((s, i) => ({ s, label: pairHtml(segPart(i), segPart(i + 1)) }));
        const allRow = S.overall ? [{ s: S.overall, label: pairHtml(segPart(0), segPart(S.n - 1)) }] : [];
        const stepPart = `
            <section class="ea-sub">
                <h4 class="ea-sub-title">段与段之间</h4>
                <p class="hint">每人每段取平均位置，再比相邻两段；列的含义见下面「每一步的变化」表下的说明。${S.overall ? '最后一行是第一段直接比最后一段，看整段时间下来的变化。' : ''}</p>
                ${stepTable(res, [{ title: allRow.length ? '相邻两段' : '', rows: segRows }, { title: '首段 → 末段', rows: allRow }])}
            </section>`;
        // ③ 每个人的长期走向
        const C = S.count;
        const pathOf = (x) => `<span class="ea-path">${x.ranks.join(' → ')}</span>`;
        const chg = (x) => `<small class="${x.r > 0 ? 'ea-up' : x.r < 0 ? 'ea-down' : ''}">${esc(rText(x.r))}</small>`;
        const list = (dir) => {
            const xs = S.students.filter((x) => x.dir === dir);
            if (dir === 'down') xs.reverse();
            return xs.length ? `<ul class="ea-list">${xs.map((x) => `<li>${UI.studentLink(x.row.student)} ${pathOf(x)} ${chg(x)}</li>`).join('')}</ul>` : '<div class="ea-none">无</div>';
        };
        const dirLabel = { up: '持续进步', down: '持续退步', flat: '平稳', mixed: '有起伏' };
        const dirTone = { up: 'good', down: 'bad', flat: 'calm', mixed: 'warn' };
        const chips = ['up', 'down', 'mixed', 'flat'].map((d) => `<span class="ea-dir-chip ea-tone-${dirTone[d]}"><b>${dirLabel[d]}</b> ${n(C[d])} 人</span>`).join('');
        const fullTable = `
            <details class="ea-older ea-seg-all">
                <summary>全部 ${S.students.length} 人各段平均名次</summary>
                <div class="ea-scroll"><table class="simple-table ea-table">
                    <thead><tr><th class="ea-sticky">姓名</th>${S.groups.map((_, i) => `<th>${segName(i)}</th>`).join('')}<th>首段 → 末段</th><th>走向</th></tr></thead>
                    <tbody>${S.students.map((x) => `<tr>
                        <td class="ea-sticky ea-nowrap">${UI.studentLink(x.row.student)}</td>
                        ${x.ranks.map((v) => `<td>${n(v)}</td>`).join('')}
                        <td>${chg(x)}</td>
                        <td><span class="ea-type ea-tone-${dirTone[x.dir]}">${dirLabel[x.dir]}</span></td>
                    </tr>`).join('')}</tbody>
                </table></div>
            </details>`;
        const peoplePart = `
            <section class="ea-sub">
                <h4 class="ea-sub-title">每个人的长期走向</h4>
                <p class="hint">看每人各段的平均名次：第一段到最后一段是进步、中间没有哪一段退步 = 持续进步；反过来 = 持续退步；每段都基本不变 = 平稳；其余 = 有起伏。数字是各段的平均名次。</p>
                <div class="ea-dir-chips">${chips}</div>
                <div class="ea-blocks">
                    <div class="ea-block ea-tone-good"><div class="ea-block-title">持续进步<span class="ea-count">${C.up} 人</span></div>${list('up')}</div>
                    <div class="ea-block ea-tone-bad"><div class="ea-block-title">持续退步<span class="ea-count">${C.down} 人</span></div>${list('down')}</div>
                </div>
                ${fullTable}
            </section>`;
        return `
            <div class="card ea-seg-card">
                <section class="ea-sub ea-sub-top">
                    <h3 class="section-title ea-first">多段考试对比（长期平均变化）</h3>
                    <p class="hint">把参与分析的 ${K} 次考试按时间分成几段，每段的考试次数一样${overlap ? '（分不均时，相邻两段共用中间的考试）' : ''}；每人每段取平均位置，看长时间里平均水平怎么变，不怕某一次偶然考好考坏。分 2 段就是下面「两组考试对比」里自动算的「前一半 → 后一半」。</p>
                    <div class="ea-row">
                        <label class="ea-layers">分为 <input type="number" min="2" max="${K}" step="1" inputmode="numeric" class="ea-num" data-cfg="segs" value="${S.n}"> 段</label>
                        <span class="hint">每段 ${S.size} 次，可以填 2～${K}</span>
                    </div>
                    <div class="ea-segs">${segList}</div>
                </section>
                ${classPart}
                ${stepPart}
                ${peoplePart}
            </div>`;
    }

    // ---------- 学生类型 ----------
    // 学生类型按颜色分组，每组单独占行（一行最多 3 块，不混颜色）；绿 / 红两组按同样的顺序对应：
    // 第 1 个都是小步累积、第 2 个持续、第 3 个台阶、第 4 个波动中、第 5 个最近突然（1.57.4，Auson）
    const TYPE_GROUPS = [
        { tone: 'good', name: '进步', keys: ['creepUp', 'trendUp', 'shiftUp', 'swingUp', 'recentUp'], two: ['bigUp', 'smallUp'] },
        { tone: 'bad', name: '退步', keys: ['creepDown', 'trendDown', 'shiftDown', 'swingDown', 'recentDown'], two: ['bigDown', 'smallDown'] },
        { tone: 'warn', name: '看情况', keys: ['spikeLow', 'spikeHigh', 'volatile'], two: [] },
        { tone: 'calm', name: '平稳', keys: ['stable', 'drift'], two: ['flat'] }
    ];
    function typesHtml(res) {
        const K = res.exams.length;
        const TM = A().TYPE_MAP;
        const total = res.rows.length || 1;
        const groups = TYPE_GROUPS.map((g) => {
            const keys = (K === 2 ? g.two : g.keys).slice();
            if (g.tone === 'calm' && res.byType.none && res.byType.none.length) keys.push('none');
            return { g, types: keys.map((k) => TM[k]) };
        }).filter((x) => x.types.length);
        const bar = (t) => {
            const c = res.byType[t.key].length;
            return `<a class="ea-typebar ea-tone-${t.tone}${c ? '' : ' ea-zero'}" href="#ea-type-${t.key}" data-jump-type="${t.key}"><span class="ea-typebar-name">${t.label}</span><span class="ea-typebar-bar"><i style="width:${c ? Math.max(3, (c / total) * 100) : 0}%"></i></span><span class="ea-n">${c}</span></a>`;
        };
        const block = (t) => {
            const rows = res.byType[t.key];
            return `
                <div class="ea-block ea-tone-${t.tone}${rows.length ? '' : ' ea-zero'}" id="ea-type-${t.key}">
                    <div class="ea-block-title">${t.label}<span class="ea-count">${rows.length} 人</span></div>
                    <div class="hint">${t.desc}</div>
                    ${rows.length ? `<ul class="ea-list">${rows.map((r) => `<li>${UI.studentLink(r.student)} ${pathHtml(r, K)}${r.type.detail ? ` <span class="ea-extra">${esc(r.type.detail)}</span>` : ''}</li>`).join('')}</ul>` : '<div class="ea-none">无</div>'}
                </div>`;
        };
        const bars = groups.map((x) => `<div class="ea-typebars ea-tone-${x.g.tone}"><span class="ea-group-name">${x.g.name}</span>${x.types.map(bar).join('')}</div>`).join('');
        const blocks = groups.map((x) => `<div class="ea-group-title ea-tone-${x.g.tone}">${x.g.name}</div><div class="ea-blocks ea-blocks3">${x.types.map(block).join('')}</div>`).join('');
        return `
            <div class="card">
                <h3 class="section-title ea-first">学生类型</h3>
                <p class="hint">每个学生都归到一个类型（判断顺序见上面「这个面板怎么看」）。按颜色分组：绿 = 进步、红 = 退步，两组按同样的顺序对应（第 1 个都是小步累积，第 2 个持续，第 3 个台阶式，第 4 个波动中，第 5 个最近突然）；橙 = 偶发或大起大落，看下一次再说；灰 = 平稳。点类型名跳到名单。</p>
                <div class="ea-typebars-wrap">${bars}</div>
                ${blocks}
                ${noticeHtml(res)}
            </div>`;
    }

    // ---------- 另外留意（1.57.4 起并进学生类型；原来的「其他关注」）：类型里看不出来的三件事 ----------
    //   原来的「大幅变化」名单去掉了：大幅变化已经体现在类型（台阶、最近突然、偶发、大起大落）和一览表的标签里
    function noticeHtml(res) {
        const K = res.exams.length;
        const L = res.lists;
        const blocks = [];
        const block = (title, hint, items) => blocks.push(`
            <div class="ea-block">
                <div class="ea-block-title">${title}<span class="ea-count">${items.length}</span></div>
                <div class="hint">${hint}</div>
                ${items.length ? `<ul class="ea-list">${items.join('')}</ul>` : '<div class="ea-none">无</div>'}
            </div>`);
        const B = L.boundary;
        block('离分层线很近（最近一次）', `离某条分层线不超过 ${B.band || 0} 名的，一点小变化就会换层。`,
            B.map((b) => `<li>${UI.studentLink(b.row.student)} <span class="ea-n">第 ${b.rank} 名</span> <span class="ea-extra ${b.inside ? 'ea-down' : 'ea-up'}">${esc(b.text)}</span></li>`));
        if (K >= 2) {
            block('分数和名次走向不一致', '比班级平均高出的百分点和名次往相反方向明显变了。多半是这次全年级整体变了，看名次更可靠；反复出现的可以留意。',
                L.mismatch.slice(0, 30).map((m) => `<li>${UI.studentLink(m.row.student)} ${exName(res.exams[m.step.from], false)}<span class="ea-arrow">→</span>${exName(res.exams[m.step.to], false)}：<span class="ea-n">比班均 ${m.dRel > 0 ? '+' : ''}${Math.round(m.dRel * 100)} 个点，名次 ${rText(m.step.r)}</span></li>`));
        }
        if (L.missing.length) block('最近一次缺考 / 缺排名', '之前有名次，最近一次没有。', L.missing.map((m) => `<li>${UI.studentLink(m.row.student)} <span class="ea-extra">${esc(m.reason)}</span></li>`));
        return `<div class="ea-group-title">另外留意（不算类型，看不出来的几件事）</div><div class="ea-blocks ea-blocks3">${blocks.join('')}</div>`;
    }

    // ---------- 全体学生一览 + 个人小卡片 ----------
    function tableHtml(res) {
        const K = res.exams.length;
        const LN = res.layerNames;
        const rows = res.rows.slice().sort((a, b) => {
            const x = a.ranks[K - 1];
            const y = b.ranks[K - 1];
            if (x == null && y == null) return (a.metrics.meanRank || 1e9) - (b.metrics.meanRank || 1e9);
            if (x == null) return 1;
            if (y == null) return -1;
            return x - y;
        });
        return `
            <div class="card">
                <h3 class="section-title ea-first">全体学生一览</h3>
                <p class="hint">按最近一次${res.basisLabel}排序。点 ▸ 展开个人小卡片（名次走势、得分率对比班均、班级百分位、判定理由）；点名字看完整的学生趋势。</p>
                <div class="ea-scroll"><table class="simple-table ea-table ea-all">
                    <thead><tr>
                        <th class="ea-sticky">姓名</th><th>名次走势</th><th>最近</th><th>类型</th>
                        <th>名次<br>平均</th><th>名次<br>标准差</th><th>最好～最差</th><th>每次<br>平均变化</th><th>平均得分率<br>比班均</th>
                    </tr></thead>
                    <tbody>${rows.map((r) => {
                        const last = r.ranks[K - 1];
                        const ly = r.layers[K - 1];
                        const m = r.metrics;
                        const open = openId === r.student.id;
                        return `<tr class="${open ? 'ea-open-row' : ''}">
                            <td class="ea-sticky ea-nowrap"><button type="button" class="ea-open" data-open="${r.student.id}" aria-expanded="${open}" title="${open ? '收起' : '展开个人小卡片'}">${open ? '▾' : '▸'}</button>${UI.studentLink(r.student)}</td>
                            <td class="ea-nowrap">${pathHtml(r, K)}</td>
                            <td class="ea-nowrap">${last == null ? na : `${n(last)} <small style="color:${layerColor(ly, res.nLayers)}">${LN[ly]}</small>`}</td>
                            <td class="ea-type-cell"><span class="ea-type ea-tone-${r.type.tone}">${r.type.label}</span>${r.tags.length ? `<div>${r.tags.map((t) => `<span class="ea-tag">${esc(t)}</span>`).join('')}</div>` : ''}</td>
                            <td>${n(fmt(m.meanRank, 0))}</td><td>${n(fmt(m.sdRank, 0))}</td>
                            <td class="ea-nowrap">${m.best == null ? na : n(`${m.best}～${m.worst}`)}</td>
                            <td>${K >= 3 && m.slopePct != null ? n(`${m.slopePct >= 0 ? '↑' : '↓'}${Math.abs(Math.round(m.slopePct))}%`) : na}</td>
                            <td class="ea-nowrap">${m.meanRate == null ? na : `${n(Math.round(m.meanRate * 100) + '%')} <small class="${m.meanRel >= 0 ? 'ea-up' : 'ea-down'}">${m.meanRel >= 0 ? '+' : ''}${Math.round(m.meanRel * 100)}</small>`}</td>
                        </tr>${open ? `<tr class="ea-detail-row"><td colspan="9">${detailHtml(res, r)}</td></tr>` : ''}`;
                    }).join('')}</tbody>
                </table></div>
            </div>`;
    }

    function detailHtml(res, r) {
        const K = res.exams.length;
        const pe = res.perExam;
        const where = res.basis === 'grade' ? '年级' : '班里';
        const chart = SvgChart.line({
            labels: res.exams.map((e) => md(e)),
            series: [
                { name: `${where}位置（超过百分之几）`, color: 'var(--primary-color)', values: r.pos.map((p) => (p == null ? null : (1 - p) * 100)), format: (v, i) => `超过 ${Math.round(v)}%（第 ${r.ranks[i]} 名）` },
                { name: '本人得分率', color: '#2563eb', values: r.rates.map((v) => (v == null ? null : v * 100)) },
                { name: '班级平均得分率', color: '#9ca3af', dashed: true, values: pe.map((p) => (p.score.meanRatio == null ? null : p.score.meanRatio * 100)) },
                { name: '班级百分位', color: '#5cc97b', values: r.classPct }
            ],
            yMin: 0, yMax: 100, height: 200, yFormat: (v) => `${Math.round(v)}%`
        });
        const m = r.metrics;
        const facts = [
            `类型：<b class="ea-tone-${r.type.tone}">${r.type.label}</b>${r.type.detail ? `（${esc(r.type.detail)}）` : ''}。${r.type.desc}`,
            m.meanRank != null ? `名次平均 ${n(fmt(m.meanRank, 1))}、标准差 ${n(fmt(m.sdRank, 1))}、最好 ${n(m.best)}、最差 ${n(m.worst)}${K >= 3 && m.slopePct != null ? `；趋势线平均每次${m.slopePct >= 0 ? '前进' : '后退'} ${n(Math.abs(Math.round(m.slopePct)) + '%')}` : ''}${r.tau != null && K >= 4 ? `，方向一致程度 ${n(fmt(Math.abs(r.tau), 2))}` : ''}。` : '',
            m.taken ? `得分率平均 ${n(Math.round(m.meanRate * 100) + '%')}，比班级平均${m.meanRel >= 0 ? '高' : '低'} ${n(Math.abs(Math.round(m.meanRel * 100)))} 个点；${m.taken} 次里 ${n(m.aboveAvg)} 次在班均以上。` : '',
            r.steps.length ? `每一步：${r.steps.map((s) => `${stepIdx(s.from)}→${stepIdx(s.to)} <span class="ea-n ${s.r > 0 ? 'ea-up' : s.r < 0 ? 'ea-down' : ''}">${rText(s.r)}</span>（${A().KIND_LABELS[s.kind]}）`).join('，')}` : '',
            r.tags.length ? `提醒：${r.tags.map((t) => `<span class="ea-tag">${esc(t)}</span>`).join('')}` : ''
        ].filter(Boolean);
        return `
            <div class="ea-detail">
                <div class="ea-detail-chart">${chart}</div>
                <ul class="ea-detail-facts">${facts.map((f) => `<li>${f}</li>`).join('')}</ul>
            </div>`;
    }

    // 分层流动：点格子 → 格子描边，矩阵下面列出这几人，并把这一块里他们的名字框住（同名字查找的框），先闪 5 下再一直框着；
    // Esc、点格子以外的地方、点另一个格子取消（1.57.1，Auson 要求）
    let escHandler = null;
    let outsideHandler = null;
    function bindMatrixPick(view, res) {
        const LN = res.layerNames;
        const clear = () => {
            view.querySelectorAll('.ea-m-sel').forEach((td) => td.classList.remove('ea-m-sel'));
            view.querySelectorAll('.ea-matrix-wrap .name-hit').forEach((el) => el.classList.remove('name-hit', 'flash-student'));
            view.querySelectorAll('[data-sel]').forEach((d) => { d.hidden = true; d.innerHTML = ''; });
        };
        const pick = (td) => {
            clear();
            const [ti, i, j] = td.dataset.cell.split('-').map(Number);
            const t = res.transitions[ti];
            const cell = t && t.matrix[i] && t.matrix[i][j];
            if (!cell || !cell.length) return;
            const wrap = td.closest('.ea-matrix-wrap');
            td.classList.add('ea-m-sel');
            const sel = wrap.querySelector('[data-sel]');
            const ids = new Set(cell.map((r) => r.student.id));
            const tone = i === j ? '' : j < i ? 'ea-up' : 'ea-down';
            const avgTag = Array.isArray(t.from) ? '<small>平均</small> ' : '';
            sel.innerHTML = `<b class="${tone}">${LN[i]} → ${LN[j]}：${cell.length} 人</b> ${cell.slice().sort((x, y) => t.rb[x.student.id] - t.rb[y.student.id]).map((r) => `<span class="ea-sel-item">${UI.studentLink(r.student)} ${avgTag}<span class="ea-n">${t.ra[r.student.id]}→${t.rb[r.student.id]}</span></span>`).join('')}`;
            sel.hidden = false;
            wrap.querySelectorAll('.student-link').forEach((el) => {
                if (!ids.has(el.dataset.profileId)) return;
                el.classList.add('name-hit');
                void el.offsetWidth;
                el.classList.add('flash-student');
            });
        };
        view.querySelectorAll('[data-cell]').forEach((td) => td.addEventListener('click', (e) => { e.stopPropagation(); pick(td); }));
        // 点格子以外的任何地方都取消：整页（含 #exams-page 两侧空白），不只是分析区（1.57.2，Auson）
        if (outsideHandler) document.removeEventListener('click', outsideHandler, true);
        outsideHandler = (e) => {
            if (!document.body.contains(view) || !view.querySelector('.ea-m-sel')) return;
            if (e.target.closest && e.target.closest('[data-cell]')) return;
            clear();
        };
        document.addEventListener('click', outsideHandler, true);
        if (escHandler) window.removeEventListener('keydown', escHandler);
        escHandler = (e) => { if (e.key === 'Escape' && document.body.contains(view) && view.querySelector('.ea-m-sel')) clear(); };
        window.addEventListener('keydown', escHandler);
    }

    // ---------- 导出 PDF（1.57.5，Auson）：把当前页面的分析内容复制一份，换成 A4 打印版面，调浏览器打印另存为 PDF ----------
    //   和导出报表一样走 ReportOutput.printHtml（不用 PDF 库，中文字体不用内嵌，文字是矢量的）；
    //   去掉按钮、输入框换成文字、只留选中的考试；图、矩阵、名单块、表格的每一行都不在中间截断（见 examAnalysis.css 的 @media print）
    function exportPdf(view, res) {
        const clone = view.cloneNode(true);
        const drop = '.ea-pdf, .ea-guide, .ea-cmp-row, [data-cmp-clear], .ea-sel, .ea-open, .ea-detail-row, .ea-chip:not(.on), .ea-toggle button:not(.active), .ea-total + .ea-warn';
        clone.querySelectorAll(drop).forEach((el) => el.remove());
        clone.querySelectorAll('input').forEach((inp) => {
            const sp = document.createElement('span');
            sp.className = 'ea-print-val';
            sp.textContent = inp.value || inp.placeholder || '';
            inp.replaceWith(sp);
        });
        clone.querySelectorAll('select').forEach((sel) => {
            const sp = document.createElement('span');
            sp.className = 'ea-print-val';
            sp.textContent = sel.options[sel.selectedIndex] ? sel.options[sel.selectedIndex].text : '';
            sel.replaceWith(sp);
        });
        clone.querySelectorAll('details').forEach((d) => { d.open = true; });
        clone.querySelectorAll('[id]').forEach((el) => el.removeAttribute('id'));
        clone.querySelectorAll('.ea-m-sel').forEach((el) => el.classList.remove('ea-m-sel'));
        const K = res.exams.length;
        const cls = AppState.getActiveClass();
        const className = cls && cls.name ? cls.name : '';
        const today = Utils.today ? Utils.today() : new Date().toISOString().slice(0, 10);
        const range = K ? `${esc(res.exams[0].date || '')}${K > 1 ? ` ～ ${esc(res.exams[K - 1].date || '')}` : ''}` : '';
        const head = `
            <div class="ea-print-head">
                <div class="ea-print-title">${esc(className)} 成绩分析</div>
                <div class="ea-print-meta">${res.basisLabel} · ${K} 次考试${range ? `（${range}）` : ''} · 分 ${res.nLayers} 层 · 导出于 ${esc(today)}</div>
            </div>`;
        const base = `${className ? className + '_' : ''}成绩分析_${today}`.replace(/[\\/:*?"<>|\r\n]+/g, ' ').trim();
        ReportOutput.printHtml(`<div class="ea-print">${head}${clone.innerHTML}</div>`, base, [className, '成绩分析'].filter(Boolean).join(' · '));
    }

    function bind(view, cfg, res) {
        const rerender = () => render(view);
        const pdfBtn = view.querySelector('[data-ea-pdf]');
        if (pdfBtn) pdfBtn.addEventListener('click', () => exportPdf(view, res));
        bindMatrixPick(view, res);
        view.querySelectorAll('[data-basis]').forEach((b) => b.addEventListener('click', () => {
            cfg.basis = b.dataset.basis;
            saveCfg(cfg); rerender();
        }));
        view.querySelectorAll('[data-exam]').forEach((b) => b.addEventListener('click', () => {
            const id = b.dataset.exam;
            const off = new Set(cfg.off || []);
            if (off.has(id)) off.delete(id); else off.add(id);
            cfg.off = Array.from(off);
            saveCfg(cfg); rerender();
        }));
        const recent = view.querySelector('[data-recent]');
        if (recent) recent.addEventListener('change', () => {
            const v = Number(recent.value);
            if (v > 0) cfg.recent = v; else delete cfg.recent;
            saveCfg(cfg); rerender();
        });
        view.querySelectorAll('[data-cfg]').forEach((inp) => inp.addEventListener('change', () => {
            const v = Number(inp.value);
            if (v > 0) cfg[inp.dataset.cfg] = Math.round(v); else delete cfg[inp.dataset.cfg];
            saveCfg(cfg); rerender();
        }));
        view.querySelectorAll('[data-cmp]').forEach((b) => b.addEventListener('click', () => {
            const key = b.dataset.cmp === 'a' ? 'cmpA' : 'cmpB';
            const cur = new Set((cfg[key] || []).filter((id) => res.exams.some((e) => e.id === id)));
            if (cur.has(b.dataset.cmpId)) cur.delete(b.dataset.cmpId); else cur.add(b.dataset.cmpId);
            if (cur.size) cfg[key] = Array.from(cur); else delete cfg[key];
            saveCfg(cfg); rerender();
        }));
        const cmpClear = view.querySelector('[data-cmp-clear]');
        if (cmpClear) cmpClear.addEventListener('click', () => { delete cfg.cmpA; delete cfg.cmpB; saveCfg(cfg); rerender(); });
        const layersInp = view.querySelector('[data-layers]');
        if (layersInp) layersInp.addEventListener('change', () => {
            const v = Math.round(Number(layersInp.value));
            delete cfg.cuts;   // 1.57.1 及以前手填的分界名次，不再用
            if (v >= 2 && v <= A().T.maxLayers && v !== A().T.layers) cfg.layers = v; else delete cfg.layers;
            saveCfg(cfg); rerender();
        });
        view.querySelectorAll('[data-total]').forEach((inp) => inp.addEventListener('change', async () => {
            const v = Math.round(Number(inp.value));
            await ExamModel.update(inp.dataset.total, { gradeTotal: v > 0 ? v : undefined });
            rerender();
        }));
        view.querySelectorAll('[data-open]').forEach((b) => b.addEventListener('click', () => {
            openId = openId === b.dataset.open ? null : b.dataset.open;
            rerender();
        }));
        view.querySelectorAll('[data-jump-type]').forEach((a) => a.addEventListener('click', (e) => {
            e.preventDefault();
            const el = view.querySelector(`#ea-type-${a.dataset.jumpType}`);
            if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }));
    }

    window.ExamAnalysisPage = { render };
})();
