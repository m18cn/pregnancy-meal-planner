/* ============================================================
 * 菜谱匹配引擎
 * 输入：家里有的食材（state.pantry）、孕周阶段
 * 输出：早餐 / 午餐 / 晚餐 / 加餐，结构固定、热量贴目标
 * 规则：
 *   1) 从 DISH_LIB 按「核心食材命中率」选菜，最多缺 1 样辅料并进补买清单
 *   2) 早餐 = 1 主食 + 蛋/奶；午晚 = 主食 + 优质蛋白 + 蔬菜
 *   3) 同一天同一道菜、同一种核心食材不重复
 *   4) 差 300 kcal 以上自动加 2 次加餐，并调整午餐主食份量
 * ============================================================ */

/**
 * 把菜谱库条目转成页面用的菜品对象
 * @param {object} d DISH_LIB 条目
 * @param {string} flavor 覆盖口味/餐次标签
 */
function libToDish(d, flavor) {
  const items = d.core.map(n => {
    const f = foodByName(n);
    return f ? { food: f, need: !state.pantry.has(n) } : null;
  }).filter(Boolean);

  return {
    name: d.name,
    items: items,
    kcal: d.kcal,
    category: d.category,
    flavor: flavor || (d.category === '优质蛋白' ? '荤菜' : (d.category === '主食' ? '主食' : '时蔬')),
    steps: d.steps,
    how: d.steps.join(' ')
  };
}

/** 主食菜品，按份量缩放热量；ratio=1 时显示「1 碗」 */
function stapleDish(d, ratio, label) {
  const food = foodByName(d.core[0]);
  return {
    name: ratio === 1 ? food.n : `${food.n}（${label}）`,
    items: [{ food: food, need: !state.pantry.has(food.n) }],
    kcal: Math.round(food.kcal * ratio),
    category: '主食',
    flavor: '主食',
    steps: ['米面淘洗后浸泡 10 分钟', ratio === 1 ? '按正常水量煮熟' : `只盛${label}，把胃口留给菜`, '和蛋白、蔬菜一起吃'],
    how: ''
  };
}

/** 组装一餐（菜品自带热量优先） */
function mkMealEngine(key, title, en, dishes, ratio) {
  const list = dishes.filter(Boolean);
  let kcal = 0;
  let time = 0;
  list.forEach(d => {
    kcal += (typeof d.kcal === 'number') ? d.kcal : d.items.reduce((s, it) => s + it.food.kcal, 0);
    const t = Math.max.apply(null, d.items.map(it => it.food.t || 0));
    if (t > time) time = t;
  });
  return { key, title, en, dishes: list, kcal, time: time + 5, ratio };
}

/**
 * 生成一天的三餐 + 加餐
 * @param {number} seed 组合种子
 * @param {object} p 食材分桶（保留参数以兼容调用方）
 * @param {object} stage 阶段配置
 */
