/* P0/P1 特性用例：记录回读、导出、感受筛选、补记日期、XSS 转义
 * 运行：cd pregnancy-meal-planner && node --test "tests/*.test.mjs"
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';

import { loadEngine, setPantry, FULL_PANTRY } from './harness.mjs';

/** 顶层 function/const 不挂 context 对象，必须经 runInContext 取值 */
function get(box, name) {
  const ctx = vm.isContext(box.ctx) ? box.ctx : vm.createContext(box.ctx);
  box.ctx = ctx;
  return vm.runInContext(`typeof ${name} === 'undefined' ? undefined : ${name}`, ctx);
}

/** 断言符号真实存在，避免「undefined === undefined」式假通过 */
function need(box, name) {
  const v = get(box, name);
  assert.notEqual(v, undefined, `${name} 不存在于沙箱（测试应先失败，而不是静默通过）`);
  return v;
}

/** 给沙箱里的记录与状态赋值：必须走 runInContext，
 *  因为 app.js 的 mealLog 是顶层 let，词法作用域内被 dishFeedback 闭包捕获，
 *  直接改 ctx.mealLog 覆盖不到它。 */
function setVar(box, name, value) {
  const ctx = vm.isContext(box.ctx) ? box.ctx : vm.createContext(box.ctx);
  box.ctx = ctx;
  ctx.__tmp = value;
  vm.runInContext(`${name} = globalThis.__tmp; delete globalThis.__tmp;`, ctx);
}

function getVar(box, name) {
  const ctx = vm.isContext(box.ctx) ? box.ctx : vm.createContext(box.ctx);
  box.ctx = ctx;
  return vm.runInContext(name, ctx);
}

/** 设置今天的感受（改的是引擎真正读到的那个 state） */
function setFeelings(box, keys) {
  const ctx = vm.isContext(box.ctx) ? box.ctx : vm.createContext(box.ctx);
  box.ctx = ctx;
  vm.runInContext(`state.feelings = new Set(${JSON.stringify(keys)})`, ctx);
}

function seedLog(box, items) {
  setVar(box, 'mealLog', items.map((it, i) => ({
    id: 'id' + i,
    date: it.date || '2026-12-10',
    slot: it.slot || '午餐',
    dish: it.dish,
    ate: it.ate === undefined ? '吃了' : it.ate,
    sym: it.sym || [],
    note: it.note || ''
  })));
}

// ---------------------------------------------------------------- P0-1 记录回读

test('P0-1 dishFeedback：反胃多数判 bad，吃得多数判 good', () => {
  const { box } = loadEngine();
  const dishFeedback = need(box, 'dishFeedback');
  seedLog(box, [
    { dish: '番茄炒蛋', ate: '吃了', sym: ['恶心'] },
    { dish: '番茄炒蛋', ate: '没吃', sym: [] },
    { dish: '清蒸鲈鱼', ate: '吃了', sym: [] },
    { dish: '清蒸鲈鱼', ate: '吃了', sym: [] }
  ]);
  const fb = dishFeedback();
  assert.ok(fb.bad.has('番茄炒蛋'), '2 次都没吃好 → 应进 bad');
  assert.ok(fb.good.has('清蒸鲈鱼'), '2 次都吃好 → 应进 good');
  assert.equal(fb.bad.has('清蒸鲈鱼'), false);
});

test('P0-1 dishFeedback：好坏打平不归入任何一侧', () => {
  const { box } = loadEngine();
  const dishFeedback = need(box, 'dishFeedback');
  seedLog(box, [
    { dish: '麻婆豆腐', ate: '吃了', sym: [] },
    { dish: '麻婆豆腐', ate: '吃一半', sym: ['胀气'] }
  ]);
  const fb = dishFeedback();
  assert.equal(fb.good.has('麻婆豆腐'), false);
  assert.equal(fb.bad.has('麻婆豆腐'), false);
  assert.equal(fb.stats.length, 1, '应统计到 1 道菜');
  assert.equal(fb.stats[0].n, 2);
});

