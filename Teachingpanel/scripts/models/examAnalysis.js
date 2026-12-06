// models/examAnalysis.js —— 成绩分析（1.56.0 起，1.57.0 重写）：多次考试的排名变化分析，只读，不改数据
// 全局命名空间：window.ExamAnalysis
// 页面在 scripts/pages/exams/examAnalysisPage.js；框架和阈值说明见 docs/exam-analysis.md（改阈值要同步它、面板说明、Handbook）。
//
// 核心思路：
//   - 名次先换算成「位置」p = 名次 ÷ 参考人数（年级口径用该次的年级参考总人数 exam.gradeTotal，班级口径用该次有名次的人数），
//     参考人数不同的考试才能比。名次变化按比例看：r = ln(旧 p / 新 p)，r > 0 = 前进。
//   - 一步（相邻两次）分五档：大幅进步 / 小幅进步 / 基本不变 / 小幅退步 / 大幅退步。
//   - 每个学生都归到一个「类型」（全覆盖）：持续进步 / 退步（含小步累积）、台阶式上升 / 下滑、偶发失常 / 超常、
//     最近突变、大起大落、稳定、小幅起伏；只有两次时按那一步的档位；少于两次 = 数据不足。
//   - 趋势用 Theil–Sen 斜率（所有两两斜率的中位数，抗个别异常）+ Kendall τ（方向一致程度），5 次、10 次、20 次都适用。
//   - 分层：填层数（默认 5），每层占 1/层数，每次考试按自己的参考人数算分界；年级口径的分界取整十（如 480 人：100、190、290、380）。

