// state.js —— 数据模型核心：IndexedDB 持久化、订阅广播、班级/学生/设置/快捷词、导入导出的迁移与校验
// 全局命名空间：window.AppState
//
// 整个应用只有这一份 state（单一数据源），所有修改必须走 AppState 暴露的方法（或业务模型通过 _commit），
// 由 _commit 负责持久化 + 广播给订阅者重绘页面。作业/背诵/考试的业务方法在 scripts/models/*.js。
//
// 数据结构（详见 PROJECT.md「数据模型」）：
//   classes[]   { id, name }
//   students[]  { id, classId, name, studentNo, note, joinedOn?, status?, statusOn?, outOf? }     姓名在同一班级内唯一（含已转出/休学的）
//               joinedOn = 入班日期（中途转入；这天之前的作业不算他的）；status = 'out' 转出 | 'leave' 休学（没有 = 在读），statusOn = 设为该状态的日期
//               outOf? = { hw?, rec?, exam?: 日期 } 只转出某几类（1.54.0；三类全转 = status 'out'）
//               三个都是可选字段（1.33.0），不升 schema：.db 里落在 students.extra，旧版本读到也不会丢
//   homework[]  { id, classId, date, title, note, createdAt, records: { [studentId]: {status, comment, madeUpAt} } }
//   recRounds[] { id, classId, title, content, createdAt, archived, order? }   order：手动拖动排序后才有（可选，无需迁移）
//   recChecks[] { id, roundId, studentId, date, result, note, createdAt }          （v4 起不再有 nextDates）
//   recPlans[]  { id, roundId, studentId, date, createdAt }   计划某天背诵（还没检查），检查后自动消耗
//   exams[]     { id, classId, name, date, fullScore, createdAt, scores: { [studentId]: number }, classRanks?: { [studentId]: number }, gradeRanks?: { [studentId]: number }, gradeTotal?: number（年级参考总人数，选填，1.57.0，无需迁移） }
//   remarks[]   { id, studentId, date, text, photoIds?, createdAt }   「其他」页：对学生的学情记录（v5 新增）
//   sideGroups[] { id, classId, kind:'hw'|'rec', title, collapsed, order?, createdAt }   作业/背诵侧栏的分组夹（v6 新增）；作业/轮次上可选 groupId、order
//   notes[]     { id, title, html, photoIds, createdAt, updatedAt, groupId?, order? }   笔记页（v7 新增，全班级共用，不带 classId）；文件夹用 sideGroups kind:'note'（classId 为空串）
//   settings    { reminderNotify, passPercent, quickPhrases: { homework[], recitation[] } }

