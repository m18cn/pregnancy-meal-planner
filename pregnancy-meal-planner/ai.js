/* ============================================================
 * AI 搭配：默认“自由生成 + 校验”，失败自动退回库内选菜
 * 前端仍会二次校验结构、重复和热量，任何不合规回退本地引擎
 * ============================================================ */

const AI_ENDPOINT = (typeof window !== 'undefined' && window.AI_ENDPOINT) || 'http://127.0.0.1:8000';

/** 主食份量文案 */
function portionLabel(r) {
  if (r === 1) return '1 碗';
  if (r === 0.75) return '大半碗';
  if (r === 1.25) return '1 碗半';
  if (r === 1.5) return '2 碗';
  return r + ' 碗';
}

/** 自由生成的菜品转成页面结构；未知食材按“适量”占位并标记补买 */
function freeDish(d) {
  const items = (d.core || []).map(n => {
    const f = foodByName(n);
    if (!f) return { food: { n: n, p: '适量', kcal: 0, t: 0 }, need: true };
    const isCond = (f.tags || []).indexOf('condiment') > -1;
    return { food: f, need: !state.pantry.has(n) && !state.pantry.has(f.n) && !isCond };
  });
  const steps = (d.steps || []).slice(0, 3);
  return {
    name: d.name,
    items: items,
    kcal: d.kcal,
    category: d.category,
    flavor: d.category === '优质蛋白' ? '荤菜' : (d.category === '主食' ? '主食' : '时蔬'),
    steps: steps,
    how: steps.join(' ')
  };
}

/** 主食缩放：库内按食材热量，自由生成按菜品热量 */
function scaleStaple(x, ratio, label) {
  if (x.lib) return stapleDish(x.lib, ratio, label);
  return Object.assign({}, x.dish, {
    name: ratio === 1 ? x.dish.name : x.dish.name + '（' + label + '）',
    kcal: Math.round(x.dish.kcal * ratio)
  });
}

/**
 * 把模型返回的搭配转成页面结构，并做严格校验
 * 同时支持库内菜品和自由生成菜品
 * @param {object} plan 模型 JSON
 * @returns {object} 与本地引擎一致的 day 对象
 */