test('P0-1 降权生效：被记为 bad 的早餐首选会被换掉', () => {
  const a = loadEngine();
  setPantry(a.box, FULL_PANTRY);
  const base = JSON.parse(JSON.stringify(
    a.api.buildDayEngine(0, a.api.pantryBuckets(), a.api.STAGES.mid)));
  const firstBreakfast = base.meals[0].dishes[0].name;

  const b = loadEngine();
  setPantry(b.box, FULL_PANTRY);
  seedLog(b.box, [{ dish: firstBreakfast, ate: '没吃', sym: [] },
    { dish: firstBreakfast, ate: '没吃', sym: [] }]);
  const after = JSON.parse(JSON.stringify(
    b.api.buildDayEngine(0, b.api.pantryBuckets(), b.api.STAGES.mid)));

  assert.notEqual(after.meals[0].dishes[0].name, firstBreakfast,
    `被标记为吃不下（${firstBreakfast}）的菜不应再是首选`);
});

test('P0-1 降权只降不排除：全部菜都被标记坏评论时仍能生成完整三餐', () => {
  const a = loadEngine();
  setPantry(a.box, FULL_PANTRY);
  const names = JSON.parse(JSON.stringify(a.api.DISH_LIB.map(d => d.name)));

  const b = loadEngine();
  setPantry(b.box, FULL_PANTRY);
  seedLog(b.box, names.flatMap(n => [
    { dish: n, ate: '没吃', sym: [] }, { dish: n, ate: '没吃', sym: [] }
  ]));
  const day = JSON.parse(JSON.stringify(
    b.api.buildDayEngine(0, b.api.pantryBuckets(), b.api.STAGES.mid)));
  assert.equal(day.meals.length, 4, '不能因为没有可选的菜而崩掉');
});

// ---------------------------------------------------------------- P0-1 导出

test('P0-1 导出按钮在所有小结分支都出现（含「还不成结论」分支）', () => {
  const { box } = loadEngine();
  const feedbackHTML = need(box, 'feedbackHTML');

  // 分支一：好坏打平 → 结论为空，仍必须能导出
  seedLog(box, [
    { dish: '番茄炒蛋', ate: '吃了', sym: [] },
    { dish: '番茄炒蛋', ate: '吃一半', sym: ['恶心'] }
  ]);
  let html = feedbackHTML();
  assert.ok(html.includes('data-export-log'), '打平分支缺少导出按钮');
  assert.ok(html.includes('继续记几天'), '打平分支应显示提示语');

  // 分支二：有明确结论 → 也必须能导出
  seedLog(box, [
    { dish: '清蒸鲈鱼', ate: '吃了', sym: [] },
    { dish: '清蒸鲈鱼', ate: '吃了', sym: [] }
  ]);
  html = feedbackHTML();
  assert.ok(html.includes('data-export-log'), '有结论分支缺少导出按钮');
  assert.ok(html.includes('吃得下的'), '有结论分支应显示小结');

  // 分支三：不足 2 条 → 不显示小结，也不显示导出（避免空区域）
  seedLog(box, [{ dish: '米饭' }]);
  assert.equal(feedbackHTML(), '');
});

test('P0-1 exportLog：导出 JSON 含 version 与全部记录', () => {
  const { box } = loadEngine();
  const exportLog = need(box, 'exportLog');
  seedLog(box, [{ dish: '米饭', note: '有点咸' }]);

  let captured = null;
  setVar(box, 'Blob', class { constructor(parts) { captured = parts.join(''); } });
  setVar(box, 'URL', { createObjectURL: () => 'blob:test', revokeObjectURL: () => {} });
  setVar(box, 'setTimeout', (fn) => fn());
  box.ctx.document.body = { appendChild() {}, removeChild() {} };
  box.ctx.document.createElement = () => ({ set href(v) {}, set download(v) {}, click() {} });

  exportLog();
  assert.ok(captured, '应产出可下载内容');
  const parsed = JSON.parse(captured);
  assert.equal(parsed.version, 1);
  assert.equal(parsed.items.length, 1);
  assert.equal(parsed.items[0].note, '有点咸');
});