(function () {
    'use strict';

    const ln = Math.log;
    const T = {
        bigRatio: 1.3,        // 位置变成原来的 1.3 倍以上 / 1/1.3 以内 = 大幅
        flatRatio: 1.05,      // 5% 以内 = 基本不变
        trendRatio: 1.2,      // 趋势线首尾累计 20% 以上才算趋势
        trendTau: 0.5,        // 4 次及以上：Kendall τ 绝对值 ≥ 0.5（方向基本一致）；3 次要求两步同向
        shiftRatio: 1.3,      // 台阶：前后两段的中间水平差 30% 以上
        shiftCalm: 1.3,       // ……每段内部的起伏在 30% 以内
        shiftClear: 3,        // ……而且台阶高度至少是段内起伏的 3 倍
        spikeRatio: 1.4,      // 某次和前后两边的水平都差 40% 以上
        spikeCalm: 1.3,       // ……而前后各 2 次（共最多 4 次）彼此相差都在 30% 以内
        recentRatio: 1.3,     // 最近一次比之前的中间水平偏 30% 以上 = 最近突变
        volatileRatio: 1.25,  // 平均每步 25% 以上、有大幅升也有大幅降 = 大起大落
        stableSd: 1.06,       // 稳定：位置的标准差在 6% 左右以内……
        stableStep: 1.2,      // ……而且没有一步超过 20%
        chaosMedian: 1.2,     // 5 次及以上：每步变化的中位数 ≥ 20% 且大幅升降都有 = 整体乱跳，直接算大起大落
        minAbs: { grade: 5, class: 2 },     // 「大幅」「趋势」至少相当于动了这么多名
        minFlat: { grade: 3, class: 1 },    // 少于这么多名一律算基本不变
        outlierK: 3,          // 超出该步全班中位数 ± 3 倍稳健标准差 = 远超一般波动
        layers: 5,            // 默认分几层；每层占 1/层数（1.57.2 起只填层数，不再手填分界名次）
        maxLayers: 10,
        bandFrac: { grade: 0.03, class: 0.04 }   // 临界：离分层线不超过参考人数的 3%（班级 4%）
    };

    const KIND_LABELS = { bigUp: '大幅进步', smallUp: '小幅进步', flat: '基本不变', smallDown: '小幅退步', bigDown: '大幅退步' };
    const LAYER_NAMES = Array.from({ length: 10 }, (_, i) => `第${i + 1}层`);
    // 层数：2～10，其他值用默认 5
    // 多段对比分几段：2～K；没填时 4 次及以上默认 3 段，否则 2 段
    function segCount(v, K) {
        const x = Math.round(Number(v));
        const d = K >= 4 ? 3 : 2;
        return Math.max(2, Math.min(Math.max(2, K), x >= 2 ? x : d));
    }
    function layerCount(v) {
        const k = Math.round(Number(v));
        return k >= 2 && k <= T.maxLayers ? k : T.layers;
    }
    // 学生类型（顺序 = 页面上的顺序）。tone：good / bad / warn / calm
    const TYPES = [
        { key: 'creepUp', label: '小步累积进步', tone: 'good', desc: '主要靠一次次小进步累积起来，单看哪一次都不大，连起来很明显。单看一次考试最容易漏掉。' },
        { key: 'trendUp', label: '持续进步', tone: 'good', desc: '方向基本一致、累计变化大，其中有一两次大幅前进起了主要作用。' },
        { key: 'shiftUp', label: '台阶式上升', tone: 'good', desc: '某一次一下子上去了，之后稳在新的位置。' },
        { key: 'creepDown', label: '小步累积退步', tone: 'bad', desc: '主要靠一次次小退步累积起来，单次看只是「小幅退步」，连起来是明显下滑，越早发现越好。' },
        { key: 'trendDown', label: '持续退步', tone: 'bad', desc: '方向基本一致、累计变化大，其中有一两次大幅后退起了主要作用。' },
        { key: 'shiftDown', label: '台阶式下滑', tone: 'bad', desc: '某一次一下子掉下去，之后一直没回来。比偶发失常更值得找原因。' },
        { key: 'spikeLow', label: '偶发失常', tone: 'warn', desc: '某一次明显比平时差，前后都正常。多半是那次的偶然情况。' },
        { key: 'spikeHigh', label: '偶发超常', tone: 'warn', desc: '某一次明显比平时好，前后都在平时水平。' },
        { key: 'recentUp', label: '最近突然上升', tone: 'good', desc: '最近一次明显好于之前的水平。是偶然还是变化的开始，要看下一次。' },
        { key: 'recentDown', label: '最近突然下滑', tone: 'bad', desc: '最近一次明显差于之前的水平。是偶然还是变化的开始，要看下一次，建议先了解情况。' },
        { key: 'swingUp', label: '波动中上升', tone: 'good', desc: '大幅上升和大幅下降都出现过，但首尾相比明显前进了。比如一次大进步后回落了一部分。' },
        { key: 'swingDown', label: '波动中下滑', tone: 'bad', desc: '大幅上升和大幅下降都出现过，但首尾相比明显后退了。' },
        { key: 'volatile', label: '大起大落', tone: 'warn', desc: '大幅上升和大幅下降都出现过，首尾相比差不多，状态不稳。' },
        { key: 'drift', label: '小幅起伏', tone: 'calm', desc: '有上有下、幅度不大，没有明显方向。括号里是整体略偏哪边。' },
        { key: 'stable', label: '稳定', tone: 'calm', desc: '位置很稳：整体起伏约 6% 以内，没有一次变化超过 20%。' },
        { key: 'bigUp', label: '大幅进步', tone: 'good', desc: '只有两次考试：这一步大幅前进。' },
        { key: 'smallUp', label: '小幅进步', tone: 'good', desc: '只有两次考试：这一步小幅前进。' },
        { key: 'flat', label: '基本不变', tone: 'calm', desc: '只有两次考试：位置基本没变。' },
        { key: 'smallDown', label: '小幅退步', tone: 'bad', desc: '只有两次考试：这一步小幅后退。' },
        { key: 'bigDown', label: '大幅退步', tone: 'bad', desc: '只有两次考试：这一步大幅后退。' },
        { key: 'none', label: '数据不足', tone: 'calm', desc: '有名次的考试少于两次。' }
    ];
    const TYPE_MAP = {};
    TYPES.forEach((t) => { TYPE_MAP[t.key] = t; });

    // ---------- 统计小工具 ----------
    function median(arr) {
        if (!arr.length) return null;
        const a = arr.slice().sort((x, y) => x - y);
        const m = Math.floor(a.length / 2);
        return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
    }
    function quantile(arr, q) {
        if (!arr.length) return null;
        const a = arr.slice().sort((x, y) => x - y);
        const pos = (a.length - 1) * q;
        const lo = Math.floor(pos);
        const hi = Math.ceil(pos);
        return a[lo] + (a[hi] - a[lo]) * (pos - lo);
    }
    function mean(arr) { return arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null; }
    function variance(arr) {
        if (arr.length < 2) return null;
        const m = mean(arr);
        return arr.reduce((a, v) => a + (v - m) * (v - m), 0) / arr.length;   // 总体方差（全班就是总体）
    }
    function sd(arr) { const v = variance(arr); return v == null ? null : Math.sqrt(v); }
    function skewness(arr) {
        if (arr.length < 3) return null;
        const m = mean(arr);
        const s = sd(arr);
        if (!s) return 0;
        return arr.reduce((a, v) => a + Math.pow((v - m) / s, 3), 0) / arr.length;
    }
    function mad(arr) {
        if (!arr.length) return 0;
        const m = median(arr);
        return median(arr.map((v) => Math.abs(v - m)));
    }
    // Spearman 等级相关（并列取平均名次）
    function spearman(xs, ys) {
        const n = xs.length;
        if (n < 3) return null;
        const rankify = (v) => {
            const idx = v.map((x, i) => [x, i]).sort((a, b) => a[0] - b[0]);
            const r = new Array(n);
            for (let i = 0; i < n;) {
                let j = i;
                while (j + 1 < n && idx[j + 1][0] === idx[i][0]) j++;
                for (let k = i; k <= j; k++) r[idx[k][1]] = (i + j) / 2 + 1;
                i = j + 1;
            }
            return r;
        };
        const a = rankify(xs);
        const b = rankify(ys);
        const ma = mean(a);
        const mb = mean(b);
        let num = 0; let da = 0; let db = 0;
        for (let i = 0; i < n; i++) { num += (a[i] - ma) * (b[i] - mb); da += (a[i] - ma) ** 2; db += (b[i] - mb) ** 2; }
        return da && db ? num / Math.sqrt(da * db) : null;
    }
    // Theil–Sen 斜率 + Kendall τ。pts: [{x, y}]
    function theilSen(pts) {
        const slopes = [];
        let conc = 0;
        let pairs = 0;
        for (let i = 0; i < pts.length; i++) {
            for (let j = i + 1; j < pts.length; j++) {
                const dx = pts[j].x - pts[i].x;
                if (!dx) continue;
                const dy = pts[j].y - pts[i].y;
                slopes.push(dy / dx);
                pairs++;
                conc += Math.sign(dy) * Math.sign(dx);
            }
        }
        const slope = slopes.length ? median(slopes) : 0;
        const ys = pts.map((p) => p.y - slope * p.x);
        return { slope, intercept: median(ys), tau: pairs ? conc / pairs : 0 };
    }

    // 分界线取整：年级口径 ≥ 100 人时取整十，否则取整数
    function roundCut(x, total, basis) {
        if (basis === 'grade' && total >= 100) return Math.max(10, Math.round(x / 10) * 10);
        return Math.max(1, Math.round(x));
    }
    // 每层占 1/L，按这次考试自己的参考人数算分界名次
    function defaultCuts(total, basis, L) {
        const nL = layerCount(L);
        const cuts = Array.from({ length: nL - 1 }, (_, k) => roundCut(((k + 1) / nL) * total, total, basis));
        for (let i = 1; i < cuts.length; i++) if (cuts[i] <= cuts[i - 1]) cuts[i] = cuts[i - 1] + 1;
        return cuts;
    }
    function layerOf(rank, cuts) {
        if (rank == null) return null;
        for (let i = 0; i < cuts.length; i++) if (rank <= cuts[i]) return i;
        return cuts.length;
    }
    function layerRange(i, cuts, total) {
        const lo = i === 0 ? 1 : cuts[i - 1] + 1;
        const hi = i < cuts.length ? cuts[i] : total;
        return `${lo}–${hi} 名`;
    }

    // 一步的分类：旧位置 -> 新位置（p 越小越好）；ref = 换算成名次时用的参考人数（新那次）
    function classifyStep(pOld, pNew, basis, ref) {
        const r = ln(pOld / pNew);
        const eq = Math.round((pOld - pNew) * (ref || 1));   // 不给 ref 时直接传名次也行   // 相当于前进了几名（按新那次的参考人数）
        const abs = Math.abs(eq);
        let kind;
        if (abs < T.minFlat[basis] || Math.abs(r) < ln(T.flatRatio)) kind = 'flat';
        else if (Math.abs(r) >= ln(T.bigRatio) && abs >= T.minAbs[basis]) kind = r > 0 ? 'bigUp' : 'bigDown';
        else kind = r > 0 ? 'smallUp' : 'smallDown';
        return { r, eq, kind };
    }

    function examsWithScores() {
        return ExamModel.list().slice().reverse().filter((e) => Object.keys(e.scores || {}).length);
    }

    // 主入口
    // cfg: { basis: 'grade'|'class', off: [examId], size: 没填年级参考人数的考试用的人数, layers: 分几层（2～10，默认 5）, recent: 只看最近几次, cmpA / cmpB: 自定义两组的考试 id }
    function analyze(cfg) {
        const c = cfg || {};
        const off = new Set(c.off || []);
        const all = examsWithScores().map((exam) => ({ exam, st: ExamModel.stats(exam) }));
        let chosen = all.filter((x) => !off.has(x.exam.id));
        if (Number(c.recent) > 0) chosen = chosen.slice(-Number(c.recent));
        const anyGrade = chosen.some((x) => Object.keys(x.st.gradeRanks).length);
        const basis = c.basis === 'class' || !anyGrade ? 'class' : 'grade';
        const rankOf = (x, sid) => (basis === 'grade' ? x.st.gradeRanks[sid] : x.st.ranks[sid]) || null;
        const skipped = chosen.filter((x) => !x.st.entries.some((e) => rankOf(x, e.student.id)));
        const ex = chosen.filter((x) => skipped.indexOf(x) < 0);
        const students = AppState.getStudents({ cat: 'exam' });
        const K = ex.length;

        // 参考人数
        const totals = ex.map((x) => {
            const ranks = x.st.entries.map((e) => rankOf(x, e.student.id)).filter(Boolean);
            const maxSeen = ranks.length ? Math.max(...ranks) : 0;
            if (basis === 'class') return { n: ranks.length, src: 'class', maxSeen };
            const g = Number(x.exam.gradeTotal);
            if (g > 0) return { n: Math.max(g, maxSeen), src: g >= maxSeen ? 'exam' : 'fixed', maxSeen };
            if (Number(c.size) > 0) return { n: Math.max(Number(c.size), maxSeen), src: 'input', maxSeen };
            return { n: maxSeen, src: 'estimate', maxSeen };
        });
        // 没填人数时每次各自按最大年级名次估（1.57.1 核实过）：班里最后一名的位置比较稳定，人数真变了（如 500 → 450）估计值会跟着变；
        // Auson 的三次数据估 480 / 483 / 427，第三次全班中位数、90% 分位都按同样比例前移，和年级少了人一致，所以不合并成一个估计值。

        // 分层：每层占 1/层数，每次考试按自己的参考人数算分界名次（1.57.2，Auson：输入层数、按每次人数算；旧的手填分界 cfg.cuts 不再用）
        const nL = layerCount(c.layers);
        const refTotal = K ? totals[K - 1].n : 0;   // 学生类型里换算「相当于几名」用最近一次的人数
        const cutsFor = (i) => defaultCuts(totals[i].n, basis, nL);

        const perExam = ex.map((x, i) => {
            const total = totals[i].n;
            const cuts = cutsFor(i);
            const rk = x.st.entries.map((e) => rankOf(x, e.student.id)).filter(Boolean);
            const ps = rk.map((v) => v / total);
            const layers = new Array(nL).fill(0);
            rk.forEach((v) => { layers[layerOf(v, cuts)]++; });
            const sc = x.st.entries.map((e) => e.score);
            return {
                exam: x.exam,
                count: x.st.count,
                ranked: rk.length,
                total,
                totalSrc: totals[i].src,
                maxSeen: totals[i].maxSeen,
                cuts,
                layers,
                rank: { mean: mean(rk), median: median(rk), sd: sd(rk), q1: quantile(rk, 0.25), q3: quantile(rk, 0.75), min: rk.length ? Math.min(...rk) : null, max: rk.length ? Math.max(...rk) : null },
                pos: { mean: mean(ps), median: median(ps), q1: quantile(ps, 0.25), q3: quantile(ps, 0.75), min: ps.length ? Math.min(...ps) : null, max: ps.length ? Math.max(...ps) : null, sd: sd(ps) },
                score: { mean: mean(sc), variance: variance(sc), sd: sd(sc), skew: skewness(sc), max: sc.length ? Math.max(...sc) : null, min: sc.length ? Math.min(...sc) : null, full: x.exam.fullScore, meanRatio: sc.length && x.exam.fullScore ? mean(sc) / x.exam.fullScore : null }
            };
        });

        // 每个学生
        const rows = students.map((stu) => {
            const ranks = ex.map((x) => rankOf(x, stu.id));
            const pos = ranks.map((v, i) => (v == null ? null : v / totals[i].n));
            const scores = ex.map((x) => (x.exam.scores[stu.id] != null ? x.exam.scores[stu.id] : null));
            const layers = ranks.map((v, i) => layerOf(v, perExam[i].cuts));
            const steps = [];
            for (let i = 1; i < K; i++) {
                if (pos[i - 1] != null && pos[i] != null) steps.push(Object.assign({ from: i - 1, to: i }, classifyStep(pos[i - 1], pos[i], basis, totals[i].n)));
            }
            // 分数这一侧（和「学生趋势 → 考试趋势」同一口径）：得分率、比班级平均高几个百分点、班级百分位
            const rates = scores.map((v, i) => (v == null ? null : v / ex[i].exam.fullScore));
            const rel = rates.map((v, i) => (v == null || perExam[i].score.meanRatio == null ? null : v - perExam[i].score.meanRatio));
            const classPct = ex.map((x) => (x.st.percentiles[stu.id] != null ? x.st.percentiles[stu.id] : null));
            const pts = pos.map((p, i) => ({ i, p, rank: ranks[i] })).filter((q) => q.p != null);
            const rkList = pts.map((q) => q.rank);
            const row = {
                student: stu, ranks, pos, scores, rates, rel, classPct, layers, steps, pts, tags: [], spikes: [],
                metrics: {
                    meanRank: mean(rkList),
                    sdRank: sd(rkList),
                    best: rkList.length ? Math.min(...rkList) : null,
                    worst: rkList.length ? Math.max(...rkList) : null,
                    meanPos: mean(pts.map((q) => q.p)),
                    meanRate: mean(rates.filter((v) => v != null)),
                    meanRel: mean(rel.filter((v) => v != null)),
                    aboveAvg: rel.filter((v) => v != null && v >= 0).length,
                    taken: rates.filter((v) => v != null).length
                }
            };
            if (pts.length >= 2) {
                const a = pts[0];
                const b = pts[pts.length - 1];
                row.net = Object.assign({ from: a.i, to: b.i }, classifyStep(a.p, b.p, basis, totals[b.i].n));
            }
            classify(row, basis, refTotal || 1);
            return row;
        });

        // 每一步全班汇总 + 远超一般波动 + 相邻两次名次的相关
        const stepSummary = [];
        for (let i = 1; i < K; i++) {
            const st = rows.map((r) => r.steps.find((s) => s.to === i && s.from === i - 1)).filter(Boolean);
            const sum = summarizeSteps(i - 1, i, st);
            const both = rows.filter((r) => r.pos[i - 1] != null && r.pos[i] != null);
            sum.rho = spearman(both.map((r) => r.pos[i - 1]), both.map((r) => r.pos[i]));
            stepSummary.push(sum);
            const robust = 1.4826 * sum.mad;
            st.forEach((s) => {
                if (robust > 0 && Math.abs(s.r - sum.medianR) > T.outlierK * robust && (s.kind === 'bigUp' || s.kind === 'bigDown')) s.outlier = true;
            });
        }
        // 分数和名次走向不一致：比班级平均高出的百分点明显变了（≥ 5 个点），名次却往反方向明显动了（≥ 20%）
        //   多半是这次全年级都考得好 / 不好，或者本班整体和年级走得不一样；看名次比看分数可靠
        const mismatch = [];
        rows.forEach((r) => {
            r.steps.forEach((s) => {
                const a = r.rel[s.from];
                const b = r.rel[s.to];
                if (a == null || b == null) return;
                const dRel = b - a;
                if (Math.abs(dRel) >= 0.05 && Math.abs(s.r) >= ln(1.2) && Math.sign(dRel) !== Math.sign(s.r)) {
                    mismatch.push({ row: r, step: s, dRel });
                    if (s.to === K - 1) r.tags.push(dRel > 0 ? '分数比班均涨了、名次反而降' : '分数比班均降了、名次反而升');
                }
            });
        });
        mismatch.sort((x, y) => y.step.to - x.step.to || Math.abs(y.step.r) - Math.abs(x.step.r));
        let cumulative = null;
        if (K >= 3) {
            const st = rows.filter((r) => r.pos[0] != null && r.pos[K - 1] != null).map((r) => classifyStep(r.pos[0], r.pos[K - 1], basis, totals[K - 1].n));
            cumulative = summarizeSteps(0, K - 1, st);
            const both = rows.filter((r) => r.pos[0] != null && r.pos[K - 1] != null);
            cumulative.rho = spearman(both.map((r) => r.pos[0]), both.map((r) => r.pos[K - 1]));
        }

        // 分层流动：最早 -> 最近；3 次以上另给 上一次 -> 最近
        const transitions = [];
        if (K >= 2) {
            transitions.push(transition(rows, 0, K - 1, nL));
            if (K >= 3) transitions.push(transition(rows, K - 2, K - 1, nL));
        }

        // 两组考试的平均对比（1.57.3，Auson）：最近一次可能有波动，所以再看
        //   ① 前一半考试的平均 → 后一半的平均（奇数次时中间那次两边都算），3 次及以上才有；
        //   ② 自定义两组（cfg.cmpA / cmpB = 考试 id），前一组的最后一次必须早于后一组的第一次。
        // 每人每组取「位置」的平均（名次 ÷ 参考人数），显示时用平均名次；分层按这组的平均参考人数分。
        // 一人在一组考试里的平均位置 / 平均名次（缺的那次不算）
        const avgOf = (r, G) => {
            const ps = G.map((i) => r.pos[i]).filter((v) => v != null);
            const rk = G.map((i) => r.ranks[i]).filter((v) => v != null);
            return ps.length ? { p: mean(ps), rank: mean(rk), n: ps.length } : null;
        };
        const groupCompare = (A, B, kind) => {
            const meanTotal = (G) => mean(G.map((i) => totals[i].n));
            const tA = meanTotal(A);
            const tB = meanTotal(B);
            const cutsA = defaultCuts(tA, basis, nL);
            const cutsB = defaultCuts(tB, basis, nL);
            const m = Array.from({ length: nL }, () => Array.from({ length: nL }, () => []));
            const ra = {};
            const rb = {};
            const steps = [];
            const pa = [];
            const pb = [];
            rows.forEach((r) => {
                const a = avgOf(r, A);
                const b = avgOf(r, B);
                if (!a || !b) return;
                ra[r.student.id] = Math.round(a.rank);
                rb[r.student.id] = Math.round(b.rank);
                m[layerOf(Math.max(1, Math.round(a.p * tA)), cutsA)][layerOf(Math.max(1, Math.round(b.p * tB)), cutsB)].push(r);
                steps.push(classifyStep(a.p, b.p, basis, tB));
                pa.push(a.p);
                pb.push(b.p);
            });
            const summary = summarizeSteps(A, B, steps);
            summary.rho = spearman(pa, pb);
            summary.group = kind;
            return { summary, transition: { from: A, to: B, matrix: m, ra, rb, group: kind } };
        };
        let halves = null;
        if (K >= 3) {
            const mid = Math.floor(K / 2);
            const A = Array.from({ length: K % 2 ? mid + 1 : mid }, (_, i) => i);
            const B = Array.from({ length: K - mid }, (_, i) => mid + i);
            halves = groupCompare(A, B, 'halves');
        }
        // 自定义两组：只认当前参与分析的考试；前一组整体早于后一组才算有效
        const idxOf = (ids) => (Array.isArray(ids) ? ids : []).map((id) => ex.findIndex((x) => x.exam.id === id)).filter((i) => i >= 0).sort((x, y) => x - y);
        const cmpA = idxOf(c.cmpA);
        const cmpB = idxOf(c.cmpB);
        const cmpValid = cmpA.length > 0 && cmpB.length > 0 && cmpA[cmpA.length - 1] < cmpB[0];
        const custom = cmpValid ? groupCompare(cmpA, cmpB, 'custom') : null;
        const compare = { a: cmpA, b: cmpB, valid: cmpValid, halves, custom };
        [halves, custom].forEach((g) => { if (g) transitions.push(g.transition); });

        // 多段考试对比（1.57.5，Auson）：把参与分析的 K 次考试按时间分成 x 段，每段次数一样（size = ⌈K/x⌉）；
        //   分不均时相邻两段共用中间的考试（第 i 段从 round(i·(K−size)/(x−1)) 开始），比如 4 次分 3 段 = 1-2、2-3、3-4。
        //   分 2 段 = 前一半 → 后一半。每人每段取平均位置，看长期平均怎么变。3 次及以上才有。
        let segments = null;
        if (K >= 3) {
            const segN = segCount(c.segs, K);
            const size = Math.ceil(K / segN);
            const groups = Array.from({ length: segN }, (_, i) => {
                const st = Math.round((i * (K - size)) / (segN - 1));
                return Array.from({ length: size }, (_, k) => st + k);
            });
            const segs = groups.map((G) => {
                const tot = mean(G.map((i) => totals[i].n));
                const cuts = defaultCuts(tot, basis, nL);
                const avgs = {};
                const layers = Array(nL).fill(0);
                const rks = [];
                rows.forEach((r) => {
                    const a = avgOf(r, G);
                    if (!a) return;
                    avgs[r.student.id] = a;
                    layers[layerOf(Math.max(1, Math.round(a.p * tot)), cuts)]++;
                    rks.push(a.rank);
                });
                return { idx: G, total: tot, n: rks.length, meanRank: mean(rks), medianRank: rks.length ? median(rks) : null, layers, avgs };
            });
            const steps = groups.slice(1).map((G, i) => groupCompare(groups[i], G, 'seg').summary);
            const overall = segN > 2 ? groupCompare(groups[0], groups[segN - 1], 'seg').summary : null;
            const isUp = (k) => k === 'bigUp' || k === 'smallUp';
            const isDown = (k) => k === 'bigDown' || k === 'smallDown';
            const students = [];
            const count = { up: 0, down: 0, flat: 0, mixed: 0 };
            rows.forEach((r) => {
                const path = segs.map((sg) => sg.avgs[r.student.id] || null);
                if (path.some((x) => !x)) return;
                const kinds = path.slice(1).map((a, i) => classifyStep(path[i].p, a.p, basis, segs[i + 1].total).kind);
                const all = classifyStep(path[0].p, path[segN - 1].p, basis, segs[segN - 1].total);
                // 持续进步：首段 → 末段是进步，中间没有哪一段退步；持续退步反过来；每段都基本不变 = 平稳；其余 = 有起伏
                let dir = 'mixed';
                if (isUp(all.kind) && !kinds.some(isDown)) dir = 'up';
                else if (isDown(all.kind) && !kinds.some(isUp)) dir = 'down';
                else if (all.kind === 'flat' && kinds.every((k) => k === 'flat')) dir = 'flat';
                count[dir]++;
                students.push({ row: r, ranks: path.map((a) => Math.round(a.rank)), r: all.r, kind: all.kind, kinds, dir });
            });
            students.sort((a, b) => b.r - a.r);
            segs.forEach((sg) => { delete sg.avgs; });
            segments = { n: segN, size, groups, segs, steps, overall, students, count };
        }

        // 临界生：最近一次离任一分层线很近
        const boundary = [];
        if (K >= 1) {
            const last = perExam[K - 1];
            const band = basis === 'grade' ? Math.max(T.minAbs.grade, Math.round(T.bandFrac.grade * last.total)) : Math.max(1, Math.round(T.bandFrac.class * last.total));
            boundary.band = band;
            rows.forEach((r) => {
                const rk = r.ranks[K - 1];
                if (rk == null) return;
                let bestLine = null;
                last.cuts.forEach((cut, li) => {
                    const gap = Math.abs(rk - cut - 0.5) - 0.5;   // rk ≤ cut 在线内
                    if (gap <= band && (!bestLine || gap < bestLine.gap)) bestLine = { line: li, gap: Math.round(gap), inside: rk <= cut, cut };
                });
                if (!bestLine) return;
                // 线内：再退几名就掉到下一层；线外：再进几名就升到上一层
                bestLine.need = bestLine.inside ? bestLine.cut - rk + 1 : rk - bestLine.cut;
                bestLine.text = bestLine.inside ? `再退 ${bestLine.need} 名掉到${LAYER_NAMES[bestLine.line + 1]}` : `再进 ${bestLine.need} 名升到${LAYER_NAMES[bestLine.line]}`;
                boundary.push(Object.assign({ row: r, rank: rk }, bestLine));
                r.tags.push(bestLine.text);
            });
            boundary.sort((a, b) => a.rank - b.rank);
        }

        // 缺考 / 缺排名
        const missing = [];
        if (K >= 1) {
            rows.forEach((r) => {
                if (r.ranks[K - 1] != null || !r.pts.length) return;
                const noScore = r.scores[K - 1] == null;
                missing.push({ row: r, reason: noScore ? '最近一次缺考' : `最近一次有成绩、没有${basis === 'grade' ? '年级' : '班级'}排名` });
                r.tags.push(noScore ? '最近缺考' : '最近缺排名');
            });
        }

        // 大幅变化事件（最近的在前）
        const bigEvents = [];
        for (let i = K - 1; i >= 1; i--) {
            const evs = [];
            rows.forEach((r) => {
                const s = r.steps.find((x) => x.to === i && x.from === i - 1);
                if (s && (s.kind === 'bigUp' || s.kind === 'bigDown')) evs.push({ row: r, step: s });
            });
            evs.sort((a, b) => Math.abs(b.step.r) - Math.abs(a.step.r));
            bigEvents.push({ from: i - 1, to: i, events: evs });
        }
        rows.forEach((r) => {
            const s = r.steps.find((x) => x.to === K - 1);
            // 偶发出现在倒数第二次时，最近这一步只是回到平时水平，不再另标「最近大幅…」
            const back = r.spikes.some((sp) => sp.i === K - 2);
            if (s && s.kind === 'bigUp' && !back) r.tags.unshift('最近大幅进步');
            if (s && s.kind === 'bigDown' && !back) r.tags.unshift('最近大幅退步');
            if (s && s.outlier) r.tags.unshift('远超一般波动');
        });

        const byType = {};
        TYPES.forEach((t) => { byType[t.key] = []; });
        rows.forEach((r) => byType[r.type.key].push(r));
        Object.keys(byType).forEach((k) => byType[k].sort((a, b) => Math.abs((b.trendR || (b.net && b.net.r) || 0)) - Math.abs((a.trendR || (a.net && a.net.r) || 0))));

        return {
            basis,
            basisLabel: basis === 'grade' ? '年级排名' : '班级排名',
            all: all.map((x) => x.exam),
            off: Array.from(off),
            exams: ex.map((x) => x.exam),
            skipped: skipped.map((x) => x.exam),
            anyGrade,
            nLayers: nL,
            layerNames: LAYER_NAMES.slice(0, nL),
            perExam,
            rows,
            stepSummary,
            cumulative,
            compare,
            segments,
            transitions,
            byType,
            lists: { bigEvents, boundary, missing, mismatch },
            T
        };
    }

    // 给一个学生归类（全覆盖）+ 次要标签
    function classify(row, basis, refTotal) {
        const pts = row.pts;
        const n = pts.length;
        const minAbs = T.minAbs[basis];
        const setType = (key, detail) => { row.type = Object.assign({ key, detail: detail || '' }, TYPE_MAP[key]); };
        if (n < 2) { setType('none'); return; }
        if (n === 2) { setType(row.net.kind); return; }

        const y = pts.map((q) => ln(q.p));
        const segs = [];
        for (let k = 1; k < n; k++) segs.push(classifyStep(pts[k - 1].p, pts[k].p, basis, refTotal));
        const isBig = (s) => s.kind === 'bigUp' || s.kind === 'bigDown';

        // 1) 趋势：Theil–Sen 斜率 × 跨度 = 趋势线首尾的累计变化
        const ts = theilSen(pts.map((q, k) => ({ x: k, y: y[k] })));
        const trendR = -ts.slope * (n - 1);   // > 0 = 前进
        row.trendR = trendR;
        row.tau = -ts.tau;
        row.metrics.slopePct = (1 - Math.exp(ts.slope)) * 100;   // 平均每次前进百分之几（负 = 后退）
        const fitFirst = Math.exp(ts.intercept);
        const fitLast = Math.exp(ts.intercept + ts.slope * (n - 1));
        const trendEq = Math.round((fitFirst - fitLast) * refTotal);
        const tauOk = n === 3 ? Math.abs(ts.tau) === 1 : Math.abs(ts.tau) >= T.trendTau;
        const isTrend = Math.abs(trendR) >= ln(T.trendRatio) && Math.abs(trendEq) >= minAbs && tauOk;

        // 2) 台阶：先找最像两段的分界（两段各自离本段中间水平的总偏差最小），再看前后两段各自很稳、两段差距大
        //    后一段至少 2 次，才算「稳在新位置」
        let shift = null;
        const minLeft = 1;
        let best = null;
        const absDev = (seg) => { const m = median(seg); return seg.reduce((acc, v) => acc + Math.abs(v - m), 0); };
        for (let s = minLeft; s <= n - 2; s++) {
            const cost = absDev(y.slice(0, s)) + absDev(y.slice(s));
            if (!best || cost < best.cost - 1e-9) best = { s, cost };
        }
        if (best) {
            const L = y.slice(0, best.s);
            const R = y.slice(best.s);
            const mL = median(L);
            const mR = median(R);
            // 段内起伏：3 次以内看最大最小之差；更长的段用稳健估计（约等于中间 2/3 的跨度），个别一次偏离不影响
            const within = (seg) => (seg.length <= 3 ? Math.max(...seg) - Math.min(...seg) : 2 * 1.4826 * mad(seg));
            const spread = Math.max(within(L), within(R));
            const jump = mL - mR;   // > 0 = 前进
            const eq = Math.round((Math.exp(mL) - Math.exp(mR)) * refTotal);
            if (Math.abs(jump) >= ln(T.shiftRatio) && spread <= ln(T.shiftCalm) && Math.abs(jump) >= T.shiftClear * spread && Math.abs(eq) >= minAbs) {
                shift = { at: pts[best.s].i, jump, spread };
            }
        }

        // 3) 偶发：某次（不含第一次和最后一次）和前后两边都差很多、方向相同，而前后两边彼此接近（各取最多 2 次的中间水平）。
        //    要求前后几次彼此接近，台阶前后的那一次、乱跳中的某一次都不会被误当成偶发
        const spikes = [];
        for (let k = 1; k < n - 1; k++) {
            const left = median(y.slice(Math.max(0, k - 2), k));
            const right = median(y.slice(k + 1, Math.min(n, k + 3)));
            const dl = y[k] - left;
            const dr = y[k] - right;
            const m = (left + right) / 2;
            const eq = Math.round((pts[k].p - Math.exp(m)) * refTotal);
            const nb = y.slice(Math.max(0, k - 2), k).concat(y.slice(k + 1, Math.min(n, k + 3)));
            const nbRange = Math.max(...nb) - Math.min(...nb);
            if (nbRange <= ln(T.spikeCalm) && Math.sign(dl) === Math.sign(dr) && Math.min(Math.abs(dl), Math.abs(dr)) >= ln(T.spikeRatio) && Math.abs(eq) >= minAbs) {
                spikes.push({ i: pts[k].i, rank: pts[k].rank, typical: Math.round(Math.exp(m) * (pts[k].rank / pts[k].p)), dev: y[k] - m, type: dl > 0 ? 'low' : 'high' });
            }
        }
        row.spikes = spikes;

        // 4) 最近突变：最后一次比之前几次（最多 4 次）的中间水平偏 30% 以上
        let recent = null;
        {
            const prev = y.slice(Math.max(0, n - 5), n - 1);
            const m = median(prev);
            const dev = y[n - 1] - m;
            const eq = Math.round((pts[n - 1].p - Math.exp(m)) * refTotal);
            if (Math.abs(dev) >= ln(T.recentRatio) && Math.abs(eq) >= minAbs) recent = { dev, typical: Math.round(Math.exp(m) * (pts[n - 1].rank / pts[n - 1].p)) };
        }

        const meanAbs = mean(segs.map((s) => Math.abs(s.r)));
        const hasBigUp = segs.some((s) => s.kind === 'bigUp');
        const hasBigDown = segs.some((s) => s.kind === 'bigDown');
                const pct = (r) => `${Math.round((1 - Math.exp(-Math.abs(r))) * 100)}%`;

        // 算「乱跳」时不算偶发那一次前后的两步（偶发本来就会带出两步大的）
        const spikeIdx = new Set(spikes.map((sp) => pts.findIndex((q) => q.i === sp.i)));
        const calmSegs = segs.filter((_, k) => !spikeIdx.has(k) && !spikeIdx.has(k + 1));
        const medAbs = calmSegs.length ? median(calmSegs.map((s) => Math.abs(s.r))) : 0;
        // 小步累积 vs 持续：大幅的那几步贡献了不到一半的趋势 = 小步累积
        const bigShare = Math.abs(trendR) > 0 ? segs.filter((s) => isBig(s) && Math.sign(s.r) === Math.sign(trendR)).reduce((acc, s) => acc + Math.abs(s.r), 0) / Math.abs(y[0] - y[n - 1] || trendR) : 0;
        const creepLike = bigShare < 0.5;
        const volatileLike = meanAbs >= ln(T.volatileRatio) && hasBigUp && hasBigDown;
        // 5 次及以上、多数步子都大（每步的中位数 ≥ 20%）：整体就是乱跳，个别「偶发」「最近突变」只是乱跳的一部分
        const chaotic = n >= 5 && volatileLike && medAbs >= ln(T.chaosMedian);
        // 前面几次没有走势、只有最后一步变了：算最近突变，不算持续趋势
        let prevFlat = false;
        if (recent) {
            const tp = theilSen(pts.slice(0, n - 1).map((q, k) => ({ x: k, y: y[k] })));
            prevFlat = Math.abs(tp.slope * (n - 2)) < ln(1.1);
        }
        const setVolatile = () => {
            // 大幅升降都有：首尾相比仍明显前进 / 后退的，单独归为「波动中上升 / 下滑」
            const netR = y[0] - y[n - 1];
            if (Math.abs(netR) >= ln(T.bigRatio) && Math.abs(Math.round((pts[0].p - pts[n - 1].p) * refTotal)) >= minAbs) setType(netR > 0 ? 'swingUp' : 'swingDown', `首尾相比${netR > 0 ? '前进' : '后退'}约 ${pct(netR)}`);
            else setType('volatile');
        };
        const sdY = sd(y);

        if (chaotic) setVolatile();
        else if (isTrend && creepLike) setType(trendR > 0 ? 'creepUp' : 'creepDown', `趋势线累计约 ${pct(trendR)}`);
        else if (shift) setType(shift.jump > 0 ? 'shiftUp' : 'shiftDown', `从第 ${shift.at + 1} 次起`);
        else if (recent && prevFlat) setType(recent.dev > 0 ? 'recentDown' : 'recentUp', `平时约第 ${recent.typical} 名`);
        else if (isTrend) setType(trendR > 0 ? 'trendUp' : 'trendDown', `趋势线累计约 ${pct(trendR)}`);
        else if (spikes.length && (n < 8 || spikes.some((sp) => sp.i >= pts[n - 5].i))) {
            // 8 次以上只看最近 4 次里的偶发；更早的一次偶发只当标签，不决定类型
            const sp = spikes.slice().sort((a, b) => Math.abs(b.dev) - Math.abs(a.dev))[0];
            setType(sp.type === 'low' ? 'spikeLow' : 'spikeHigh', spikes.length > 1 ? `共 ${spikes.length} 次` : '');
        } else if (recent) setType(recent.dev > 0 ? 'recentDown' : 'recentUp', `平时约第 ${recent.typical} 名`);
        else if (volatileLike) setVolatile();
        else if (sdY <= ln(T.stableSd) && segs.every((s) => Math.abs(s.r) < ln(T.stableStep) || s.kind === 'flat')) setType('stable');
        else setType('drift', Math.abs(trendR) >= ln(1.1) ? (trendR > 0 ? '略偏进步' : '略偏退步') : '');

        // 次要标签：偶发（类型不是偶发时也标出来）、最近突变、近期转向（6 次以上）
        if (row.type.key !== 'spikeLow' && row.type.key !== 'spikeHigh') {
            spikes.forEach((sp) => row.tags.push(`第 ${sp.i + 1} 次${sp.type === 'low' ? '失常' : '超常'}`));
        }
        if (recent && ['stable', 'drift', 'spikeLow', 'spikeHigh'].includes(row.type.key)) {
            row.tags.push(recent.dev > 0 ? '最近突然下滑' : '最近突然上升');
        }
        if (n >= 6) {
            const tail = pts.slice(-4);
            const t2 = theilSen(tail.map((q, k) => ({ x: k, y: ln(q.p) })));
            const r2 = -t2.slope * 3;
            if (Math.abs(r2) >= ln(T.trendRatio) && Math.abs(t2.tau) >= 0.66) {
                const same = Math.sign(r2) === Math.sign(trendR) && isTrend;
                if (!same) row.tags.push(r2 > 0 ? '近期转好' : '近期转差');
            }
        }
    }

    function summarizeSteps(from, to, steps) {
        const count = { bigUp: 0, smallUp: 0, flat: 0, smallDown: 0, bigDown: 0 };
        let sumSmall = 0;
        let sumBig = 0;
        steps.forEach((s) => {
            count[s.kind]++;
            if (s.kind === 'bigUp' || s.kind === 'bigDown') sumBig += s.eq; else sumSmall += s.eq;
        });
        const rs = steps.map((s) => s.r);
        const medianR = rs.length ? median(rs) : 0;
        return { from, to, n: steps.length, count, sumSmall, sumBig, medianR, mad: rs.length ? mad(rs) : 0, sdR: rs.length >= 2 ? sd(rs) : null };
    }

    function transition(rows, a, b, nL) {
        const m = Array.from({ length: nL }, () => Array.from({ length: nL }, () => []));
        rows.forEach((r) => {
            const s1 = r.layers[a];
            const s2 = r.layers[b];
            if (s1 == null || s2 == null) return;
            m[s1][s2].push(r);
        });
        const ra = {};
        const rb = {};
        rows.forEach((r) => { ra[r.student.id] = r.ranks[a]; rb[r.student.id] = r.ranks[b]; });
        return { from: a, to: b, matrix: m, ra, rb };
    }

    function deltaText(d) {
        if (!d) return '持平';
        return d > 0 ? `前进 ${d} 名` : `后退 ${-d} 名`;
    }
    // r -> 「↑12%」「↓30%」（相对旧位置）
    function rText(r) {
        const p = Math.round((1 - Math.exp(-r)) * 100);
        return p > 0 ? `↑${p}%` : p < 0 ? `↓${-p}%` : '0%';
    }
    // 位置 -> 「前 23%」
    function posText(p) {
        if (p == null) return '—';
        return `前 ${Math.max(1, Math.round(p * 100))}%`;
    }

    window.ExamAnalysis = {
        analyze, classifyStep, layerCount, segCount, layerOf, layerRange, defaultCuts, deltaText, rText, posText,
        median, mean, sd, variance, quantile, spearman, theilSen,
        KIND_LABELS, LAYER_NAMES, TYPES, TYPE_MAP, T
    };
})();