function dayFromAI(plan) {
  const byName = {};
  DISH_LIB.forEach(d => { byName[d.name] = d; });

  const used = {};
  const needBuy = new Set();
  const target = STAGES[state.stage].kcal;

  /** 统一成内部结构：库内菜品走原逻辑，库外菜品必须是完整自由生成字段 */
  function norm(item, slot, allowDairy) {
    if (typeof item === 'string') item = { name: item };
    const name = String((item && item.name) || '').trim();
    if (!name) throw new Error('模型返回了空菜名');

    const lib = byName[name] || null;
    const category = lib ? lib.category : item.category;
    if (!category) throw new Error(name + ' 缺少分类');
    if (lib && !(lib.slots.indexOf(slot) > -1 || (allowDairy && category === '水果奶制品'))) {
      throw new Error(name + ' 不属于' + slot);
    }
    if (used[name] && category !== '主食') throw new Error('同一天重复选了：' + name);
    used[name] = true;

    return {
      lib: lib,
      name: name,
      category: category,
      core: lib ? lib.core : (item.core || []),
      kcal: lib ? lib.kcal : Number(item.kcal),
      steps: lib ? null : (item.steps || []),
      portion: item.portion || 1
    };
  }

  function dishOf(x, kind) {
    if (x.lib) return libToDish(x.lib, kind);
    return freeDish({ name: x.name, category: x.category, core: x.core, kcal: x.kcal, steps: x.steps });
  }

  /* ---------- 早餐：1 主食 + 可选 1 奶类 ---------- */
  const b = (plan.breakfast || []).map(it => norm(it, '早餐', true));
  if (!b.length) throw new Error('早餐为空');
  if (b[0].category !== '主食') throw new Error('早餐第一道必须是主食');
  if (b.length > 2) throw new Error('早餐最多 2 道');
  if (b[1] && b[1].category !== '水果奶制品') throw new Error('早餐第二道必须是奶类');

  /* ---------- 午晚：1 主食 + 1 荤菜 + 1 蔬菜 ---------- */
  function meal3(list, slot) {
    const arr = (list || []).map(it => norm(it, slot, false));
    const cats = arr.map(x => x.category);
    const count = c => cats.filter(x => x === c).length;
    const veg = count('绿叶菜') + count('根茎类');
    if (arr.length !== 3 || count('主食') !== 1 || count('优质蛋白') !== 1 || veg !== 1) {
      throw new Error(slot + '必须是 1 主食 + 1 荤菜 + 1 蔬菜');
    }
    return arr;
  }

  const l = meal3(plan.lunch, '午餐');
  const d = meal3(plan.dinner, '晚餐');
  const s = (plan.snack || []).map(it => norm(it, '加餐', true));
  if (s.length > 2) throw new Error('加餐最多 2 次');
  s.forEach(x => {
    if (x.category !== '水果奶制品') throw new Error('加餐只能是水果奶制品');
  });

  // 同一天不能重复核心食材（主食除外）
  const usedCore = [];
  b.concat(l, d).forEach(x => {
    if (x.category === '主食') return;
    x.core.forEach(n => {
      if (usedCore.indexOf(n) > -1) throw new Error('同一天重复食材：' + n);
      usedCore.push(n);
    });
  });

  /* ---------- 转成菜品 ---------- */
  const bDishes = b.map(x => dishOf(x, x.category === '水果奶制品' ? '乳品' : '早餐'));
  const dDishes = d.map(x => x.category === '主食'
    ? scaleStaple({ lib: x.lib, dish: dishOf(x) }, x.portion, portionLabel(x.portion))
    : dishOf(x));
  const sDishes = s.map((x, i) => dishOf(x, i === 0 ? '上午加餐' : '下午加餐'));

  const bMeal = mkMealEngine('breakfast', '早餐', 'BREAKFAST', bDishes, '主食 1 份 · 蛋/奶 1 份');
  const dMeal = mkMealEngine('dinner', '晚餐', 'DINNER', dDishes, '主食 1 份 · 荤菜 1 份 · 蔬菜 1 份');
  const sMeal = mkMealEngine('snack', '加餐', 'SNACK', sDishes, '两餐之间吃 · 水果 + 奶/坚果');

  // 午餐主食份量微调，把热量压进 ±100
  let best = null;
  [0.75, 1, 1.25, 1.5, 2].forEach(r => {
    const dishes = l.map(x => x.category === '主食'
      ? scaleStaple({ lib: x.lib, dish: dishOf(x) }, r, portionLabel(r))
      : dishOf(x));
    const meal = mkMealEngine('lunch', '午餐', 'LUNCH', dishes, '主食 1 份 · 荤菜 1 份 · 蔬菜 1 份');
    const total = bMeal.kcal + meal.kcal + dMeal.kcal + sMeal.kcal;
    const diff = Math.abs(total - target);
    if (!best || diff < best.diff) best = { meal: meal, total: total, diff: diff };
  });

  if (best.diff > 100) {
    throw new Error('AI 方案热量偏差 ' + best.diff + ' kcal，超过 ±100');
  }

  const meals = [bMeal, best.meal, dMeal, sMeal];
  meals.forEach(m => m.dishes.forEach(dish => dish.items.forEach(it => {
    if (it.need) needBuy.add(it.food.n);
  })));

  return {
    meals: meals,
    total: best.total,
    missing: [],
    needBuy: Array.from(needBuy)
  };
}