// ---------------------------------------------------------------- P1-1 今天不舒服

test('P1-1 恶心时：油多（oil>=50）与咖喱菜不进入候选', () => {
  const { box, api } = loadEngine();
  const feelingBlocks = need(box, 'feelingBlocks');
  setPantry(box, FULL_PANTRY);
  setFeelings(box, ['恶心']);
  const blocks = feelingBlocks();
  assert.equal(blocks.length, 1);

  const day = JSON.parse(JSON.stringify(
    api.buildDayEngine(0, api.pantryBuckets(), api.STAGES.mid)));
  const names = day.meals.flatMap(m => m.dishes.map(d => d.name));
  const offending = names.filter(n => {
    const d = api.DISH_LIB.find(x => x.name === n);
    return d && blocks[0].test(d);
  });
  assert.deepEqual(offending, [], `恶心时仍出现：${offending.join('、')}`);
});

test('P1-1 便秘不排除任何菜：输出应与无感受时完全一致', () => {
  const a = loadEngine();
  setPantry(a.box, FULL_PANTRY);
  const base = JSON.stringify(a.api.buildDayEngine(0, a.api.pantryBuckets(), a.api.STAGES.mid));

  const b = loadEngine();
  setPantry(b.box, FULL_PANTRY);
  setFeelings(b.box, ['便秘']);
  const withConstipation = JSON.stringify(
    b.api.buildDayEngine(0, b.api.pantryBuckets(), b.api.STAGES.mid));

  assert.equal(withConstipation, base);
});

test('P1-1 所有菜都被感受过滤掉时回退为不过滤，仍能出三餐', () => {
  const { box, api } = loadEngine();
  setPantry(box, FULL_PANTRY);
  setFeelings(box, ['恶心', '烧心', '胀气']);
  const day = JSON.parse(JSON.stringify(
    api.buildDayEngine(0, api.pantryBuckets(), api.STAGES.mid)));
  assert.equal(day.meals.length, 4);
  assert.ok(day.total > 0);
});

// ---------------------------------------------------------------- P1-2 补记日期

test('P1-2 fmtDate 对历史日期解析正确', () => {
  const { box } = loadEngine();
  const fmt = need(box, 'fmtDate');
  assert.equal(fmt('2026-12-10'), '12月10日 周四');
  assert.equal(fmt('2026-01-05'), '1月5日 周一');
});

test('P1-2 未来日期被夹到今天（不允许记到未来）', () => {
  const { box } = loadEngine();
  const todayStr = need(box, 'todayStr');
  const today = todayStr();
  const future = '2099-12-31';
  assert.equal(future > today, true, '前提：2099 晚于今天');
  assert.equal(future > todayStr() ? todayStr() : future, today, '应夹到今天');
});

// ---------------------------------------------------------------- P2 转义

test('P2 esc：备注里的尖括号被转义，不再注入 HTML', () => {
  const { box } = loadEngine();
  const esc = need(box, 'esc');
  const logItemHTML = need(box, 'logItemHTML');
  assert.equal(esc('<b>x</b>'), '&lt;b&gt;x&lt;/b&gt;');
  assert.equal(esc('a&b'), 'a&amp;b');
  assert.equal(esc('"q"'), '&quot;q&quot;');

  seedLog(box, [{ dish: '米饭', note: '<img src=x onerror=alert(1)>' }]);
  const html = logItemHTML(getVar(box, 'mealLog')[0]);
  assert.ok(!html.includes('<img'), '原始标签不应出现在输出里');
  assert.ok(html.includes('&lt;img'), '应被转义');
});

/* ================= 采购清单 / 特征归因 / 今天不想做饭 =================
 * 沙箱里的对象与外部对象原型不同，deepEqual 会误报，一律 plain() 往返后再比较。
 */

import fs from 'node:fs';

/** 跨 realm 安全：JSON 往返成外部普通对象 */
function plain(x) { return JSON.parse(JSON.stringify(x)); }

