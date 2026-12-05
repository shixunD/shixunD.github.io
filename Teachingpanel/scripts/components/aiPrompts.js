// aiPrompts.js —— 导入弹窗标题栏「复制AI处理prompt」按钮用的 prompt 文本 + 复制到剪贴板
// 全局命名空间：window.AiPrompts
// 用户把照片 / 网页截图 / 杂乱数据连同 prompt 交给 AI，AI 整理成导入框能直接识别的格式。
// prompt 里的格式规则必须和解析代码一致：成绩 = ExamModel.parseTxt，名单 = AppState.bulkAddStudents。
// 改了解析规则就同步改这里的文字（docs/exams.md、Handbook 同样）。

(function () {
    'use strict';

    const SCORE_IMPORT = `你是数据整理助手。我会给你一份考试成绩，可能是照片、网页截图，或者从别处复制来的杂乱文字。请把它整理成我的学情看板能直接导入的格式。

输出格式：每个学生一行，依次是「姓名 成绩 班级排名 年级排名」，用一个半角空格分隔。不要表头、序号或其他文字。
例子：
杨迪 101 3 25
罗门 103 1 NA
王小明 88.5 12 140

规则：
1.姓名：写全名，中间不加空格，去掉学号、班级等其他信息。如果我同时给了班级名单，姓名写法以名单为准。
2.成绩：只写数字，可以带小数（如88.5），去掉「分」等单位。0分照写0。
3.班级排名：正整数，必须有。原始数据里没有班级排名时，按这份成绩从高到低排，同分同名次，下一名跳号（如1、2、2、4），并在最后告诉我排名是你算的。
4.年级排名：正整数。原始数据里没有就写NA。
5.缺考或没有成绩的学生：不要写进去。
6.小题分、其他科目等多余的列一律去掉。如果有多个分数，不确定该用哪一个，先问我，不要自己选。
7.看不清或拿不准的（字迹模糊、数字可能认错、姓名可能有错别字）：不要猜，也不要放进结果里，在结果下面单独列「待确认」，写明是哪一行、哪里拿不准。
8.把确定的结果放在一个代码块里，代码块里只有数据行；待确认和说明写在代码块外面。`;

    const ROSTER_IMPORT = `你是数据整理助手。我会给你一份学生名单，可能是照片、网页截图，或者从表格、网页里复制来的杂乱文字。请把它整理成我的学情看板能直接导入的格式。

输出格式：每个学生一行「学号 姓名」，用一个半角空格分隔。不要表头或其他文字。
例子：
01 杨迪
02 罗门
15 王小明

规则：
1.学号：只能是纯数字，1到9写成01到09。原学号里有字母或符号（如A12、2024-15）时不要自己改，列进「待确认」。
2.原始数据里没有学号：只写姓名，一行一个，不要自己编学号（看板会接着现有最大学号自动编号）。有的有学号、有的没有，也是有就写、没有就只写姓名。
3.姓名：写全名，中间不加空格。
4.按学号从小到大排，没有学号的放最后，保持原来的顺序。
5.去掉表头、班级、性别、电话等其他信息。
6.同一个名字出现两次：只保留一次，并在「待确认」里告诉我（看板会跳过重名学生）。
7.看不清或拿不准的：不要猜，也不要放进结果里，在结果下面单独列「待确认」，写明哪里拿不准。
8.把确定的结果放在一个代码块里，代码块里只有数据行；待确认和说明写在代码块外面。`;

    // 复制文本：优先 Clipboard API，不可用 / 被拒时退回隐藏 textarea + execCommand
    async function copyText(text) {
        try {
            if (navigator.clipboard && navigator.clipboard.writeText) {
                await navigator.clipboard.writeText(text);
                return true;
            }
        } catch (e) { /* 走下面的兜底 */ }
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.top = '-1000px';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        let ok = false;
        try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
        ta.remove();
        return ok;
    }

    async function copy(text) {
        if (await copyText(text)) Toast.success('已复制AI处理prompt');
        else Toast.error('复制失败，请检查浏览器的剪贴板权限');
    }

    // Modal.open 的 headerButtons 项：{ label, title, onClick }
    function headerButton(text) {
        return { label: '复制AI处理prompt', title: '复制给 AI 的整理说明：把照片、截图或杂乱数据整理成这里能导入的格式', onClick: () => copy(text) };
    }

    window.AiPrompts = { SCORE_IMPORT, ROSTER_IMPORT, copy, copyText, headerButton };
})();
