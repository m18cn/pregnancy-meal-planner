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
 * 一天里同一「清淡做法」最多出现几次。
 * 只约束 清蒸/蒸/煮 —— 这三类连着吃才是「三餐都在吃水煮菜」的体感来源。
 * 按「清淡类合计」计数，不是各算各的：否则 清蒸×2 + 煮×1 仍是三顿水煮。
 * 炒、烧、炖、煎、凉拌风味不同，不设上限：给它们也设上限会为了换做法去挑高热量菜，
 * 实测能把一天热量从 ±11 打偏到 ±301，反而更差。
 */
const BLAND_COOK_LIMIT = 2;
const BLAND_COOKS = ['清蒸', '蒸', '煮'];

/** 该做法是否属于「清淡、连着吃会腻」的那一类 */
function isBlandCook(cook) {
  return BLAND_COOKS.indexOf(cook) > -1;
}

/**
 * 单菜主做法标签（菜名优先、steps 显式兜底），判定逻辑在 app.js 的 dishTraits。
 * app.js 晚于本文件加载，所以只能调用时解析；取不到就返回空串，引擎照常工作。
 * @param {object} d DISH_LIB 条目
 * @returns {string}
 */
function primaryCook(d) {
  if (typeof dishTraits !== 'function') return '';
  const t = dishTraits(d);
  return (t && t.cooks && t.cooks[0]) || '';
}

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

  const dish = {
    name: d.name,
    items: items,
    kcal: d.kcal,
    category: d.category,
    flavor: flavor || (d.category === '优质蛋白' ? '荤菜' : (d.category === '主食' ? '主食' : '时蔬')),
    steps: d.steps,
    how: d.steps.join(' ')
  };
  // 把「快速模式超时兜底」标记带到渲染层，否则提示会丢
  if (d.quickFallback) dish.quickFallback = true;
  return dish;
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
  let blandUsed = 0;                 // 今天已选的清淡做法（清蒸/蒸/煮）菜数
  const target = stage.kcal;

  /** 记下当天已用的菜名 / 食材 / 做法类别，并同步补买清单 */
  function remember(d) {
    usedNames.push(d.name);
    d.core.forEach(n => {
      usedCore.push(n);
      if (!state.pantry.has(n)) needBuy.add(n);
    });
    if (isBlandCook(primaryCook(d))) blandUsed += 1;
  }

  /**
   * 候选打分：命中率优先，其次缺得少、复用少
   * @param {Array} pool 候选池
   * @param {boolean} strictReuse 是否要求「至少一样今天还没用过的食材」
   * @param {boolean} strictCook 是否排除「清淡做法今天已经用满 BLAND_COOK_LIMIT 次」的菜
   */
  function candidates(pool, strictReuse, strictCook) {
    // 「今天不舒服」时先把不合口味的菜剔掉；剔完为空则不过滤，保证总有菜可选
    const blocks = (typeof feelingBlocks === 'function') ? feelingBlocks() : [];
    const pool2 = blocks.length
      ? (pool.filter(d => !blocks.some(b => b.test(d))).length
        ? pool.filter(d => !blocks.some(b => b.test(d)))
        : pool)
      : pool;

    // 「今天不想做饭」：单餐只保留单菜耗时 <= QUICK_LIMIT 的菜。
    // 耗时口径与渲染一致（dishMinutes：core 食材 FOODS.t 最大值，缺失按 0），
    // 不把整餐 +5 的固定开销算进筛选，避免误伤本来能做的菜。
    // 该餐位若一个都不满足，这里不过滤、交给 pick() 走「超时兜底」。
    const quickOn = state.quickMode === true && typeof dishMinutes === 'function';
    const quickPool = quickOn
      ? pool2.filter(d => dishMinutes(d).minutes <= (typeof QUICK_LIMIT === 'number' ? QUICK_LIMIT : 15))
      : pool2;
    const obeyQuick = !quickOn || quickPool.length > 0;
    const base = obeyQuick ? quickPool : pool2;

    return base
      .filter(d => !d.avoid || d.avoid.indexOf(stage.key) === -1)
      .filter(d => usedNames.indexOf(d.name) === -1)
      .map(d => {
        const hit = d.core.filter(n => state.pantry.has(n)).length;
        const reuse = d.core.filter(n => usedCore.indexOf(n) > -1).length;
        const cook = primaryCook(d);
        const bland = isBlandCook(cook);
        // 用户记过「没吃 / 有反应」的菜降权；只降不排除，避免选项被清空
        const dislike = (typeof dishFeedback === 'function' && dishFeedback().bad.has(d.name)) ? 1 : 0;
        return {
          d: d, hit: hit, miss: d.core.length - hit, score: hit / d.core.length,
          reuse: reuse, dislike: dislike, cook: cook, bland: bland
        };
      })
      .filter(x => !strictReuse || x.reuse < x.d.core.length)
      // 清淡类今天已选满：只在还有别的做法可选时排除，池子太窄会自动放宽
      .filter(x => !strictCook || !x.bland || blandUsed < BLAND_COOK_LIMIT);
  }

  /**
   * 从池子里选一道菜；先要求「有一样新食材」，没有再放宽
   * 允许缺 1 样辅料，缺的自动进补买清单
   *
   * 快速模式下若整个池子都没有 <= QUICK_LIMIT 的菜，
   * 这里退回「耗时最短」并给菜品打上 quickFallback 标记，
   * 由渲染层标出「超时兜底」——不报错、不留空。
   */
  function pick(pool, s) {
    // 逐级放宽：先要求「有一样新食材 + 做法没做满」，再单独放宽做法，最后放宽食材复用
    let list = candidates(pool, true, true);
    if (!list.length) list = candidates(pool, false, true);
    if (!list.length) list = candidates(pool, true, false);
    if (!list.length) list = candidates(pool, false, false);

    const quickOn = state.quickMode === true && typeof dishMinutes === 'function';
    const limit = typeof QUICK_LIMIT === 'number' ? QUICK_LIMIT : 15;
    const anyQuick = quickOn && list.some(x => dishMinutes(x.d).minutes <= limit);

    if (quickOn && list.length && !anyQuick) {
      // 整池都超时：按耗时升序，取最短的那道作为兜底
      const sorted = list.slice().sort((a, b) => {
        const d = dishMinutes(a.d).minutes - dishMinutes(b.d).minutes;
        return d || a.dislike - b.dislike || b.score - a.score;
      });
      const chosen = sorted[0].d;
      remember(chosen);
      return Object.assign({}, chosen, { quickFallback: true });
    }

    for (let allow = 1; allow <= 3; allow++) {
      const ok = list.filter(x => x.miss <= allow);
      if (!ok.length) continue;
      ok.sort((a, b) =>
        a.dislike - b.dislike ||
        b.score - a.score || a.miss - b.miss || a.reuse - b.reuse || a.d.kcal - b.d.kcal);
      // 取前 3 个较优候选轮换，保证「换一换」真的能变
      const shortlist = ok.slice(0, Math.min(3, ok.length));
      const chosen = cyc(shortlist, s).d;
      remember(chosen);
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

/** 乳品的叫法 */
function dairyLabel(food) {
  if (has(food, 'milk')) return '温牛奶';
  if (has(food, 'yogurt')) return '无糖酸奶';
  if (has(food, 'soy')) return '热豆浆';
  return food.n;
}