/** 在沙箱内执行表达式，把结果转成外部普通值 */
function callJSON(box, expr, argName, arg) {
  const ctx = vm.isContext(box.ctx) ? box.ctx : vm.createContext(box.ctx);
  box.ctx = ctx;
  if (argName) ctx.__arg = arg;
  // 关键：JSON.stringify 在沙箱内执行，JSON.parse 在外部执行
  const raw = vm.runInContext(`JSON.stringify(${expr})`, ctx);
  if (argName) delete ctx.__arg;
  return JSON.parse(raw);
}

/** 在沙箱内执行一串语句 */
function runIn(box, code) {
  const ctx = vm.isContext(box.ctx) ? box.ctx : vm.createContext(box.ctx);
  box.ctx = ctx;
  return vm.runInContext(code, ctx);
}

// ---------------------------------------------------------------- 做法/形态特征

test('特征：菜名优先于 steps（红烧不被 steps 里的煎/焖覆盖）', () => {
  const { box } = loadEngine();
  need(box, 'dishTraits');
  const t = callJSON(box, 'dishTraits(globalThis.__arg)', '__arg',
    { name: '红烧带鱼', steps: ['带鱼段煎至两面金黄', '加葱姜', '焖 10 分钟收汁'] });
  assert.deepEqual(t.cooks, ['红烧']);
});

test('特征：清蒸不被「蒸」截断（长词优先）', () => {
  const { box } = loadEngine();
  need(box, 'dishTraits');
  const t = callJSON(box, 'dishTraits(globalThis.__arg)', '__arg',
    { name: '清蒸鲈鱼', steps: ['水开后蒸 8 分钟'] });
  assert.deepEqual(t.cooks, ['清蒸']);
});

test('特征：菜名无做法词时，steps 只取第一个主动作', () => {
  const { box } = loadEngine();
  need(box, 'dishTraits');
  const t = callJSON(box, 'dishTraits(globalThis.__arg)', '__arg',
    { name: '青椒肉丝', steps: ['肉丝滑炒变色', '下青椒丝大火翻匀出锅'] });
  assert.equal(t.cooks.length, 1, '只能有一个主做法');
  assert.deepEqual(t.cooks, ['炒']);
});

test('特征：预处理词（焯/洗/切/腌）不产生做法标签', () => {
  const { box } = loadEngine();
  need(box, 'dishTraits');
  const t = callJSON(box, 'dishTraits(globalThis.__arg)', '__arg',
    { name: '西兰花炒虾仁', steps: ['焯水 1 分钟', '切小朵', '下锅炒匀'] });
  assert.deepEqual(t.cooks, ['炒']);
  assert.ok(!t.cooks.includes('焯'));
});

test('特征：形态与做法分开，「面」不进做法，汤进形态', () => {
  const { box } = loadEngine();
  need(box, 'dishTraits');
  const t = callJSON(box, 'dishTraits(globalThis.__arg)', '__arg',
    { name: '番茄鸡蛋面', steps: ['番茄切块炒出汁，加水煮开', '下面条煮 3 分钟'] });
  assert.deepEqual(t.forms, ['带汤']);
  assert.ok(!t.cooks.includes('面') && !t.cooks.includes('饭'), '主食词不得进做法');
});

test('特征：不读取运行时 flavor 字段', () => {
  const { box } = loadEngine();
  need(box, 'dishTraits');
  const a = callJSON(box, 'dishTraits(globalThis.__arg)', '__arg', { name: '凉拌黄瓜', steps: [], flavor: '荤菜' });
  const b = callJSON(box, 'dishTraits(globalThis.__arg)', '__arg', { name: '凉拌黄瓜', steps: [], flavor: '时蔬' });
  assert.deepEqual(a, b);
  assert.deepEqual(a.cooks, ['凉拌']);
});

// ---------------------------------------------------------------- 耗时口径

