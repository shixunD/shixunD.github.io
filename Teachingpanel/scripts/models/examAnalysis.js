// models/examAnalysis.js —— 成绩分析（1.56.0）：多次考试的排名变化分析，只读，不改数据
// 全局命名空间：window.ExamAnalysis
// 页面在 scripts/pages/exams/examAnalysisPage.js；框架说明见 docs/exam-analysis.md。
//
// 核心思路（老师能直接读懂的版本）：
//   - 名次变化按「比例」看，不按「名数」看：第 10 名进到第 5 名，和第 300 名进到第 150 名分量差不多。
//     内部用 r = ln(旧名次 / 新名次)，r > 0 = 前进，r < 0 = 后退；界面显示名次和「前进 / 后退 N 名」。
//   - 一步（相邻两次考试）分五档：大幅进步 / 小幅进步 / 基本不变 / 小幅退步 / 大幅退步。
//   - 三次及以上才谈「趋势」：方向一致、累计够大 = 持续进步 / 退步；其中每一步都不大的 = 小步累积（温水型），
//     这正是「单次看不出来、连起来很明显」的那类学生。
//   - 另外抓：大起大落、偶发失常 / 超常、头中尾分界线附近的临界生、缺考 / 缺排名。

(function () {
    'use strict';

    // 阈值（改了要同步 docs/exam-analysis.md 和面板上的说明文字）
    const T = {
        bigRatio: 1.3,        // 名次变成原来的 1.3 倍以上 / 1/1.3 以内（约 ±25%～30%）= 大幅
        flatRatio: 1.05,      // 5% 以内 = 基本不变
        trendRatio: 1.2,      // 累计变化 20% 以上才算趋势
        volatileRatio: 1.25,  // 平均每步变化 25% 以上（又不成趋势）= 大起大落
        spikeRatio: 1.4,      // 某次比其他几次的中间水平偏 40% 以上 = 偶发失常 / 超常
        spikeCalm: 1.2,       // ……且其他几次彼此都在 20% 以内（平时很稳）
        minAbs: { grade: 5, class: 2 },    // 「大幅」「趋势」至少要动这么多名
        minFlat: { grade: 3, class: 1 },   // 少于这么多名一律算基本不变
        outlierK: 3           // 超出本次全班波动（中位数 ± 3 倍 MAD）= 「远超一般波动」
    };
    const ln = Math.log;

    const SEG_LABELS = ['头部', '中部', '尾部'];
    const KIND_LABELS = { bigUp: '大幅进步', smallUp: '小幅进步', flat: '基本不变', smallDown: '小幅退步', bigDown: '大幅退步' };

    function median(arr) {
        if (!arr.length) return null;
        const a = arr.slice().sort((x, y) => x - y);
        const m = Math.floor(a.length / 2);
        return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
    }

    // 一步的分类：oldRank -> newRank（名次，越小越好）
    function classifyStep(oldRank, newRank, basis) {
        const d = oldRank - newRank;                // 正 = 前进了几名
        const r = ln(oldRank / newRank);
        const abs = Math.abs(d);
        let kind;
        if (abs < T.minFlat[basis] || Math.abs(r) < ln(T.flatRatio)) kind = 'flat';
        else if (Math.abs(r) >= ln(T.bigRatio) && abs >= T.minAbs[basis]) kind = d > 0 ? 'bigUp' : 'bigDown';
        else kind = d > 0 ? 'smallUp' : 'smallDown';
        return { d, r, kind };
    }

    // 名次 -> 头 / 中 / 尾（0 / 1 / 2）。grade：按分界线；class：按该次参考人数三等分
    function segmentOf(rank, cuts) {
        if (rank == null) return null;
        if (rank <= cuts.head) return 0;
        if (rank > cuts.tail) return 2;
        return 1;
    }
    function classCuts(n) {
        return { head: Math.round(n / 3), tail: Math.round((2 * n) / 3) };
    }

    // 有成绩的考试（时间正序）
    function examsWithScores() {
        return ExamModel.list().slice().reverse().filter((e) => Object.keys(e.scores || {}).length);
    }

    // 主入口
    // cfg: { basis: 'grade'|'class'|'', off: [examId]（不参与分析的考试）, size, head, tail }（size/head/tail 只对年级排名有效，空 = 自动）
    function analyze(cfg) {
        const c = cfg || {};
        const off = new Set(c.off || []);
        const all = examsWithScores().map((exam) => ({ exam, st: ExamModel.stats(exam) }));
        const chosen = all.filter((x) => !off.has(x.exam.id));
        const anyGrade = chosen.some((x) => Object.keys(x.st.gradeRanks).length);
        const basis = c.basis === 'class' || !anyGrade ? 'class' : 'grade';   // 没有年级排名时只能按班级排名
        const rankOf = (x, sid) => (basis === 'grade' ? x.st.gradeRanks[sid] : x.st.ranks[sid]) || null;
        // 按所选口径没有任何排名的考试跳过（例如按年级排名分析时，没导入年级排名的考试）
        const skipped = chosen.filter((x) => !x.st.entries.some((e) => rankOf(x, e.student.id)));
        const exams = chosen.filter((x) => skipped.indexOf(x) < 0);
        const students = AppState.getStudents({ cat: 'exam' });
        const K = exams.length;

        // 年级口径的人数和分界线
        let size = null;
        let sizeEstimated = false;
        let cutsGrade = null;
        if (basis === 'grade') {
            const maxSeen = Math.max(0, ...exams.map((x) => Math.max(0, ...Object.values(x.st.gradeRanks))));
            size = Number(c.size) > 0 ? Math.round(Number(c.size)) : maxSeen;
            sizeEstimated = !(Number(c.size) > 0);
            const head = Number(c.head) > 0 ? Math.round(Number(c.head)) : Math.round(size / 3);
            let tail = Number(c.tail) > 0 ? Math.round(Number(c.tail)) : Math.round((2 * size) / 3);
            if (tail < head) tail = head;
            cutsGrade = { head, tail, custom: Number(c.head) > 0 || Number(c.tail) > 0 };
        }
        const cutsFor = (x) => (basis === 'grade' ? cutsGrade : classCuts(x.st.entries.filter((e) => rankOf(x, e.student.id)).length));

        // 每次考试的概况
        const perExam = exams.map((x) => {
            const ranks = x.st.entries.map((e) => rankOf(x, e.student.id)).filter((v) => v != null);
            const cuts = cutsFor(x);
            const seg = [0, 0, 0];
            ranks.forEach((rk) => { seg[segmentOf(rk, cuts)]++; });
            const ratios = x.st.entries.map((e) => (x.exam.fullScore ? e.score / x.exam.fullScore : 0));
            return {
                exam: x.exam,
                count: x.st.count,
                ranked: ranks.length,
                median: median(ranks),
                best: ranks.length ? Math.min(...ranks) : null,
                seg,
                cuts,
                avgRatio: ratios.length ? ratios.reduce((a, b) => a + b, 0) / ratios.length : null
            };
        });

        // 每个学生
        const rows = students.map((stu) => {
            const ranks = exams.map((x) => rankOf(x, stu.id));
            const scores = exams.map((x) => (x.exam.scores[stu.id] != null ? x.exam.scores[stu.id] : null));
            const segs = exams.map((x, i) => segmentOf(ranks[i], perExam[i].cuts));
            // 相邻两次都有名次的一步
            const steps = [];
            for (let i = 1; i < K; i++) {
                if (ranks[i - 1] != null && ranks[i] != null) steps.push(Object.assign({ from: i - 1, to: i }, classifyStep(ranks[i - 1], ranks[i], basis)));
            }
            const pts = ranks.map((rk, i) => ({ i, rk })).filter((p) => p.rk != null);
            const row = { student: stu, ranks, scores, segs, steps, pts, tags: [] };
            if (pts.length >= 2) {
                const first = pts[0];
                const last = pts[pts.length - 1];
                row.net = Object.assign({ from: first.i, to: last.i }, classifyStep(first.rk, last.rk, basis));
            }
            analyzeTrend(row, basis);
            return row;
        });

        // 每一步的全班汇总（含「远超一般波动」判定）
        const stepSummary = [];
        for (let i = 1; i < K; i++) {
            const st = rows.map((r) => r.steps.find((s) => s.to === i && s.from === i - 1)).filter(Boolean);
            stepSummary.push(summarizeSteps(i - 1, i, st, basis));
        }
        const cumulative = K >= 3 ? summarizeSteps(0, K - 1, rows.map((r) => (r.ranks[0] != null && r.ranks[K - 1] != null ? classifyStep(r.ranks[0], r.ranks[K - 1], basis) : null)).filter(Boolean), basis) : null;
        // 把「远超一般波动」标到学生的那一步上
        stepSummary.forEach((sum) => {
            rows.forEach((r) => {
                const s = r.steps.find((x) => x.from === sum.from && x.to === sum.to);
                if (s && sum.mad > 0 && Math.abs(s.r - sum.medianR) > T.outlierK * 1.4826 * sum.mad && (s.kind === 'bigUp' || s.kind === 'bigDown')) s.outlier = true;
            });
        });

        // 头中尾流动：最早 -> 最近；三次以上另给 上一次 -> 最近
        const transitions = [];
        if (K >= 2) {
            transitions.push(transition(rows, 0, K - 1));
            if (K >= 3) transitions.push(transition(rows, K - 2, K - 1));
        }

        // 临界生：最近一次在头 / 尾分界线附近
        const boundary = [];
        if (K >= 1) {
            const last = perExam[K - 1];
            const n = last.ranked;
            const band = basis === 'grade' ? Math.max(T.minAbs.grade, Math.round(0.05 * (size || 0))) : Math.max(1, Math.round(0.06 * n));
            rows.forEach((r) => {
                const rk = r.ranks[K - 1];
                if (rk == null) return;
                const { head, tail } = last.cuts;
                if (Math.abs(rk - head) <= band && tail > head) {
                    boundary.push({ row: r, rank: rk, line: 'head', inside: rk <= head, gap: Math.abs(rk - head) });
                    r.tags.push(rk <= head ? '头部边缘' : '差一点进头部');
                } else if (Math.abs(rk - tail) <= band && tail > head) {
                    boundary.push({ row: r, rank: rk, line: 'tail', inside: rk > tail, gap: Math.abs(rk - tail) });
                    r.tags.push(rk > tail ? '刚进尾部' : '尾部边缘');
                }
            });
            boundary.sort((a, b) => a.rank - b.rank);
            boundary.band = band;
        }

        // 缺考 / 缺排名：最近一次没有名次，但之前有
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
            rows.forEach((r) => {
                const s = r.steps.find((x) => x.to === i && x.from === i - 1);
                if (s && (s.kind === 'bigUp' || s.kind === 'bigDown')) bigEvents.push({ row: r, step: s });
            });
        }
        bigEvents.sort((a, b) => b.step.to - a.step.to || Math.abs(b.step.r) - Math.abs(a.step.r));
        rows.forEach((r) => {
            const s = r.steps.find((x) => x.to === K - 1);
            if (s && s.kind === 'bigUp') r.tags.unshift('最近大幅进步');
            if (s && s.kind === 'bigDown') r.tags.unshift('最近大幅退步');
        });

        const pick = (t) => rows.filter((r) => r.trend === t);
        const lists = {
            creepUp: pick('up').filter((r) => r.creep),
            creepDown: pick('down').filter((r) => r.creep),
            trendUp: pick('up'),
            trendDown: pick('down'),
            volatile: pick('volatile'),
            stable: pick('stable'),
            spikes: rows.filter((r) => r.spike),
            boundary,
            missing,
            bigEvents
        };
        ['trendUp', 'trendDown', 'creepUp', 'creepDown'].forEach((k) => lists[k].sort((a, b) => Math.abs(b.net.r) - Math.abs(a.net.r)));

        return {
            basis,
            basisLabel: basis === 'grade' ? '年级排名' : '班级排名',
            all: all.map((x) => x.exam),
            off: Array.from(off),
            exams: exams.map((x) => x.exam),
            skipped: skipped.map((x) => x.exam),
            anyGrade,
            size,
            sizeEstimated,
            cuts: cutsGrade,
            perExam,
            rows,
            stepSummary,
            cumulative,
            transitions,
            lists,
            T
        };
    }

    // 趋势、大起大落、偶发失常 / 超常、稳定（至少 3 次有名次）
    function analyzeTrend(row, basis) {
        const pts = row.pts;
        if (pts.length < 3 || !row.net) return;
        const minAbs = T.minAbs[basis];
        // 相邻两个有名次的点之间（中间缺考的跳过）
        const segs = [];
        for (let k = 1; k < pts.length; k++) segs.push(classifyStep(pts[k - 1].rk, pts[k].rk, basis));
        const netR = row.net.r;
        const dir = Math.sign(netR);
        const against = segs.filter((s) => s.kind !== 'flat' && Math.sign(s.r) === -dir).length;
        const allowAgainst = Math.floor(segs.length / 3);
        const isTrend = Math.abs(netR) >= ln(T.trendRatio) && Math.abs(row.net.d) >= minAbs && against <= allowAgainst;
        const anyBig = segs.some((s) => s.kind === 'bigUp' || s.kind === 'bigDown');
        const meanAbs = segs.reduce((a, s) => a + Math.abs(s.r), 0) / segs.length;
        const hasUp = segs.some((s) => s.kind === 'smallUp' || s.kind === 'bigUp');
        const hasDown = segs.some((s) => s.kind === 'smallDown' || s.kind === 'bigDown');

        let spikeTag = null;
        // 偶发失常 / 超常：某一次明显偏离，其余几次彼此很接近
        let best = null;
        pts.forEach((p, idx) => {
            const others = pts.filter((_, j) => j !== idx).map((q) => ln(q.rk));
            const m = median(others);
            const spread = Math.max(...others.map((v) => Math.abs(v - m)));
            const dev = ln(p.rk) - m;
            const typical = Math.exp(m);
            if (spread <= ln(T.spikeCalm) && Math.abs(dev) >= ln(T.spikeRatio) && Math.abs(p.rk - typical) >= minAbs) {
                if (!best || Math.abs(dev) > Math.abs(best.dev)) best = { i: p.i, rank: p.rk, typical: Math.round(typical), dev, last: idx === pts.length - 1 };
            }
        });
        if (best) {
            best.type = best.dev > 0 ? 'low' : 'high';    // low = 失常（名次变差）
            row.spike = best;
            spikeTag = best.last ? (best.type === 'low' ? '最近一次失常？' : '最近一次超常？') : (best.type === 'low' ? '偶发失常' : '偶发超常');
        }

        if (isTrend) {
            row.trend = dir > 0 ? 'up' : 'down';
            row.creep = !anyBig;
            row.tags.push(row.creep ? (dir > 0 ? '小步累积进步' : '小步累积退步') : (dir > 0 ? '持续进步' : '持续退步'));
        } else if (meanAbs >= ln(T.volatileRatio) && hasUp && hasDown && !(row.spike && !row.spike.last)) {   // 中间某一次失常 / 超常造成的起落，归到「偶发」，不算大起大落
            row.trend = 'volatile';
            row.tags.push('大起大落');
        } else if (segs.every((s) => Math.abs(s.r) < ln(1.1) || s.kind === 'flat') && Math.abs(netR) < ln(1.1)) {
            row.trend = 'stable';
        }

        if (spikeTag) row.tags.push(spikeTag);
    }

    function summarizeSteps(from, to, steps, basis) {
        const count = { bigUp: 0, smallUp: 0, flat: 0, smallDown: 0, bigDown: 0 };
        let sumSmall = 0;
        let sumBig = 0;
        steps.forEach((s) => {
            count[s.kind]++;
            if (s.kind === 'bigUp' || s.kind === 'bigDown') sumBig += s.d; else sumSmall += s.d;
        });
        const rs = steps.map((s) => s.r);
        const medianR = rs.length ? median(rs) : 0;
        const mad = rs.length ? median(rs.map((v) => Math.abs(v - medianR))) : 0;
        return { from, to, n: steps.length, count, sumSmall, sumBig, medianR, mad, basis };
    }

    function transition(rows, a, b) {
        const m = [[[], [], []], [[], [], []], [[], [], []]];
        rows.forEach((r) => {
            const s1 = r.segs[a];
            const s2 = r.segs[b];
            if (s1 == null || s2 == null) return;
            m[s1][s2].push(r);
        });
        return { from: a, to: b, matrix: m };
    }

    // 「前进 / 后退 N 名」
    function deltaText(d) {
        if (!d) return '持平';
        return d > 0 ? `前进 ${d} 名` : `后退 ${-d} 名`;
    }
    // 变化幅度（百分比，相对旧名次）
    function pctText(oldRank, newRank) {
        if (!oldRank || !newRank) return '';
        const p = Math.round(((oldRank - newRank) / oldRank) * 100);
        return p > 0 ? `↑${p}%` : p < 0 ? `↓${-p}%` : '0%';
    }

    window.ExamAnalysis = { analyze, classifyStep, segmentOf, deltaText, pctText, median, SEG_LABELS, KIND_LABELS, T };
})();
