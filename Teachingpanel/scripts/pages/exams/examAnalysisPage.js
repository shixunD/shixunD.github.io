// examAnalysisPage.js —— 考试页「📊 成绩分析」子标签（1.56.0）：多次考试的排名变化分析
// 全局命名空间：window.ExamAnalysisPage
// 计算在 scripts/models/examAnalysis.js（只读）；分析设置（口径、分界线、不参与的考试）按班级记在
// localStorage teachingPanel.examAnalysis.<班级id>（这台电脑上的查看偏好，不进 state / .db）。

(function () {
    'use strict';

    const esc = (s) => Utils.escapeHtml(s);
    const A = () => window.ExamAnalysis;
    const SEG_COLORS = ['#1e8e3e', '#8a8f98', '#d93025'];

    function lsKey() { return `teachingPanel.examAnalysis.${AppState.getActiveClassId()}`; }
    function loadCfg() {
        try {
            const v = JSON.parse(Utils.lsGet(lsKey(), '') || '{}');
            return v && typeof v === 'object' ? v : {};
        } catch (e) { return {}; }
    }
    function saveCfg(cfg) { Utils.lsSet(lsKey(), JSON.stringify(cfg)); }

    // 短日期 MM-DD（不带星期，表头放得下）
    const sd = (exam) => String(exam.date || '').slice(5);
    const short = (exam) => `${sd(exam)} ${exam.name}`;
    const rankCell = (v) => (v == null ? '<span class="ea-na">—</span>' : String(v));
    // r = ln(旧/新) -> 相对旧名次的变化百分比，前进为正
    const signedPct = (r) => { const p = Math.round((1 - Math.exp(-r)) * 100); return p > 0 ? `+${p}%` : `${p}%`; };
    const path = (row) => row.ranks.map((v) => (v == null ? '—' : v)).join(' → ');

    function render(view) {
        const cfg = loadCfg();
        const res = A().analyze(cfg);
        const K = res.exams.length;
        view.innerHTML = `
            <div class="card ea-card">
                ${controlsHtml(res, cfg)}
                ${guideHtml(res)}
            </div>
            ${!res.all.length ? '<div class="card empty-message">还没有录入成绩的考试。先在「📋 考试」里新建考试并导入成绩。</div>'
                : !K ? `<div class="card empty-message">${res.exams.length || res.skipped.length ? `选中的考试都没有${res.basisLabel}，换成另一种排名口径或多选几场考试。` : '没有选中考试，点上面的考试名称把它加进来。'}</div>`
                : `
                ${sparseHtml(res)}
                ${summaryHtml(res)}
                ${overviewHtml(res)}
                ${K >= 2 ? stepsHtml(res) : ''}
                ${K >= 2 ? transitionsHtml(res) : ''}
                ${focusHtml(res)}
                ${tableHtml(res)}
            `}
        `;
        bind(view, cfg);
    }

    // ---------- 设置区 ----------
    function controlsHtml(res, cfg) {
        const gradeOff = !res.anyGrade;
        const est = res.basis === 'grade' ? res.size : '';
        return `
            <div class="ea-controls">
                <div class="ea-row">
                    <span class="ea-label">按什么排名分析</span>
                    <span class="ea-toggle">
                        <button type="button" class="${res.basis === 'grade' ? 'active' : ''}" data-basis="grade" ${gradeOff ? 'disabled title="选中的考试都没有年级排名"' : ''}>年级排名</button>
                        <button type="button" class="${res.basis === 'class' ? 'active' : ''}" data-basis="class">班级排名</button>
                    </span>
                </div>
                ${res.basis === 'grade' ? `
                <div class="ea-row">
                    <label>年级人数 <input type="number" min="1" class="ea-num" data-cfg="size" value="${cfg.size || ''}" placeholder="${est || ''}"></label>
                    <label>头部 = 年级前 <input type="number" min="1" class="ea-num" data-cfg="head" value="${cfg.head || ''}" placeholder="${res.cuts.head}"> 名</label>
                    <label>尾部 = 年级 <input type="number" min="1" class="ea-num" data-cfg="tail" value="${cfg.tail || ''}" placeholder="${res.cuts.tail}"> 名以后</label>
                    ${cfg.size || cfg.head || cfg.tail ? '<button type="button" class="btn-secondary btn-sm" data-reset>恢复默认</button>' : ''}
                </div>
                <div class="hint">${res.sizeEstimated ? `没填年级人数，暂按班里出现过的最大年级排名 <b>${res.size}</b> 估算（多半比实际少），请填上实际人数。` : `年级人数 ${res.size}。`}头部 = 前 ${res.cuts.head} 名，尾部 = ${res.cuts.tail} 名以后，中间是中部${res.cuts.custom ? '' : '（默认三等分）'}。</div>
                ` : `<div class="hint">班级排名口径：每次按参考人数三等分成头部、中部、尾部。${res.anyGrade ? '' : '选中的考试都没有年级排名。'}</div>`}
                <div class="ea-row ea-exams">
                    <span class="ea-label">参与分析的考试</span>
                    ${res.all.map((e) => {
                        const on = res.off.indexOf(e.id) < 0;
                        const skip = res.skipped.some((x) => x.id === e.id);
                        return `<button type="button" class="ea-chip ${on ? 'on' : ''} ${skip ? 'skip' : ''}" data-exam="${e.id}" title="${on ? '点一下：不参与分析' : '点一下：参与分析'}">${esc(short(e))}${skip ? `<small>（无${res.basisLabel}）</small>` : ''}</button>`;
                    }).join('')}
                </div>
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
                    <li><b>名次变化按比例看</b>：第 10 名进到第 5 名，和第 300 名进到第 150 名分量差不多；同样前进 20 名，对第 30 名是大事，对第 400 名只是正常波动。所以这里判断「大不大」看的是新旧名次的比例，界面上同时写名次和「前进 / 后退几名」。</li>
                    <li><b>每一步（相邻两次考试）分五档</b>：名次变化在 ${pct(T.flatRatio)} 以内或少于 ${T.minFlat[res.basis]} 名 = 基本不变；名次变成原来的 ${T.bigRatio} 倍以上（退步）或 1/${T.bigRatio} 以内（进步，约 ${Math.round((1 - 1 / T.bigRatio) * 100)}%），并且至少动了 ${minAbs} 名 = 大幅；介于两者之间 = 小幅。</li>
                    <li><b>小幅变化怎么处理</b>：单看一步，大多数人都是小幅或基本不变，这是正常的。要看的是<b>方向是否连续</b>：三次及以上考试，累计变化超过 ${pct(T.trendRatio)}、至少 ${minAbs} 名，中间几乎没有反方向的（每 3 步最多 1 次反向）= 持续进步 / 退步；其中每一步都不是大幅的，单独叫<b>小步累积</b>（温水型）—— 这些学生单次看不出来，连起来很明显，最容易被忽略。</li>
                    <li><b>大起大落</b>：不成趋势，但平均每步变化在 ${pct(T.volatileRatio)} 以上、有升有降，说明状态不稳。</li>
                    <li><b>偶发失常 / 超常</b>：某一次比他其他几次的中间水平偏出 ${pct(T.spikeRatio)} 以上，而其他几次彼此都在 ${pct(T.spikeCalm)} 以内。如果是最近一次，标「？」：可能是一次偶然，也可能是变化的开始，要看下一次。</li>
                    <li><b>远超一般波动</b>：某一步的大幅变化，超出了这一次全班名次变化的中位数 ± ${T.outlierK} 倍「中位绝对偏差」（统计上的异常值），通常值得找学生聊一聊或核对成绩。</li>
                    <li><b>临界生</b>：最近一次名次在头部线或尾部线附近（${res.basis === 'grade' ? `±${Math.max(T.minAbs.grade, Math.round(0.05 * (res.size || 0)))} 名，约年级人数的 5%` : '± 参考人数的 6%'}），一点小变化就会换段。</li>
                    <li><b>全班整体</b>：${res.basis === 'grade' ? '年级排名中位数和头中尾人数看全班在年级里的位置；「全班名次合计变化」把所有人的前进后退加起来，并拆成小幅变化和大幅变化各贡献多少，回答「整体变化主要来自很多人的一点点，还是少数人的大起大落」。' : '班级排名是班内互相比，一人前进必有人后退，看不出全班在年级里的位置；有年级排名时建议用年级排名。'}</li>
                    <li>只算当前在读、没转出考试的学生；缺考的那次没有名次，算趋势时跳过。考试之间年级人数、出题难度不同时，比例比名数更可比，但仍是参考。</li>
                </ol>
            </details>`;
    }

    // ---------- 数据少时的提示 ----------
    function sparseHtml(res) {
        const K = res.exams.length;
        const parts = [];
        if (K === 1) parts.push('只有 1 次考试：只能看目前的头中尾分段和临界生。2 次起能看变化，3 次起能看趋势（持续进步 / 退步、小步累积、大起大落、偶发失常）。');
        else if (K === 2) parts.push('只有 2 次考试：能看这一次的变化和头中尾流动；3 次起才能判断趋势（持续进步 / 退步、小步累积、大起大落、偶发失常）。');
        if (res.skipped.length) parts.push(`没有${res.basisLabel}、本次跳过：${res.skipped.map((e) => esc(short(e))).join('、')}。`);
        return parts.length ? `<div class="card ea-note">${parts.join('<br>')}</div>` : '';
    }

    // ---------- 一句话总结 ----------
    function summaryHtml(res) {
        const K = res.exams.length;
        const pe = res.perExam;
        const L = res.lists;
        const items = [];
        items.push(`共 ${K} 次考试（${esc(short(res.exams[0]))}${K > 1 ? ` → ${esc(short(res.exams[K - 1]))}` : ''}），按${res.basisLabel}分析。`);
        if (res.basis === 'grade' && K >= 2 && pe[0].median != null && pe[K - 1].median != null) {
            const d = Math.round(pe[0].median - pe[K - 1].median);
            items.push(`全班年级排名中位数 ${Math.round(pe[0].median)} → ${Math.round(pe[K - 1].median)}（${A().deltaText(d)}）；头部 ${pe[0].seg[0]} → ${pe[K - 1].seg[0]} 人，尾部 ${pe[0].seg[2]} → ${pe[K - 1].seg[2]} 人。`);
        } else if (K >= 1) {
            items.push(`最近一次：头部 ${pe[K - 1].seg[0]} 人、中部 ${pe[K - 1].seg[1]} 人、尾部 ${pe[K - 1].seg[2]} 人。`);
        }
        if (K >= 2) {
            const s = res.stepSummary[K - 2];
            items.push(`最近一步（${esc(short(res.exams[K - 2]))} → 这次）：大幅进步 ${s.count.bigUp} 人、大幅退步 ${s.count.bigDown} 人，其余 ${s.n - s.count.bigUp - s.count.bigDown} 人是小幅变化或基本不变。`);
        }
        if (K >= 3) {
            items.push(`持续进步 ${L.trendUp.length} 人（其中小步累积 ${L.creepUp.length} 人），持续退步 ${L.trendDown.length} 人（其中小步累积 ${L.creepDown.length} 人）；大起大落 ${L.volatile.length} 人，偶发失常 / 超常 ${L.spikes.length} 人，基本稳定 ${L.stable.length} 人。`);
        }
        items.push(`临界生 ${L.boundary.length} 人${L.missing.length ? `，最近一次缺考或缺排名 ${L.missing.length} 人` : ''}。`);
        return `<div class="card"><h3 class="section-title ea-first">总结</h3><ul class="ea-summary">${items.map((x) => `<li>${x}</li>`).join('')}</ul></div>`;
    }

    // ---------- 每次考试概况 ----------
    function overviewHtml(res) {
        const pe = res.perExam;
        const grade = res.basis === 'grade';
        const chart = grade && pe.length >= 2 ? SvgChart.line({
            labels: pe.map((x) => sd(x.exam)),
            series: [
                { name: '年级排名中位数', color: 'var(--primary-color)', values: pe.map((x) => (x.median == null ? null : -x.median)), format: (v) => String(Math.round(-v)) },
                { name: '班里最好名次', color: '#1e8e3e', values: pe.map((x) => (x.best == null ? null : -x.best)), format: (v) => String(Math.round(-v)), dashed: true }
            ],
            yFormat: (v) => Utils.formatNumber(-v, 0),
            yTitle: '年级名次（越上越好）',
            height: 200
        }) : '';
        return `
            <div class="card">
                <h3 class="section-title ea-first">每次考试概况</h3>
                <p class="hint">${grade ? '中位数 = 全班一半人在这个名次之前。中位数变小 = 全班整体在年级里往前走。' : '班级排名口径下名次中位数总在中间，看平均得分率和各段人数即可。'}</p>
                ${chart}
                <div class="ea-scroll"><table class="simple-table ea-table">
                    <thead><tr><th>考试</th><th>参考</th><th>有名次</th>${grade ? '<th>名次中位数</th><th>班里最好</th>' : ''}<th>头部</th><th>中部</th><th>尾部</th><th>平均得分率</th></tr></thead>
                    <tbody>${pe.map((x) => `<tr>
                        <td>${esc(short(x.exam))}</td><td>${x.count}</td><td>${x.ranked}</td>
                        ${grade ? `<td>${x.median == null ? '—' : Math.round(x.median)}</td><td>${rankCell(x.best)}</td>` : ''}
                        <td class="ea-seg0">${x.seg[0]}</td><td>${x.seg[1]}</td><td class="ea-seg2">${x.seg[2]}</td>
                        <td>${x.avgRatio == null ? '—' : `${Math.round(x.avgRatio * 100)}%`}</td></tr>`).join('')}
                    </tbody>
                </table></div>
            </div>`;
    }

    // ---------- 每一步的变化分布（小幅变化怎么看） ----------
    function stepsHtml(res) {
        const grade = res.basis === 'grade';
        const rowsHtml = (s, label) => {
            const c = s.count;
            const sum = s.sumSmall + s.sumBig;
            const signed = (v) => (v > 0 ? `+${v}` : String(v));
            return `<tr>
                <td>${label}</td><td>${s.n}</td>
                <td class="ea-up">${c.bigUp}</td><td class="ea-up-s">${c.smallUp}</td><td>${c.flat}</td><td class="ea-down-s">${c.smallDown}</td><td class="ea-down">${c.bigDown}</td>
                <td>${s.n ? signedPct(s.medianR) : '—'}</td>
                ${grade ? `<td>${signed(sum)}<small class="hint">（小幅 ${signed(s.sumSmall)} / 大幅 ${signed(s.sumBig)}）</small></td>` : ''}
            </tr>`;
        };
        return `
            <div class="card">
                <h3 class="section-title ea-first">每一步的变化分布（小幅变化怎么看）</h3>
                <p class="hint">每一行是相邻两次考试之间，全班各档的人数。通常大部分人落在「小幅」和「基本不变」；${res.cumulative ? '最后一行把最早和最近直接比，小幅会累积成大幅，这就是「每次看着差不多、整体却变了」。' : ''}「全班中位变化」是全班名次变化幅度的中间值，正数 = 多数人在前进${grade ? '；「全班名次合计变化」是所有人前进（+）后退（−）名数的总和，括号里拆成小幅和大幅各贡献多少' : ''}。</p>
                <div class="ea-scroll"><table class="simple-table ea-table">
                    <thead><tr><th>两次考试</th><th>人数</th><th>大幅进步</th><th>小幅进步</th><th>基本不变</th><th>小幅退步</th><th>大幅退步</th><th>全班中位变化</th>${grade ? '<th>全班名次合计变化</th>' : ''}</tr></thead>
                    <tbody>
                        ${res.stepSummary.map((s) => rowsHtml(s, `${esc(short(res.exams[s.from]))} → ${esc(sd(res.exams[s.to]))}`)).join('')}
                        ${res.cumulative ? rowsHtml(res.cumulative, `<b>累计：最早 → 最近</b>`) : ''}
                    </tbody>
                </table></div>
            </div>`;
    }

    // ---------- 头中尾流动 ----------
    function transitionsHtml(res) {
        const L = A().SEG_LABELS;
        const one = (t) => {
            const a = res.exams[t.from];
            const b = res.exams[t.to];
            return `
                <div class="ea-matrix-wrap">
                    <div class="ea-matrix-title">${esc(short(a))} → ${esc(short(b))}</div>
                    <div class="ea-scroll"><table class="simple-table ea-matrix">
                        <thead><tr><th>之前 \\ 之后</th>${L.map((l, j) => `<th style="color:${SEG_COLORS[j]}">${l}</th>`).join('')}</tr></thead>
                        <tbody>${t.matrix.map((row, i) => `<tr><th style="color:${SEG_COLORS[i]}">${L[i]}</th>${row.map((cell, j) => `
                            <td class="${i === j ? 'ea-stay' : i > j ? 'ea-cell-up' : 'ea-cell-down'}">
                                <b>${cell.length}</b>${cell.length && i !== j ? `<div class="ea-names">${cell.map((r) => `${UI.studentLink(r.student)}<small>${r.ranks[t.from]}→${r.ranks[t.to]}</small>`).join(' ')}</div>` : ''}
                            </td>`).join('')}</tr>`).join('')}
                        </tbody>
                    </table></div>
                </div>`;
        };
        return `
            <div class="card">
                <h3 class="section-title ea-first">头部 / 中部 / 尾部的流动</h3>
                <p class="hint">行是之前在哪一段，列是之后在哪一段。对角线（浅色）= 没换段，只写人数；绿色格子 = 往上换段，红色格子 = 往下换段，列出名字和名次变化。${res.transitions.length > 1 ? '左边看长期（最早 → 最近），右边看最近一步。' : ''}</p>
                <div class="ea-matrices">${res.transitions.map(one).join('')}</div>
            </div>`;
    }

    // ---------- 重点关注 ----------
    function focusHtml(res) {
        const K = res.exams.length;
        const L = res.lists;
        const blocks = [];
        const li = (r, extra) => `<li>${UI.studentLink(r.student)} <span class="ea-path">${esc(path(r))}</span>${extra ? ` <span class="ea-extra">${extra}</span>` : ''}</li>`;
        const block = (title, hint, items, cls) => blocks.push(`
            <div class="ea-block ${cls || ''}">
                <div class="ea-block-title">${title}<span class="ea-count">${items.length} 人</span></div>
                <div class="hint">${hint}</div>
                ${items.length ? `<ul class="ea-list">${items.join('')}</ul>` : '<div class="ea-none">无</div>'}
            </div>`);
        const netExtra = (r) => `${A().deltaText(r.net.d)}（${A().pctText(r.ranks[r.net.from], r.ranks[r.net.to])}）`;

        if (K >= 2) {
            block('大幅变化', '相邻两次之间名次大幅前进或后退的，最近的在前。「远超一般波动」= 比这一次全班的普遍波动大得多，优先核对成绩、找学生聊。',
                L.bigEvents.map((e) => `<li>${UI.studentLink(e.row.student)} <span class="${e.step.d > 0 ? 'ea-up' : 'ea-down'}">${esc(short(res.exams[e.step.from]))} → ${esc(sd(res.exams[e.step.to]))}：${e.row.ranks[e.step.from]} → ${e.row.ranks[e.step.to]}，${A().deltaText(e.step.d)}（${A().pctText(e.row.ranks[e.step.from], e.row.ranks[e.step.to])}）</span>${e.step.outlier ? ' <span class="ea-tag ea-tag-hot">远超一般波动</span>' : ''}</li>`), 'ea-wide');
        }
        if (K >= 3) {
            block('小步累积进步（温水型）', '每一步都不算大，但方向一直往前，累计起来很明显。单看一次考试最容易漏掉的进步。', L.creepUp.map((r) => li(r, netExtra(r))), 'ea-good');
            block('小步累积退步（温水型）', '每一步都不算大，但一直在往后走。单次看只是「小幅退步」，连起来是明显下滑，越早发现越好。', L.creepDown.map((r) => li(r, netExtra(r))), 'ea-bad');
            block('持续进步（含大幅）', '方向一致、累计变化大，中间有过大幅前进。', L.trendUp.filter((r) => !r.creep).map((r) => li(r, netExtra(r))), 'ea-good');
            block('持续退步（含大幅）', '方向一致、累计变化大，中间有过大幅后退。', L.trendDown.filter((r) => !r.creep).map((r) => li(r, netExtra(r))), 'ea-bad');
            block('大起大落', '不成趋势，但每次波动都大、有升有降，状态不稳。', L.volatile.map((r) => li(r)));
            block('偶发失常 / 超常', '某一次明显偏离他平时的水平，其他几次很稳。带「？」的是最近一次，要看下次是回去了还是变化的开始。',
                L.spikes.map((r) => li(r, `${esc(short(res.exams[r.spike.i]))} 第 ${r.spike.rank} 名，平时约第 ${r.spike.typical} 名：${r.spike.type === 'low' ? '失常' : '超常'}${r.spike.last ? '？' : ''}`)));
        }
        const B = L.boundary;
        const lineName = (b) => (b.line === 'head'
            ? (b.inside ? `头部末尾，离头部线 ${b.gap} 名，稍退就掉出头部` : `差 ${b.gap} 名进头部`)
            : (b.inside ? `刚进尾部，离尾部线 ${b.gap} 名，稍进就能出尾部` : `尾部边缘，离尾部线 ${b.gap} 名，稍退就进尾部`));
        block('临界生（最近一次）', `名次离头部线（前 ${res.perExam[K - 1].cuts.head} 名）或尾部线（${res.perExam[K - 1].cuts.tail} 名以后）不超过 ${B.band} 名的。`, B.map((b) => li(b.row, lineName(b))));
        if (L.missing.length) block('最近一次缺考 / 缺排名', '之前有名次，最近一次没有。', L.missing.map((m) => li(m.row, m.reason)));

        return `
            <div class="card">
                <h3 class="section-title ea-first">重点关注</h3>
                <div class="ea-blocks">${blocks.join('')}</div>
            </div>`;
    }

    // ---------- 全体学生一览 ----------
    function tableHtml(res) {
        const K = res.exams.length;
        const rows = res.rows.slice().sort((a, b) => {
            const x = a.ranks[K - 1];
            const y = b.ranks[K - 1];
            if (x == null && y == null) return 0;
            if (x == null) return 1;
            if (y == null) return -1;
            return x - y;
        });
        const L = A().SEG_LABELS;
        return `
            <div class="card">
                <h3 class="section-title ea-first">全体学生一览</h3>
                <p class="hint">按最近一次${res.basisLabel}排序；「—」= 那次缺考或没有该排名。点名字看该生的学生趋势。</p>
                <div class="ea-scroll"><table class="simple-table ea-table ea-all">
                    <thead><tr><th>姓名</th>${res.exams.map((e) => `<th title="${esc(e.name)}">${esc(sd(e))}</th>`).join('')}<th>现在</th>${K >= 2 ? '<th>累计变化</th>' : ''}<th>标签</th></tr></thead>
                    <tbody>${rows.map((r) => {
                        const seg = r.segs[K - 1];
                        return `<tr data-sid="${r.student.id}">
                            <td>${UI.studentLink(r.student)}</td>
                            ${r.ranks.map((v, i) => `<td class="${r.segs[i] === 0 ? 'ea-seg0' : r.segs[i] === 2 ? 'ea-seg2' : ''}">${rankCell(v)}</td>`).join('')}
                            <td>${seg == null ? '—' : `<span style="color:${SEG_COLORS[seg]}">${L[seg]}</span>`}</td>
                            ${K >= 2 ? `<td>${r.net ? `<span class="${r.net.d > 0 ? 'ea-up' : r.net.d < 0 ? 'ea-down' : ''}">${A().deltaText(r.net.d)}</span> <small>${A().pctText(r.ranks[r.net.from], r.ranks[r.net.to])}</small>` : '—'}</td>` : ''}
                            <td>${r.tags.map((t) => `<span class="ea-tag">${esc(t)}</span>`).join('')}</td>
                        </tr>`;
                    }).join('')}</tbody>
                </table></div>
            </div>`;
    }

    function bind(view, cfg) {
        const rerender = () => render(view);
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
        view.querySelectorAll('[data-cfg]').forEach((inp) => inp.addEventListener('change', () => {
            const v = Number(inp.value);
            if (v > 0) cfg[inp.dataset.cfg] = Math.round(v); else delete cfg[inp.dataset.cfg];
            saveCfg(cfg); rerender();
        }));
        const reset = view.querySelector('[data-reset]');
        if (reset) reset.addEventListener('click', () => {
            delete cfg.size; delete cfg.head; delete cfg.tail;
            saveCfg(cfg); rerender();
        });
    }

    window.ExamAnalysisPage = { render };
})();