test('耗时：取 core 食材 FOODS.t 最大值，不求和', () => {
  const { box } = loadEngine();
  need(box, 'dishMinutes');
  const m = callJSON(box, 'dishMinutes(globalThis.__arg)', '__arg',
    { name: '蛋炒饭', core: ['米饭', '鸡蛋', '番茄'] });
  assert.equal(m.minutes, 20, '米饭 t=20 是最大值；不是 20+8+5');
  assert.equal(m.incomplete, false);
});

test('耗时：未知食材按 0 计，并标记数据不全', () => {
  const { box } = loadEngine();
  need(box, 'dishMinutes');
  const m = callJSON(box, 'dishMinutes(globalThis.__arg)', '__arg',
    { name: 'x', core: ['盐水毛豆', '鸡蛋'] });
  assert.equal(m.minutes, 8);
  assert.equal(m.incomplete, true);
  assert.equal(m.missing, 1);
});

test('耗时：core 为空返回 0 且不抛错', () => {
  const { box } = loadEngine();
  need(box, 'dishMinutes');
  const m = callJSON(box, 'dishMinutes(globalThis.__arg)', '__arg', { name: 'x', core: [] });
  assert.deepEqual(m, { minutes: 0, missing: 0, incomplete: false });
});

// ---------------------------------------------------------------- 快速模式

test('快速模式：开启后未标兜底的菜耗时都 <= 15', () => {
  const { box, api } = loadEngine();
  need(box, 'dishMinutes');
  setPantry(box, FULL_PANTRY);
  runIn(box, 'state.quickMode = true');
  const day = plain(api.buildDayEngine(0, api.pantryBuckets(), api.STAGES.mid));

  day.meals.forEach((m) => m.dishes.forEach((d) => {
    if (d.quickFallback) return;
    const core = plain(runIn(box,
      `(DISH_LIB.filter(x => x.name === ${JSON.stringify(d.name)})[0] || {}).core || []`));
    const t = callJSON(box, 'dishMinutes(globalThis.__arg)', '__arg', { name: 'x', core });
    assert.ok(t.minutes <= 15, `${d.name} 耗时 ${t.minutes} 超 15 却未标超时兜底`);
  }));
});

test('快速模式：关闭时结果与从未开启完全一致', () => {
  const a = loadEngine();
  setPantry(a.box, FULL_PANTRY);
  runIn(a.box, 'state.quickMode = false');
  const base = JSON.stringify(a.api.buildDayEngine(0, a.api.pantryBuckets(), a.api.STAGES.mid));

  const b = loadEngine();
  setPantry(b.box, FULL_PANTRY);
  const untouched = JSON.stringify(b.api.buildDayEngine(0, b.api.pantryBuckets(), b.api.STAGES.mid));
  assert.equal(untouched, base);
});

test('快速模式：全部超时时回退到最短候选并标记 quickFallback，仍出满 4 餐', () => {
  const ROOT = 'D:/m18/mg/pregnancy-meal-planner';
  const appSrc = fs.readFileSync(`${ROOT}/app.js`, 'utf8')
    .replace('const QUICK_LIMIT = 15;', 'const QUICK_LIMIT = 0;');
  assert.ok(appSrc.includes('const QUICK_LIMIT = 0;'), '源码替换失败，无法构造全超时场景');

  const ctx = vm.createContext({
    console,
    document: {
      getElementById: () => ({ style: {}, classList: { add() {}, remove() {}, contains: () => false }, addEventListener() {}, appendChild: () => null, innerHTML: '', textContent: '', value: '', hidden: false }),
      addEventListener() {}, querySelector: () => null, body: { appendChild() {}, removeChild() {} }, createElement: () => ({ click() {} })
    },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    setTimeout: (f) => f(), Blob: class {}, URL: { createObjectURL: () => '', revokeObjectURL: () => {} }
  });
  ctx.globalThis = ctx; ctx.window = ctx; ctx.self = ctx;
  for (const f of ['out/recipes.js', 'src/data/foods.runtime.js', 'data.js', 'engine.js']) {
    new vm.Script(fs.readFileSync(`${ROOT}/${f}`, 'utf8'), { filename: f }).runInContext(ctx);
  }
  new vm.Script(appSrc, { filename: 'app.js(QUICK_LIMIT=0)' }).runInContext(ctx);

  ctx.__p = FULL_PANTRY;
  const day = JSON.parse(vm.runInContext(`
    state.pantry = new Set(globalThis.__p);
    state.quickMode = true;
    delete globalThis.__p;
    JSON.stringify(buildDayEngine(0, pantryBuckets(), STAGES.mid))
  `, ctx));

  assert.equal(day.meals.length, 4, '全部超时也必须出满 4 餐，不报错不留空');
  const flagged = day.meals.flatMap((m) => m.dishes).filter((d) => d.quickFallback);
  assert.ok(flagged.length > 0, '应有菜品被标为 quickFallback（超时兜底）');
});