(function () {
    'use strict';

    const DB_NAME = 'teaching-panel-db';
    const DB_VERSION = 2;               // v2（1.14.0）：新增 photos 存储
    const STORE_NAME = 'app-state';
    const PHOTO_STORE = 'photos';       // 照片单独存放（key = 照片 id，value = { blob, createdAt }），不进 state 整份存储；1.39.0 起录音也放这里（id 以 au_ 开头）
    const STATE_KEY = 'main';

    const SCHEMA_VERSION = 8;
    const APP_ID = 'TeachingPanel';

    const DEFAULT_SETTINGS = {
        // 打开应用时若有到期/逾期的背诵复查，是否额外弹系统通知（需用户授权 Notification）
        reminderNotify: false,
        // 考试统计的及格线（占满分的百分比）
        passPercent: 60
    };

    // comment 快捷词：作业、背诵各一套，主页可编辑
    const DEFAULT_QUICK_PHRASES = {
        homework: [],
        recitation: ['复习体系混乱', '复习体系有条理', '书写有一定问题', '格式需要改善']
    };
    const PHRASE_KINDS = Object.keys(DEFAULT_QUICK_PHRASES);

    const COLLECTIONS = ['classes', 'students', 'homework', 'recRounds', 'recChecks', 'recPlans', 'exams', 'remarks', 'sideGroups', 'notes'];

    let state = emptyState();
    let db = null;
    let dbReadyPromise = null;
    const listeners = [];
    // 数据变化监听（备份提醒用，见 backupReminder.js）：fn(kind)，kind = 'edit'（改了数据）| 'replace'（导入 / 云端恢复整体替换）
    // 与 subscribe 分开：subscribe 是"要重绘"，这里是"数据真的变了"（切换班级这种界面状态不算）
    const changeListeners = [];
    function onDataChange(fn) { changeListeners.push(fn); }
    function emitChange(kind) {
        changeListeners.forEach((fn) => {
            try { fn(kind); } catch (e) { console.error('[AppState] change listener error', e); }
        });
    }

    function emptyState() {
        return {
            schemaVersion: SCHEMA_VERSION,
            classes: [], students: [],
            homework: [], recRounds: [], recChecks: [], recPlans: [], exams: [], remarks: [], sideGroups: [], notes: [],
            activeClassId: null,
            settings: defaultSettings()
        };
    }

    function defaultSettings() {
        return Object.assign({}, DEFAULT_SETTINGS, { quickPhrases: JSON.parse(JSON.stringify(DEFAULT_QUICK_PHRASES)) });
    }

    // ---------- IndexedDB ----------

    function openDb() {
        if (dbReadyPromise) return dbReadyPromise;
        dbReadyPromise = new Promise((resolve, reject) => {
            const req = indexedDB.open(DB_NAME, DB_VERSION);
            req.onupgradeneeded = () => {
                const database = req.result;
                if (!database.objectStoreNames.contains(STORE_NAME)) database.createObjectStore(STORE_NAME);
                if (!database.objectStoreNames.contains(PHOTO_STORE)) database.createObjectStore(PHOTO_STORE);
            };
            req.onsuccess = () => { db = req.result; resolve(db); };
            req.onerror = () => reject(req.error);
        });
        return dbReadyPromise;
    }

    function idbGet(key) {
        return openDb().then((database) => new Promise((resolve, reject) => {
            const tx = database.transaction(STORE_NAME, 'readonly');
            const req = tx.objectStore(STORE_NAME).get(key);
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        }));
    }

    function idbSet(key, value) {
        return openDb().then((database) => new Promise((resolve, reject) => {
            const tx = database.transaction(STORE_NAME, 'readwrite');
            tx.objectStore(STORE_NAME).put(value, key);
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error);
        }));
    }

    // ---------- 照片（IndexedDB 单独的 photos 存储） ----------
    // 记录（作业登记 / 背诵检查 / 其他记录）只存 photoIds: string[]，照片本体在这里。
    // 1.39.0 起录音也存在这里（记录上是 audioIds: string[]，blob.type 是 audio/…）：.db 的 photos 表、导入导出、清理都和照片一起走。
    // 没有任何记录引用的照片由 gcPhotos() 清理（刚存进去不满 1 分钟的不动，避免"先存照片、后提交记录"之间被误删）。

    function photoTx(mode, fn) {
        return openDb().then((database) => new Promise((resolve, reject) => {
            const tx = database.transaction(PHOTO_STORE, mode);
            const store = tx.objectStore(PHOTO_STORE);
            let result;
            fn(store, (v) => { result = v; });
            tx.oncomplete = () => resolve(result);
            tx.onerror = () => reject(tx.error);
            tx.onabort = () => reject(tx.error);
        }));
    }
    function reqValue(req, set) { req.onsuccess = () => set(req.result); }

    function photoPut(id, blob, createdAt) {
        return photoTx('readwrite', (store) => { store.put({ blob, createdAt: createdAt || Date.now() }, id); });
    }
    function photoGet(id) {
        return photoTx('readonly', (store, set) => reqValue(store.get(id), set)).then((rec) => (rec ? rec.blob : null));
    }
    // 全部照片 [{ id, blob, createdAt }]，导出 .db 用
    function photoList() {
        return photoTx('readonly', (store, set) => {
            const keysReq = store.getAllKeys();
            const valsReq = store.getAll();
            valsReq.onsuccess = () => set(keysReq.result.map((id, i) => Object.assign({ id }, valsReq.result[i])));
        });
    }
    function photoClear() { return photoTx('readwrite', (store) => { store.clear(); }); }

    function collectPhotoIds(s) {
        const ids = new Set();
        const add = (list) => (Array.isArray(list) ? list : []).forEach((id) => ids.add(id));
        s.homework.forEach((h) => Object.keys(h.records || {}).forEach((sid) => {
            const rec = h.records[sid];
            if (rec) { add(rec.photoIds); add(rec.audioIds); }
        }));
        [s.recChecks, s.remarks, s.notes].forEach((list) => list.forEach((x) => { add(x.photoIds); add(x.audioIds); }));
        return ids;
    }

    async function gcPhotos() {
        const keys = await photoTx('readonly', (store, set) => reqValue(store.getAllKeys(), set));
        const refs = collectPhotoIds(state);
        const orphans = keys.filter((k) => !refs.has(k));
        if (!orphans.length) return;
        await photoTx('readwrite', (store) => {
            orphans.forEach((k) => {
                store.get(k).onsuccess = (e) => {
                    const rec = e.target.result;
                    if (rec && Date.now() - (rec.createdAt || 0) > 60000) store.delete(k);
                };
            });
        });
    }

    // ---------- 迁移 / 规范化 ----------
    // load() 与 replaceState()（本地导入、云端恢复共用）两处都必须经过 normalize()，
    // 否则旧版本数据/旧版本导出的备份文件会解析失败被兜底成空状态，表现为"数据凭空消失"。

    // 按 schemaVersion 逐级升级，不要直接改旧字段语义。没有 schemaVersion 的数据视为 v1
    function migrate(raw) {
        const data = Object.assign({}, raw);
        const from = Number(data.schemaVersion) || 1;
        if (from < 2) {
            // v1 -> v2：取消"科目"功能，删除 subjects 列表和各记录上的 subjectId
            delete data.subjects;
            ['homework', 'recRounds', 'exams'].forEach((key) => {
                if (Array.isArray(data[key])) data[key].forEach((x) => { if (x && typeof x === 'object') delete x.subjectId; });
            });
        }
        // v2 -> v3：新增 recPlans（背诵计划）。无需转换，normalize() 会把缺失的集合补成空数组
        if (from < 4) {
            // v3 -> v4："需重新过关 / 未过关"不再带复查日期——把每条检查记录上的 nextDates 转成背诵计划，再删掉 nextDates。
            // 计划的 createdAt 用原检查记录的 createdAt：之后登记的、日期 >= 计划日的检查会让它算完成（与 isPlanDone 规则一致）
            const plans = Array.isArray(data.recPlans) ? data.recPlans.slice() : [];
            const has = new Set(plans.map((p) => `${p.roundId}|${p.studentId}|${p.date}`));
            (Array.isArray(data.recChecks) ? data.recChecks : []).forEach((c) => {
                if (!c || typeof c !== 'object') return;
                (Array.isArray(c.nextDates) ? c.nextDates : []).forEach((date) => {
                    const key = `${c.roundId}|${c.studentId}|${date}`;
                    if (!date || has.has(key)) return;
                    has.add(key);
                    plans.push({ id: Utils.uid('plan'), roundId: c.roundId, studentId: c.studentId, date, createdAt: c.createdAt || 0 });
                });
                delete c.nextDates;
            });
            data.recPlans = plans;
        }
        // v4 -> v5：新增 remarks（「其他」页的学情记录）。无需转换，normalize() 会把缺失的集合补成空数组
        // v5 -> v6：新增 sideGroups（作业/背诵侧栏分组夹）。无需转换，normalize() 会把缺失的集合补成空数组
        // v6 -> v7：新增 notes（笔记页，全班级共用）及 sideGroups 的 kind:'note'。无需转换，normalize() 会把缺失的集合补成空数组
        // v7 -> v8（1.39.0）：作业登记 / 背诵检查 / 其他记录 / 笔记新增可选字段 audioIds（录音）。无需转换，没有就是没录音
        data.schemaVersion = SCHEMA_VERSION;
        return data;
    }

    const isDateStr = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
    // 学生的非在读状态（转出 / 休学）：不出现在登记、统计、导出里，但所有历史记录保留，可随时恢复在读
    const STUDENT_STATUS = { out: '转出', leave: '休学' };
    // 按类别转出（1.54.0）：student.outOf = { hw?: 日期, rec?: 日期, exam?: 日期 }，只转出其中某几类。
    // 转出的那类不再出现在该类的登记、统计、导出里，其他类照常；三类全选 = 原来的整体转出（status 'out'，删掉 outOf）。
    // 可选字段，旧数据没有 = 没有按类别转出，不升 schema（同 joinedOn / status）
    const OUT_CATS = { hw: '作业', rec: '背诵', exam: '考试' };
    const OUT_CAT_KEYS = Object.keys(OUT_CATS);

    // outOf 只留合法的类别和日期；为空、或整体已转出 / 休学时删掉
    function cleanOutOf(stu) {
        const src = stu.outOf;
        const out = {};
        if (src && typeof src === 'object' && !stu.status) {
            OUT_CAT_KEYS.forEach((k) => { if (src[k]) out[k] = isDateStr(src[k]) ? src[k] : Utils.today(); });
        }
        if (Object.keys(out).length && Object.keys(out).length < OUT_CAT_KEYS.length) stu.outOf = out;
        else {
            delete stu.outOf;
            if (Object.keys(out).length === OUT_CAT_KEYS.length) { stu.status = 'out'; stu.statusOn = Object.values(out).sort().pop(); }
        }
    }

    function normalize(raw) {
        const data = migrate(raw || {});
        const out = emptyState();
        COLLECTIONS.forEach((key) => {
            out[key] = Array.isArray(data[key]) ? data[key].filter((x) => x && typeof x === 'object' && x.id) : [];
        });
        out.settings = Object.assign(defaultSettings(), data.settings || {});
        out.settings.quickPhrases = normalizePhrases(data.settings && data.settings.quickPhrases);
        out.activeClassId = data.activeClassId || null;

        out.students.forEach((s) => {
            s.name = String(s.name || '').trim();
            s.studentNo = Utils.normalizeStudentNo(s.studentNo);   // 1.51.0：旧数据 / 导入的 1-9 补成 01-09
            s.note = s.note || '';
            if (!isDateStr(s.joinedOn)) delete s.joinedOn;
            if (!STUDENT_STATUS[s.status]) { delete s.status; delete s.statusOn; }
            cleanOutOf(s);
        });
        out.homework.forEach((h) => { if (!h.records || typeof h.records !== 'object') h.records = {}; });
        out.sideGroups = out.sideGroups.filter((g) => g.kind === 'hw' || g.kind === 'rec' || g.kind === 'note');
        out.notes.forEach((n) => {
            n.title = String(n.title || '');
            n.html = String(n.html || '');
            if (!Array.isArray(n.photoIds)) n.photoIds = [];
            if (!Array.isArray(n.audioIds)) n.audioIds = [];
        });
        // 录音 id 列表：不是数组的（损坏的数据）直接去掉
        const fixAudio = (x) => { if (x && x.audioIds !== undefined && !Array.isArray(x.audioIds)) delete x.audioIds; };
        out.homework.forEach((h) => Object.keys(h.records).forEach((sid) => fixAudio(h.records[sid])));
        out.recChecks.forEach(fixAudio);
        out.remarks.forEach(fixAudio);
        out.sideGroups.forEach((g) => { g.title = String(g.title || '分组'); g.collapsed = !!g.collapsed; });
        out.exams.forEach((e) => { if (!e.scores || typeof e.scores !== 'object') e.scores = {}; });

        ensureDefaults(out);
        return out;
    }

    // 快捷词深合并：缺哪一组补默认值，非字符串/空串/重复项过滤掉
    function normalizePhrases(raw) {
        const out = {};
        PHRASE_KINDS.forEach((kind) => {
            const list = raw && Array.isArray(raw[kind]) ? raw[kind] : DEFAULT_QUICK_PHRASES[kind];
            out[kind] = Array.from(new Set(list.filter((x) => typeof x === 'string').map((x) => x.trim()).filter(Boolean)));
        });
        return out;
    }

    function ensureDefaults(s) {
        if (s.classes.length === 0) s.classes.push({ id: Utils.uid('cls'), name: '默认班级' });
        if (!s.classes.some((c) => c.id === s.activeClassId)) s.activeClassId = s.classes[0].id;
    }

    // 校验导入文件/云端备份是否是本应用的数据。顶层结构变化时必须同步更新这里，并兼容旧版本导出的文件
    function validateSnapshot(obj) {
        return !!obj && typeof obj === 'object' && Array.isArray(obj.classes) && Array.isArray(obj.students);
    }

    // ---------- 读写核心 ----------

    async function load() {
        let saved = null;
        try {
            saved = await idbGet(STATE_KEY);
        } catch (e) {
            console.error('[AppState] 读取 IndexedDB 失败', e);
        }
        state = normalize(saved);
        if (!saved) await persist();
    }

    function persist() {
        return idbSet(STATE_KEY, state).catch((e) => {
            console.error('[AppState] 保存失败', e);
            if (window.Toast) Toast.error('保存失败：' + (e && e.message ? e.message : e));
        });
    }

    function notify() {
        listeners.forEach((fn) => {
            try { fn(state); } catch (e) { console.error('[AppState] listener error', e); }
        });
    }

    // 业务模型修改数据的唯一入口：mutator 直接修改 state，之后统一持久化 + 广播
    // opts.uiOnly：只是界面状态（如切换当前班级），不算"数据有改动"，不触发备份提醒
    async function commit(mutator, opts) {
        const result = mutator(state);
        await persist();
        if (!(opts && opts.uiOnly)) emitChange('edit');
        notify();
        gcPhotos().catch((e) => console.warn('[AppState] 清理照片失败', e));
        return result;
    }

    function subscribe(fn) { listeners.push(fn); }
    function getState() { return state; }

    function exportSnapshot() {
        return Object.assign({ app: APP_ID, exportedAt: new Date().toISOString() }, JSON.parse(JSON.stringify(state)));
    }

    async function replaceState(data) {
        if (!validateSnapshot(data)) throw new Error('数据格式无效（缺少 classes/students 字段）');
        const photos = Array.isArray(data._photos) ? data._photos : [];
        const next = normalize(JSON.parse(JSON.stringify(Object.assign({}, data, { _photos: undefined }))));
        delete next.app;
        delete next.exportedAt;
        delete next._photos;
        // 导入 = 整体替换：照片也以导入文件为准（旧版本的 .db 没有照片，等于清空）
        // 顺序：先写入导入的照片 → 再保存状态 → 最后才删掉不在导入文件里的旧照片。
        // 这样中途失败（磁盘满、照片损坏等）时，原有数据和照片都还在，不会出现"状态没换但照片已清空"。
        const keep = new Set();
        for (const p of photos) { await photoPut(p.id, p.blob, p.createdAt); keep.add(p.id); }
        const prev = state;
        state = next;
        try {
            await idbSet(STATE_KEY, state);
        } catch (e) {
            state = prev;
            throw new Error('保存失败：' + (e && e.message ? e.message : e));
        }
        const keys = await photoTx('readonly', (store, set) => reqValue(store.getAllKeys(), set));
        const stale = keys.filter((k) => !keep.has(k));
        if (stale.length) await photoTx('readwrite', (store) => { stale.forEach((k) => store.delete(k)); });
        emitChange('replace');
        notify();
    }

    // ---------- 班级 ----------

    function getClasses() { return state.classes; }
    function getActiveClass() { return state.classes.find((c) => c.id === state.activeClassId) || state.classes[0]; }
    function getActiveClassId() { return getActiveClass().id; }

    function addClass(name) {
        return commit((s) => {
            const cls = { id: Utils.uid('cls'), name };
            s.classes.push(cls);
            s.activeClassId = cls.id;
            return cls;
        });
    }

    function renameClass(id, name) {
        return commit((s) => {
            const cls = s.classes.find((c) => c.id === id);
            if (cls) cls.name = name;
        });
    }

    // 删除班级：连带删除该班级的学生和所有作业/背诵/考试记录
    function removeClass(id) {
        return commit((s) => {
            if (s.classes.length <= 1) return;
            const roundIds = new Set(s.recRounds.filter((r) => r.classId === id).map((r) => r.id));
            s.classes = s.classes.filter((c) => c.id !== id);
            const studentIds = new Set(s.students.filter((x) => x.classId === id).map((x) => x.id));
            s.students = s.students.filter((x) => x.classId !== id);
            s.remarks = s.remarks.filter((x) => !studentIds.has(x.studentId));
            s.homework = s.homework.filter((x) => x.classId !== id);
            s.recRounds = s.recRounds.filter((x) => x.classId !== id);
            s.recChecks = s.recChecks.filter((x) => !roundIds.has(x.roundId));
            s.recPlans = s.recPlans.filter((x) => !roundIds.has(x.roundId));
            s.exams = s.exams.filter((x) => x.classId !== id);
            s.sideGroups = s.sideGroups.filter((x) => x.classId !== id);
            if (s.activeClassId === id) s.activeClassId = s.classes[0].id;
        });
    }

    function switchClass(id) {
        return commit((s) => {
            if (s.classes.some((c) => c.id === id)) s.activeClassId = id;
        }, { uiOnly: true });
    }

    // ---------- 学生（均指当前激活班级） ----------

    // 当前班级的在读学生（登记、统计、导出都用它）。opts.all = true 时连已转出 / 休学的也返回（名单页、查重、编学号用）
    // opts.cat = 'hw' | 'rec' | 'exam'：再去掉只转出了这一类的学生（1.54.0，作业 / 背诵 / 考试各自的页面和统计用）
    function getStudents(opts) {
        const classId = getActiveClassId();
        const all = !!(opts && opts.all);
        const cat = opts && opts.cat;
        return state.students.filter((x) => x.classId === classId && (all || !x.status) && !(cat && isOutOf(x, cat))).sort(Utils.compareStudentNo);
    }

    // 该生是否已转出 cat 这一类（整体转出 / 休学的算全部转出）
    function isOutOf(stu, cat) {
        if (!stu) return false;
        if (stu.status) return true;
        return !!(stu.outOf && stu.outOf[cat]);
    }

    // 按类别转出：cats = 要转出的类别 key 数组。三类全选 = 整体转出；空数组 = 恢复在读（各类都计入）。
    // 已经转出的类别保留原来的日期，新转出的记今天。只改状态，不删任何记录
    function setStudentOutCats(id, cats) {
        const want = OUT_CAT_KEYS.filter((k) => (cats || []).includes(k));
        return commit(() => {
            const stu = getStudent(id);
            if (!stu) return;
            const prev = stu.outOf || {};
            if (want.length === OUT_CAT_KEYS.length) { stu.status = 'out'; stu.statusOn = Utils.today(); delete stu.outOf; return; }
            delete stu.status; delete stu.statusOn;
            if (!want.length) { delete stu.outOf; return; }
            const next = {};
            want.forEach((k) => { next[k] = prev[k] || Utils.today(); });
            stu.outOf = next;
        });
    }

    // 当前班级已转出 / 休学的学生
    function getInactiveStudents() {
        const classId = getActiveClassId();
        return state.students.filter((x) => x.classId === classId && x.status).sort(Utils.compareStudentNo);
    }

    // 转出 / 休学 / 恢复在读（status = 'out' | 'leave' | null）。只改状态，不删任何记录
    function setStudentStatus(id, status) {
        if (status && !STUDENT_STATUS[status]) return Promise.reject(new Error('未知的学生状态'));
        return commit(() => {
            const stu = getStudent(id);
            if (!stu) return;
            if (status) { stu.status = status; stu.statusOn = Utils.today(); }
            else { delete stu.status; delete stu.statusOn; }
            delete stu.outOf;   // 整体转出 / 恢复在读都清掉按类别转出
        });
    }

    function cleanJoinedOn(v) {
        const t = String(v || '').trim();
        if (!t) return '';
        if (!isDateStr(t)) throw new Error('入班日期格式应为 YYYY-MM-DD');
        return t;
    }

    function getStudent(id) { return state.students.find((x) => x.id === id) || null; }

    function findStudentByName(name) {
        const classId = getActiveClassId();
        return state.students.find((x) => x.classId === classId && x.name === name) || null;
    }

    function assertUniqueName(name, exceptId) {
        if (!name) throw new Error('姓名不能为空');
        const dup = findStudentByName(name);
        if (dup && dup.id !== exceptId) throw new Error(`本班已有同名学生「${name}」，姓名需唯一（可加后缀区分，如 张三B）`);
    }

    // data.joinedOn（可选）：入班日期，空 = 从一开始就在班里
    function addStudent(data) {
        const name = String(data.name || '').trim();
        assertUniqueName(name);
        const joinedOn = cleanJoinedOn(data.joinedOn);
        return commit((s) => {
            const stu = {
                id: Utils.uid('stu'),
                classId: getActiveClassId(),
                name,
                studentNo: Utils.normalizeStudentNo(data.studentNo),
                note: data.note || ''
            };
            if (joinedOn) stu.joinedOn = joinedOn;
            s.students.push(stu);
            return stu;
        });
    }

    // patch.joinedOn：传空串 = 清除入班日期
    function updateStudent(id, patch) {
        if (patch.name != null) {
            patch.name = String(patch.name).trim();
            assertUniqueName(patch.name, id);
        }
        if (patch.studentNo != null) patch.studentNo = Utils.normalizeStudentNo(patch.studentNo);
        const hasJoined = Object.prototype.hasOwnProperty.call(patch, 'joinedOn');
        const joinedOn = hasJoined ? cleanJoinedOn(patch.joinedOn) : '';
        delete patch.joinedOn;
        delete patch.status;      // 状态只能走 setStudentStatus
        delete patch.statusOn;
        delete patch.outOf;       // 按类别转出只能走 setStudentOutCats
        return commit(() => {
            const stu = getStudent(id);
            if (!stu) return;
            Object.assign(stu, patch);
            if (hasJoined) { if (joinedOn) stu.joinedOn = joinedOn; else delete stu.joinedOn; }
        });
    }

    // 删除学生：连带清除其所有作业/背诵/考试记录（只想不再出现在名单里、但保留记录的，用 setStudentStatus 转出 / 休学）
    function removeStudent(id) {
        return commit((s) => {
            s.students = s.students.filter((x) => x.id !== id);
            s.homework.forEach((h) => { delete h.records[id]; });
            s.recChecks = s.recChecks.filter((c) => c.studentId !== id);
            s.recPlans = s.recPlans.filter((p) => p.studentId !== id);
            s.remarks = s.remarks.filter((r) => r.studentId !== id);
            s.exams.forEach((e) => {
                delete e.scores[id];
                if (e.classRanks) delete e.classRanks[id];
                if (e.gradeRanks) delete e.gradeRanks[id];
            });
        });
    }

    // 批量添加：每行「学号 姓名」或「姓名 学号」或只有「姓名」（自动接在当前最大学号之后）
    // 返回 { added, skipped: [{line, reason}] }，同名学生跳过不覆盖
    function bulkAddStudents(text) {
        const lines = String(text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
        const existing = new Set(getStudents({ all: true }).map((x) => x.name));
        const parsed = lines.map((line) => {
            const parts = line.split(/[\s,，\t\u3000]+/).filter(Boolean);
            if (parts.length >= 2 && /^\d+$/.test(parts[0])) return { line, no: parts[0], name: parts.slice(1).join('') };
            if (parts.length >= 2 && /^\d+$/.test(parts[parts.length - 1])) return { line, no: parts[parts.length - 1], name: parts.slice(0, -1).join('') };
            return { line, no: null, name: parts.join('') };
        });
        // 自动编号要接在"现有学生 + 本次粘贴里显式写了学号的行"的最大值之后，避免和同批次后面的学号撞号
        const numeric = getStudents({ all: true }).map((x) => x.studentNo).concat(parsed.map((p) => p.no)).filter((n) => /^\d+$/.test(n || ''));
        let nextNo = numeric.reduce((m, n) => Math.max(m, Number(n)), 0) + 1;
        const toAdd = [];
        const skipped = [];

        parsed.forEach((p) => {
            if (existing.has(p.name)) { skipped.push({ line: p.line, reason: '姓名已存在' }); return; }
            existing.add(p.name);
            toAdd.push({ name: p.name, studentNo: Utils.normalizeStudentNo(p.no || String(nextNo++)) });
        });

        return commit((s) => {
            const classId = getActiveClassId();
            toAdd.forEach((x) => s.students.push({ id: Utils.uid('stu'), classId, name: x.name, studentNo: x.studentNo, note: '' }));
            return { added: toAdd.length, skipped };
        });
    }

    // ---------- 设置 ----------

    function updateSettings(patch) {
        return commit((s) => { Object.assign(s.settings, patch); });
    }

    // ---------- comment 快捷词（kind: 'homework' | 'recitation'） ----------

    function getQuickPhrases(kind) {
        return (state.settings.quickPhrases && state.settings.quickPhrases[kind]) || [];
    }

    function addQuickPhrase(kind, text) {
        const t = String(text || '').trim();
        if (!t) return Promise.reject(new Error('快捷词不能为空'));
        if (getQuickPhrases(kind).includes(t)) return Promise.reject(new Error('快捷词已存在'));
        return commit((s) => { s.settings.quickPhrases[kind].push(t); });
    }

    function updateQuickPhrase(kind, index, text) {
        const t = String(text || '').trim();
        if (!t) return Promise.reject(new Error('快捷词不能为空'));
        const list = getQuickPhrases(kind);
        if (list.some((p, i) => i !== index && p === t)) return Promise.reject(new Error('快捷词已存在'));
        return commit((s) => { s.settings.quickPhrases[kind][index] = t; });
    }

    function removeQuickPhrase(kind, index) {
        return commit((s) => { s.settings.quickPhrases[kind].splice(index, 1); });
    }

    // dir: -1 上移 / 1 下移
    function moveQuickPhrase(kind, index, dir) {
        return commit((s) => {
            const list = s.settings.quickPhrases[kind];
            const j = index + dir;
            if (j < 0 || j >= list.length) return;
            [list[index], list[j]] = [list[j], list[index]];
        });
    }

    window.AppState = {
        SCHEMA_VERSION,
        load, subscribe, onDataChange, getState, exportSnapshot, replaceState, validateSnapshot,
        _commit: commit, _emitChange: emitChange,
        photoPut, photoGet, photoList, gcPhotos,
        audioPut: photoPut, audioGet: photoGet,   // 录音和照片同一个存储
        getClasses, getActiveClass, getActiveClassId, addClass, renameClass, removeClass, switchClass,
        STUDENT_STATUS, OUT_CATS,
        getStudents, getInactiveStudents, getStudent, findStudentByName, addStudent, updateStudent, setStudentStatus, removeStudent, bulkAddStudents,
        isOutOf, setStudentOutCats,
        updateSettings, getQuickPhrases, addQuickPhrase, updateQuickPhrase, removeQuickPhrase, moveQuickPhrase
    };
})();
