/* 阶段 0：规则引擎特性用例（node:test + node:assert，零依赖）
 * 运行：cd pregnancy-meal-planner && node --test tests/planner.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  loadEngine, loadWithApp, probeWithoutStateStubResult,
  setPantry, EMPTY_PANTRY, FULL_PANTRY
} from './harness.mjs';

const EXPECTED_MEALS = ['breakfast', 'lunch', 'dinner', 'snack'];

/** 深拷贝成普通对象：沙箱对象带别的 realm 原型，JSON 往返后比较才可靠 */
function plain(x) {
  return JSON.parse(JSON.stringify(x));
}

/**
 * 跑一次 buildDayEngine。
 * p 必须是真实分桶（engine.js 读 p.dairy / p.fruit / p.snack / p.staple）：
 * 先 setPantry，再调 app.js 的 pantryBuckets（app.js 已加载进同一沙箱）。
 */
function buildDay(api, box, seed, pantry, stageKey = 'mid') {
  setPantry(box, pantry);
  return plain(api.buildDayEngine(seed, api.pantryBuckets(), api.STAGES[stageKey]));
}

test('同一 seed/pantry/stage 连跑两次 buildDayEngine 结果 JSON 完全相等', () => {
  const { api, box } = loadEngine();
  const a = buildDay(api, box, 7, FULL_PANTRY, 'mid');
  const b = buildDay(api, box, 7, FULL_PANTRY, 'mid');
  assert.equal(JSON.stringify(a), JSON.stringify(b));
  // 换一个全新沙箱也必须一致（排除模块级隐藏随机状态）
  const other = loadEngine();
  const c = buildDay(other.api, other.box, 7, FULL_PANTRY, 'mid');
  assert.equal(JSON.stringify(a), JSON.stringify(c));
});

test('空 pantry 跑 mid：缺的食材全部进 needBuy，且靠补买就能凑齐结构', () => {
  const { api, box } = loadEngine();
  const d = buildDay(api, box, 7, EMPTY_PANTRY, 'mid');

  // 空柜子时每一道菜的核心食材都该进补买清单
  assert.ok(Array.isArray(d.needBuy) && d.needBuy.length > 0,
    `needBuy 不应为空，实际：${JSON.stringify(d.needBuy)}`);
  assert.ok(d.total > 0, `空柜子也应有可参考的热量，实际：${d.total}`);

  /*
   * 已知产品缺陷（不在本次重构范围，记录以免被误认为回归）：
   * engine.js:251-253 只在「没选到菜」时记 missing，而菜是从 DISH_LIB
   * （含采集到的 186 条）里选的，所以家里一样食材都没有时 missing 仍为 []，
   * 页面不会提示「缺主食/蛋白」，只会出现在补买清单里。
   * 这里的断言按【现状】写；等 engine 修好后此断言会变红，届时一并更新。
   */
  assert.deepEqual(d.missing, [],
    '现状：missing 只表示结构缺口，不表示家里缺货（见上方注释）');
});

test('完整 pantry 跑 mid：meals 长度 4，key 依次 breakfast/lunch/dinner/snack，total > 0', () => {
  const { api, box } = loadEngine();
  const d = buildDay(api, box, 7, FULL_PANTRY, 'mid');
  assert.equal(d.meals.length, 4);
  assert.equal(JSON.stringify(d.meals.map(m => m.key)), JSON.stringify(EXPECTED_MEALS));
  assert.ok(d.total > 0, `total 应大于 0，实际：${d.total}`);
});

test('DISH_LIB 每条都有 name/category/core/kcal，且无重名', () => {
  const { api } = loadEngine();
  assert.ok(Array.isArray(api.DISH_LIB) && api.DISH_LIB.length > 0, 'DISH_LIB 应是非空数组');
  api.DISH_LIB.forEach((d, i) => {
    const tag = `#${i}(${d && d.name})`;
    assert.equal(typeof d.name, 'string', `${tag} name`);
    assert.ok(d.name.length > 0, `${tag} name 为空`);
    assert.equal(typeof d.category, 'string', `${tag} category`);
    assert.ok(d.category.length > 0, `${tag} category 为空`);
    assert.ok(Array.isArray(d.core) && d.core.length > 0, `${tag} core 应是非空数组`);
    d.core.forEach(n => assert.equal(typeof n, 'string', `${tag} core 项 ${JSON.stringify(n)}`));
    assert.equal(typeof d.kcal, 'number', `${tag} kcal`);
    assert.ok(Number.isFinite(d.kcal) && d.kcal > 0, `${tag} kcal=${d.kcal} 应为正数`);
  });
  const names = api.DISH_LIB.map(d => d.name);
  const dup = Array.from(new Set(names.filter((n, i) => names.indexOf(n) !== i)));
  assert.equal(dup.length, 0, `DISH_LIB 有重名：${JSON.stringify(dup)}`);
});

test('FOODS 由 foods.runtime.js 提供，foodByName 能取到「米饭」', () => {
  const { api } = loadEngine();
  // foods.runtime.js 声明的是顶层 const FOODS，不会自动挂到 context，需经 __exports 带出
  assert.ok(Array.isArray(api.FOODS) && api.FOODS.length > 0, 'FOODS 应由 foods.runtime.js 提供');
  const rice = api.foodByName('米饭');
  assert.ok(rice, 'foodByName("米饭") 应返回食材对象');
  assert.equal(rice.n, '米饭');
  assert.equal(rice.role, 'staple');
  assert.equal(typeof rice.kcal, 'number');
  assert.equal(api.foodByName('米').n, '大米', '食物别名也应命中');
});

/* 环境事实：用例依赖 app.js 提供的 state / pantryBuckets，这里显式断言并记录加载情况 */
test('环境事实：app.js 加载成功并提供 state/pantryBuckets', (t) => {
  const withApp = loadWithApp();
  assert.ok(withApp.ok, withApp.ok ? '' : withApp.error);
  assert.ok(withApp.box.state && withApp.box.state.pantry, 'state 应带 pantry');
  const probe = probeWithoutStateStubResult();
  t.diagnostic(`不预置 state 桩时加载：${probe.ok ? '成功' : '失败：' + probe.error}`);
});