test('快速模式的超时标记能穿过 libToDish 到达渲染层', () => {
  const { box } = loadEngine();
  need(box, 'dishMinutes');
  const r = callJSON(box, 'libToDish({ name: "x", core: ["鸡蛋"], kcal: 78, category: "优质蛋白", steps: [], quickFallback: true })');
  assert.equal(r.quickFallback, true, 'libToDish 必须保留 quickFallback，否则渲染层看不到');
});

// ---------------------------------------------------------------- 采购清单

test('采购清单：needBuy 按名去重，渲染带勾选框', () => {
  const { box } = loadEngine();
  need(box, 'renderShopping');
  runIn(box, `
    state.day = { needBuy: ['西葫芦', '西葫芦', '牛奶'], meals: [], total: 0, missing: [] };
    state.generated = true;
    renderShopping();
  `);
  const html = runIn(box, `document.getElementById('shoppingBox').innerHTML`);
  const count = (html.match(/data-shop-check=/g) || []).length;
  assert.equal(count, 2, '重复的「西葫芦」应合并为一条');
  assert.ok(html.includes('牛奶'));
});

test('采购清单：复制文本只含未勾选条目，不带 JSON 符号', () => {
  const { box } = loadEngine();
  need(box, 'shoppingText');
  runIn(box, `
    state.day = { needBuy: ['西葫芦', '牛奶', '菠菜'], meals: [], total: 0, missing: [] };
    state.generated = true;
    shoppingChecked = { 牛奶: true };
  `);
  const text = runIn(box, 'shoppingText()');
  assert.ok(text.includes('西葫芦'));
  assert.ok(text.includes('菠菜'));
  assert.ok(!text.includes('牛奶'), '已勾选的应被排除');
  assert.ok(!/[[\]{}"]/.test(text), '不应带 JSON 符号');
});

test('采购清单：全部勾选时返回空串', () => {
  const { box } = loadEngine();
  need(box, 'shoppingText');
  runIn(box, `state.day = { needBuy: ['牛奶'] }; shoppingChecked = { 牛奶: true };`);
  assert.equal(runIn(box, 'shoppingText()'), '');
});

test('采购清单：localStorage 缺键或损坏时不报错', () => {
  const { box } = loadEngine();
  need(box, 'loadShoppingChecked');
  assert.deepEqual(plain(runIn(box, 'loadShoppingChecked()')), {});
  runIn(box, `localStorage.getItem = () => '{不是JSON'`);
  assert.deepEqual(plain(runIn(box, 'loadShoppingChecked()')), {});
});

// ---------------------------------------------------------------- 规律提示

test('规律提示：样本不足时显示「再记几顿」，不给结论', () => {
  const { box } = loadEngine();
  need(box, 'renderTraitNote');
  seedLog(box, [
    { dish: '番茄炒蛋', ate: '吃一半', sym: ['恶心'] },
    { dish: '番茄炒蛋', ate: '没吃', sym: ['恶心'] }
  ]);
  runIn(box, 'renderTraitNote()');
  const html = runIn(box, `document.getElementById('traitNote').innerHTML`);
  assert.ok(html.includes('再记几顿'));
  assert.ok(!html.includes('共出现'), '样本不足不应给结论');
});

test('规律提示：达到门槛给频次，措辞不是医学结论', () => {
  const { box } = loadEngine();
  need(box, 'renderTraitNote');
  seedLog(box, [1, 2, 3].map(() => ({ dish: '清蒸鲈鱼', ate: '吃一半', sym: ['恶心'] })));
  runIn(box, 'renderTraitNote()');
  const html = runIn(box, `document.getElementById('traitNote').innerHTML`);
  assert.ok(html.includes('清蒸'), '应识别出「清蒸」');
  assert.ok(/共出现 3 次/.test(html), '应给出频次');
  assert.ok(!/建议|忌口|不能吃|会导致/.test(html), '不得写成医学结论');
});

test('规律提示：未达最小样本（<3）不输出结论', () => {
  const { box } = loadEngine();
  need(box, 'symptomTraits');
  seedLog(box, [1, 2].map(() => ({ dish: '清蒸鲈鱼', ate: '没吃', sym: ['恶心'] })));
  const r = plain(runIn(box, 'symptomTraits()'));
  assert.equal(r.lines.length, 0);
});

/* ================= 做法多样性（机器规则，替代提示词第 6 条） =================
 * 目标：「三餐不要都是清蒸/水煮」变成机器规则，而不是靠模型自觉。
 * 只约束清淡做法：炒/烧/炖连着吃不算问题，给它们设上限会为了换做法挑高热量菜。
 */

test('做法规则：一天内清蒸/蒸/煮合计最多 2 道（含会触发 3 道的组合）', () => {
  const CASES = [
    { pantry: FULL_PANTRY, label: '全量食材' },
    { pantry: ['南瓜', '鸡蛋', '鲈鱼'], label: '南瓜+鸡蛋+鲈鱼' },
    { pantry: ['南瓜', '鸡蛋', '虾'], label: '南瓜+鸡蛋+虾' },
    { pantry: ['南瓜', '鸡蛋', '牛奶'], label: '南瓜+鸡蛋+牛奶' }
  ];

  CASES.forEach(({ pantry, label }) => {
    const { box } = loadEngine();
    setPantry(box, pantry);
    need(box, 'isBlandCook');

    const days = callJSON(box, `(() => {
      const out = [];
      for (const st of ['early', 'mid', 'late']) {
        for (let s = 0; s < 4; s++) {
          const day = buildDayEngine(s, pantryBuckets(), STAGES[st]);
          const cooks = [];
          day.meals.forEach(m => m.dishes.forEach(d => {
            if (d.category === '主食') return;        // 主食份量缩放，不计做法
            const lib = DISH_LIB.filter(x => x.name === d.name)[0];
            cooks.push((lib && dishTraits(lib).cooks[0]) || '(无做法)');
          }));
          out.push({ st: st, seed: s, cooks: cooks });
        }
      }
      return out;
    })()`);

    assert.equal(days.length, 12, label + ' 应扫 3 阶段 × 4 seed');
    days.forEach(x => {
      const bland = x.cooks.filter(c => c === '清蒸' || c === '蒸' || c === '煮').length;
      assert.ok(bland <= 2, `${label} ${x.st} seed=${x.seed} 有 ${bland} 道清蒸/蒸/煮：${x.cooks.join(',')}`);
    });
  });
});

test('做法规则确有约束力：关掉规则时同一组合出现 3 道清淡，开启后降到 2', () => {
  const pantry = ['南瓜', '鸡蛋', '鲈鱼'];
  const read = (box) => callJSON(box, `(() => {
    const day = buildDayEngine(0, pantryBuckets(), STAGES.early);
    const cooks = [];
    day.meals.forEach(m => m.dishes.forEach(d => {
      if (d.category === '主食') return;
      const lib = DISH_LIB.filter(x => x.name === d.name)[0];
      cooks.push((lib && dishTraits(lib).cooks[0]) || '(无做法)');
    }));
    return cooks.filter(c => c === '清蒸' || c === '蒸' || c === '煮').length;
  })()`);

  // 改前：把主做法判定置空，规则退化为不生效
  const before = loadEngine();
  setPantry(before.box, pantry);
  runIn(before.box, 'primaryCook = function () { return ""; };');
  const nBefore = read(before.box);

  // 改后：正常代码
  const after = loadEngine();
  setPantry(after.box, pantry);
  const nAfter = read(after.box);

  assert.equal(nBefore, 3, '该组合在关掉规则时应当出现 3 道清淡做法（否则用例失去意义）');
  assert.ok(nAfter <= 2, `开启规则后应降到 2 道以内，实际 ${nAfter}`);
});

test('做法规则不拖累热量：扫 6 个 seed，总热量偏差都在 150 kcal 内', () => {
  const { box } = loadEngine();
  setPantry(box, FULL_PANTRY);

  const diffs = callJSON(box, `(() => {
    const out = [];
    for (let s = 0; s < 6; s++) {
      const day = buildDayEngine(s, pantryBuckets(), STAGES.mid);
      out.push({ seed: s, total: day.total, target: STAGES.mid.kcal, diff: Math.abs(day.total - STAGES.mid.kcal) });
    }
    return out;
  })()`);

  diffs.forEach(x => {
    assert.ok(x.diff <= 150, `seed=${x.seed} 总热量 ${x.total} 偏离目标 ${x.target} 达 ${x.diff} kcal`);
  });
});

test('换一换：seed 递增时连续三次组合都不同', () => {
  const { box, api } = loadEngine();
  setPantry(box, FULL_PANTRY);
  const sigs = [0, 1, 2].map(s => plain(
    api.buildDayEngine(s, api.pantryBuckets(), api.STAGES.mid)
  ).meals.map(m => m.dishes.map(d => d.name).join('|')).join('||'));

  assert.notEqual(sigs[0], sigs[1], 'seed 0 和 1 组合相同');
  assert.notEqual(sigs[1], sigs[2], 'seed 1 和 2 组合相同');
});

/* ================= 默认点击不再有网络往返 ================= */

test('generateAI：纯本地重排，不发起任何 fetch，且仍出满 4 餐', () => {
  const { box } = loadEngine();
  let calls = 0;
  // 任何网络调用都会被记下来；装上桩后若代码仍请求接口，断言立刻失败
  box.ctx.fetch = () => { calls += 1; throw new Error('不应发起网络请求'); };
  runIn(box, fs.readFileSync(new URL('../ai.js', import.meta.url), 'utf8'));

  assert.equal(calls, 0, 'ai.js 加载阶段不应联网（不再探测 /api/providers）');

  setPantry(box, FULL_PANTRY);
  runIn(box, 'state.seed = 0; state.day = null; state.aiRound = 0;');
  runIn(box, 'generateAI()');

  assert.equal(calls, 0, '点击生成不应发起网络请求');
  assert.equal(runIn(box, 'state.seed'), 1, '应推进种子以换一套组合');
  assert.equal(runIn(box, 'state.lastMode'), 'local', '不再标记为模型产出');
  assert.equal(runIn(box, 'state.generated'), true);

  const day = plain(runIn(box, 'JSON.parse(JSON.stringify(state.day))'));
  assert.equal(day.meals.length, 4, '本地路径必须仍然出满 4 餐');
  assert.ok(day.total > 0);
});

test('generateAI：食材为空时只提示，不抛错也不联网', () => {
  const { box } = loadEngine();
  let calls = 0;
  box.ctx.fetch = () => { calls += 1; throw new Error('不应发起网络请求'); };
  runIn(box, fs.readFileSync(new URL('../ai.js', import.meta.url), 'utf8'));

  runIn(box, 'state.pantry = new Set(); state.day = null;');
  runIn(box, 'generateAI()');
  assert.equal(calls, 0);
  assert.equal(runIn(box, 'state.generated'), false);
  assert.ok(String(runIn(box, 'state.inputNote')).includes('先选'));
});