/** 请求本机代理；失败时抛出可读错误 */
async function requestPlan(payload) {
  const resp = await fetch(AI_ENDPOINT.replace(/\/$/, '') + '/api/plan', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  if (!resp.ok) {
    const text = await resp.text();
    throw new Error('代理返回 ' + resp.status + '：' + text.slice(0, 120));
  }
  const data = await resp.json();
  if (!data.plan) throw new Error('代理没有返回 plan');
  return data;
}

/** 请求本机代理，生成 AI 搭配；opts.shuffle=true 表示「换一换」 */
async function generateAI(opts) {
  const btn = document.getElementById('aiBtn');
  if (!btn) return;

  if (!state.pantry.size) {
    state.inputNote = '先选几样家里有的菜，再让 AI 搭配';
    render();
    return;
  }

  const isShuffle = !!(opts && opts.shuffle);
  state.aiRound = (state.aiRound || 0) + 1;

  // 上一次用过的菜名：换组合时全部避开，首次生成时至少避开上一次的早餐
  const prevNames = [];
  (state.day ? state.day.meals : []).forEach(m => m.dishes.forEach(d => prevNames.push(d.name)));

  const prevBreakfast = state.day && state.day.meals[0]
    ? state.day.meals[0].dishes.map(d => d.name)
    : [];

  // 换组合时只避开早餐和荤菜，蔬菜允许重复（否则模型容易凑不出新菜）
  const avoidNames = [];
  if (isShuffle && state.day) {
    state.day.meals.forEach(m => m.dishes.forEach(d => {
      if (m.key === 'breakfast' || d.category === '优质蛋白') avoidNames.push(d.name);
    }));
  } else {
    avoidNames.push.apply(avoidNames, prevBreakfast);
  }

  const oldText = btn.textContent;
  btn.disabled = true;
  btn.textContent = isShuffle ? 'AI 换组合中…' : 'AI 搭配中…';
  state.inputNote = '正在请求模型（第 ' + state.aiRound + ' 次，自由组合 + 校验）…';
  el.note.textContent = state.inputNote;

  try {
    const providerSel = document.getElementById('aiProvider');
    const preferInput = document.getElementById('aiPrefer');
    const basePayload = {
      pantry: Array.from(state.pantry),
      stage: state.stage,
      target: STAGES[state.stage].kcal,
      provider: providerSel ? providerSel.value : 'default',
      variation: state.aiRound,
      avoid_names: avoidNames,
      prefer: preferInput ? preferInput.value.trim() : '',
      ingredients: FOODS.reduce((arr, f) => arr.concat([f.n], f.alias || []), []),
      lib: DISH_LIB.map(d => ({
        name: d.name, slots: d.slots, category: d.category,
        core: d.core, kcal: d.kcal, avoid: d.avoid
      }))
    };

    // 只从真实菜谱库里搭配：人工整理 + 采集到的真实菜谱
    const data = await requestPlan(Object.assign({ mode: 'lib' }, basePayload));

    state.day = dayFromAI(data.plan);
    state.generated = true;
    state.lastMode = 'ai';
    state.inputNote = 'AI 第 ' + state.aiRound + ' 套已生成（真实菜谱库 · 模型：' + (data.model || '未知') + '）';
    render();
  } catch (err) {
    // 任何失败都保留本地方案，不让页面空掉
    if (!state.day) {
      state.day = buildDayEngine(state.seed, pantryBuckets(), STAGES[state.stage]);
      state.generated = true;
      state.lastMode = 'local';
    }
    state.inputNote = 'AI 不可用，已用本地规则搭配：' + err.message;
    render();
  } finally {
    btn.disabled = false;
    btn.textContent = oldText;
  }
}

/** 检测本地代理和当前通道是否就绪，把结果显示在按钮上方 */
async function checkAIStatus() {
  const box = document.getElementById('aiStatus');
  const sel = document.getElementById('aiProvider');
  if (!box) return;

  const key = sel ? sel.value : 'default';
  box.className = 'ai-status';
  box.textContent = '检测代理中…';

  try {
    const resp = await fetch(AI_ENDPOINT.replace(/\/$/, '') + '/api/providers');
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
    const data = await resp.json();
    const p = (data.providers || []).filter(x => x.key === key)[0];

    if (!p) {
      box.className = 'ai-status warn';
      box.textContent = '代理在线，但没有「' + key + '」通道';
      return;
    }
    if (!p.configured) {
      box.className = 'ai-status warn';
      box.textContent = key === 'chatanywhere' ? '未配置 ChatAnywhere key（检查 .env 后重启）' : '默认通道未配置 key';
      return;
    }
    box.className = 'ai-status ok';
    box.textContent = '代理已连接 · ' + p.model + ' 就绪';
  } catch (err) {
    box.className = 'ai-status bad';
    box.textContent = '代理未连接，请先运行 python server.py';
  }
}

document.addEventListener('click', e => {
  if (e.target.closest('[data-ai]')) generateAI();
});

document.addEventListener('change', e => {
  if (e.target.id === 'aiProvider') checkAIStatus();
});

checkAIStatus();