function buildDayEngine(seed, p, stage) {
  const missing = new Set();
  const needBuy = new Set();
  const usedNames = [];
  const usedCore = [];
  const target = stage.kcal;

  /** 候选打分：命中率优先，其次缺得少、复用少 */
  function candidates(pool, strictReuse) {
    return pool
      .filter(d => !d.avoid || d.avoid.indexOf(stage.key) === -1)
      .filter(d => usedNames.indexOf(d.name) === -1)
      .map(d => {
        const hit = d.core.filter(n => state.pantry.has(n)).length;
        const reuse = d.core.filter(n => usedCore.indexOf(n) > -1).length;
        return { d: d, hit: hit, miss: d.core.length - hit, score: hit / d.core.length, reuse: reuse };
      })
      .filter(x => !strictReuse || x.reuse < x.d.core.length);
  }

  /**
   * 从池子里选一道菜；先要求「有一样新食材」，没有再放宽
   * 允许缺 1 样辅料，缺的自动进补买清单
   */
  function pick(pool, s) {
    let list = candidates(pool, true);
    if (!list.length) list = candidates(pool, false);

    for (let allow = 1; allow <= 3; allow++) {
      const ok = list.filter(x => x.miss <= allow);
      if (!ok.length) continue;
      ok.sort((a, b) =>
        b.score - a.score || a.miss - b.miss || a.reuse - b.reuse || a.d.kcal - b.d.kcal);
      // 取前 3 个较优候选轮换，保证「换一换」真的能变
      const shortlist = ok.slice(0, Math.min(3, ok.length));
      const chosen = cyc(shortlist, s).d;
      usedNames.push(chosen.name);
      chosen.core.forEach(n => {
        usedCore.push(n);
        if (!state.pantry.has(n)) needBuy.add(n);
      });
      return chosen;
    }
    return null;
  }

  const all = DISH_LIB;

  /* ---------- 早餐：一条完整组合（主食 + 蛋/奶） ---------- */
  const bDish = pick(all.filter(d => d.slots.indexOf('早餐') > -1), seed);

  /* ---------- 午餐 ---------- */
  const lProt = pick(all.filter(d => d.category === '优质蛋白' && d.slots.indexOf('午餐') > -1), seed);
  const lVeg = pick(all.filter(d => (d.category === '绿叶菜' || d.category === '根茎类') && d.slots.indexOf('午餐') > -1), seed + 1);

  const staplePool = all.filter(d => d.category === '主食' && d.slots.indexOf('午餐') > -1);
  const lStapleLib = staplePool.filter(d => state.pantry.has(d.core[0]))[0] ||
    staplePool.filter(d => d.name === '米饭')[0];

  /* ---------- 晚餐 ---------- */
  const dProt = pick(all.filter(d => d.category === '优质蛋白' && d.slots.indexOf('晚餐') > -1), seed + 1);
  const dVeg = pick(all.filter(d => (d.category === '绿叶菜' || d.category === '根茎类') && d.slots.indexOf('晚餐') > -1), seed + 2);
  const dStapleLib = staplePool.filter(d => state.pantry.has(d.core[0]))[0] ||
    staplePool.filter(d => d.name === '米饭')[0];

  const dRatio = stage.key === 'mid' ? 0.85 : 0.75;
  const dLabel = stage.key === 'mid' ? '大半碗' : '半碗';
  const dStaple = stapleDish(dStapleLib, dRatio, dLabel);

  /* ---------- 早餐：组合菜，没奶就补一杯奶（补钙 + 补热量） ---------- */
  const bDishObj = libToDish(bDish || all.filter(d => d.name === '小米粥配水煮蛋')[0]);
  const bDishes = [bDishObj];
  let bExtraKcal = 0;
  const bHasDairy = bDishObj.items.some(it =>
    it.food.role === 'dairy' || has(it.food, 'milk') || has(it.food, 'yogurt') || has(it.food, 'soy'));
  if (!bHasDairy && p.dairy.length) {
    const dy = cyc(p.dairy, seed);
    bDishes.push({
      name: dairyLabel(dy), items: [{ food: dy, need: false }], kcal: dy.kcal,
      category: '水果奶制品', flavor: '乳品',
      steps: ['加热到 40℃ 左右', '配早餐一起喝', '别空腹喝凉的'], how: ''
    });
    bExtraKcal = dy.kcal;
  }

  /* ---------- 加餐包：每次 1–2 样，最多两次 ---------- */
  const roots = p.staple.filter(f => ['玉米', '红薯', '紫薯', '芋头', '土豆'].indexOf(f.n) > -1);
  const f1 = cyc(p.fruit, seed), f2 = cyc(p.fruit, seed + 1);
  const d1 = cyc(p.dairy, seed), d2 = cyc(p.dairy, seed + 1);
  const s1 = cyc(p.snack, seed);
  const r1 = cyc(roots, seed);

  const packs = [];
  const seenPack = {};
  const usedNonDairy = {};
  function addPack(list) {
    const foods = [];
    list.forEach(f => {
      if (!f) return;
      if (f.role !== 'dairy') {
        if (usedNonDairy[f.n]) return;
        usedNonDairy[f.n] = true;
      }
      foods.push(f);
    });
    if (!foods.length) return;
    const key = foods.map(f => f.n).join('+');
    if (seenPack[key]) return;
    seenPack[key] = true;
    packs.push(foods);
  }
  addPack([f1, d1]);
  addPack([f1, s1]);
  addPack([r1, d1]);
  addPack([f2, s1]);
  addPack([d2]);
  if (!packs.length) addPack([foodByName('苹果')]);

  // 单样加餐太少时补一份饼干/坚果，把一顿加餐撑到 200 kcal 左右
  const filler = foodByName('全麦饼干') || foodByName('核桃') || foodByName('苏打饼干');
  packs.forEach(pk => {
    if (pk.length === 1 && filler && pk.indexOf(filler) === -1) pk.push(filler);
  });

  function packDish(foods, flavor) {
    return {
      name: foods.map(f => f.n).join(' + '),
      items: foods.map(f => ({ food: f, need: !state.pantry.has(f.n) })),
      kcal: foods.reduce((s, f) => s + f.kcal, 0),
      category: '水果奶制品',
      flavor: flavor,
      steps: ['放在两餐之间吃', '水果洗净带皮或去皮', '奶类回温后再喝'],
      how: ''
    };
  }

  /* ---------- 热量平衡：午餐主食份量 + 加餐包数 ---------- */
  const lProtObj = lProt ? libToDish(lProt) : null;
  const lVegObj = lVeg ? libToDish(lVeg) : null;
  const dProtObj = dProt ? libToDish(dProt) : null;
  const dVegObj = dVeg ? libToDish(dVeg) : null;

  const baseFixed = bDishObj.kcal + bExtraKcal + (lProtObj ? lProtObj.kcal : 0) + (lVegObj ? lVegObj.kcal : 0) +
    (dProtObj ? dProtObj.kcal : 0) + (dVegObj ? dVegObj.kcal : 0) + dStaple.kcal;

  const ratioSet = [
    { r: 1, label: '1 碗' },
    { r: 1.25, label: '1 碗半' },
    { r: 0.75, label: '大半碗' },
    { r: 1.5, label: '2 碗' }
  ];

  let best = null;
  ratioSet.forEach(opt => {
    const lStaple = stapleDish(lStapleLib, opt.r, opt.label);
    for (let n = 0; n <= Math.min(2, packs.length); n++) {
      const snackKcal = packs.slice(0, n).reduce((s, pk) => s + pk.reduce((x, f) => x + f.kcal, 0), 0);
      const total = baseFixed + lStaple.kcal + snackKcal;
      const diff = Math.abs(total - target);
      const weight = diff * 100 + Math.abs(opt.r - 1) * 6 + n;
      if (!best || weight < best.weight) {
        best = { opt: opt, lStaple: lStaple, n: n, total: total, diff: diff, weight: weight };
      }
    }
  });

  const lStaple = best.lStaple;
  const snackDishes = [];
  packs.slice(0, best.n).forEach((pk, i) => {
    snackDishes.push(packDish(pk, i === 0 ? '上午加餐' : '下午加餐'));
  });
  snackDishes.forEach(d => d.items.forEach(it => { if (it.need) needBuy.add(it.food.n); }));

  /* ---------- 汇总 ---------- */
  const meals = [
    mkMealEngine('breakfast', '早餐', 'BREAKFAST', bDishes, '主食 1 份 · 蛋/奶 1 份'),
    mkMealEngine('lunch', '午餐', 'LUNCH', [lProtObj, lVegObj, lStaple], '主食 1 份 · 荤菜 1 份 · 蔬菜 1 份'),
    mkMealEngine('dinner', '晚餐', 'DINNER', [dProtObj, dVegObj, dStaple], '主食 ' + dLabel + ' · 荤菜 1 份 · 蔬菜 1 份'),
    mkMealEngine('snack', '加餐', 'SNACK', snackDishes, '两餐之间吃 · 水果 + 奶/坚果')
  ];

  const total = meals.reduce((s, m) => s + m.kcal, 0);

  // 结构缺口提示
  if (!lProtObj) missing.add('蛋白');
  if (!lVegObj || !dVegObj) missing.add('蔬菜');
  if (!best.n && total < target - 150) missing.add('水果 / 加餐');

  // 主食缺货也要提示
  [lStapleLib, dStapleLib].forEach(d => {
    if (d && !state.pantry.has(d.core[0])) needBuy.add(d.core[0]);
  });

  return {
    meals: meals,
    total: total,
    missing: Array.from(missing),
    needBuy: Array.from(needBuy)
  };
}
