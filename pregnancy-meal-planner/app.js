/* ============================================================
 * 孕期每日备餐生成器 · 交互与生成逻辑
 * 输入家里有的菜 → 规则引擎组合一日三餐 → 渲染卡片
 * 全部离线运行，不依赖任何接口；记录保存在浏览器本地。
 * ============================================================ */

/** 全局状态 */
const state = {
  stage: 'mid',       // early / mid / late
  pantry: new Set(),  // 已选食材名称
  seed: 0,            // 组合种子，「换一换」时递增
  day: null,          // 当前生成的一天菜单
  generated: false,
  inputNote: '',      // 输入框提示
  rawText: ''         // 用户输入过的原文，用于忌口扫描
};

/* ---------------- 基础工具 ---------------- */

/** 判断食材是否带某个标签 */
function has(food, tag) {
  return !!(food && food.tags && food.tags.indexOf(tag) > -1);
}

/** 按索引循环取数组中的一项 */
function cyc(arr, i) {
  if (!arr || !arr.length) return null;
  return arr[((i % arr.length) + arr.length) % arr.length];
}

/** 按名称查食材 */
function foodByName(name) {
  return FOODS.filter(f => f.n === name)[0] ||
    FOODS.filter(f => (f.alias || []).indexOf(name) > -1)[0] ||
    null;
}

/** 复制一份主食并改成指定份量 */
function scaled(food, ratio, label) {
  return Object.assign({}, food, {
    p: label,
    kcal: Math.round(food.kcal * ratio)
  });
}

/**
 * 把食材自带的加工提醒拼成一句话（比如豆角必须炒熟）
 * @param {Array} items 菜品里的食材项
 * @returns {string}
 */
function noteSuffix(items) {
  const notes = items
    .filter(it => it && it.food && it.food.note)
    .map(it => `注意：${it.food.n}${it.food.note}。`);
  return notes.join('');
}

/* ---------------- 输入解析 ---------------- */

/**
 * 从自由输入中解析食材
 * @param {string} text 用户输入
 * @returns {{matched: string[], unknown: string[]}}
 */
function parseInput(text) {
  const raw = (text || '').trim();
  if (!raw) return { matched: [], unknown: [] };

  const matched = [];
  const unknown = [];

  // 1) 按分隔符切开，逐段精确匹配（支持别名）
  const tokens = raw.split(/[\s,，、;；/|+＋和跟与]+/).filter(Boolean);
  tokens.forEach(tok => {
    const hit = findFood(tok);
    if (hit) matched.push(hit.n);
    else if (tok.length >= 2) unknown.push(tok);
  });

  // 2) 再对整段做包含匹配，覆盖「家里有菠菜鸡蛋」这种连写
  //    只接受 2 字以上的名称，避免“鸡”“鱼”这类单字误伤
  FOODS.forEach(f => {
    const names = [f.n].concat(f.alias || []).filter(nm => nm.length >= 2);
    const found = names.some(nm => raw.indexOf(nm) > -1);
    if (found && matched.indexOf(f.n) === -1) matched.push(f.n);
  });

  // 3) 过滤掉“家里有菠菜”这类含已识别食材的整句
  const cleanUnknown = unknown.filter(tok => {
    const containsMatched = matched.some(n => tok.indexOf(n) > -1);
    const isFiller = /^(家里|我家|我|有|还有|冰箱|剩|剩下)/.test(tok);
    return !containsMatched && !isFiller;
  });

  return { matched, unknown: cleanUnknown };
}

/** 用别名/全名精确匹配单个词 */
function findFood(token) {
  const t = (token || '').trim();
  if (!t) return null;
  return FOODS.filter(f => {
    const names = [f.n].concat(f.alias || []);
    return names.indexOf(t) > -1;
  })[0] || null;
}

/* ---------------- 食材篮子 ---------------- */

/** 把已选食材按角色分桶 */
function pantryBuckets() {
  const buckets = { staple: [], protein: [], dairy: [], veg: [], fruit: [], snack: [] };
  FOODS.forEach(f => {
    if (state.pantry.has(f.n) && buckets[f.role]) buckets[f.role].push(f);
  });
  return buckets;
}

/* ---------------- 菜单生成 ---------------- */

/** 生成/重排当前这一天 */
function generate() {
  if (!state.pantry.size) {
    state.generated = false;
    render();
    return;
  }
  state.day = buildDayEngine(state.seed, pantryBuckets(), STAGES[state.stage]);
  state.generated = true;
  state.lastMode = 'local';
  render();
}

/**
 * 组合一天的三餐 + 加餐
 * @param {number} seed 组合种子，决定在同类食材里挑哪一个
 * @param {object} p 分桶后的食材
 * @param {object} stage 阶段配置
 */
function buildDay(seed, p, stage) {
  const missing = new Set();
  const needBuy = new Set();

  /** 从某分类取一项；为空则用默认食材并标记需补买 */
  function take(list, i, fallback, missKey) {
    if (list.length) return { food: cyc(list, i), need: false };
    missing.add(missKey);
    const fb = foodByName(fallback);
    needBuy.add(fb.n);
    return { food: fb, need: true };
  }

  const soups = p.veg.filter(f => has(f, 'soup'));

  /* ---------- 早餐：主食 + 蛋白 + 一份菜或奶 ---------- */
  const bDishes = breakfastDishes(p, seed, missing, needBuy);

  /* ---------- 午餐 ---------- */
  const lStaple = take(p.staple, seed + 1, '米饭', '主食');
  const lProt = pickProtein(p, 'lunch', seed, missing, needBuy);
  const lMain = pickRecipeDish(lProt, seed, []);

  const lDishes = [
    lMain,
    { name: lStaple.food.n, items: [lStaple], oil: 0, flavor: '主食', how: stapleHow(lStaple.food) }
  ];
  const lVeg = takeVegDish(p, seed, lMain.need);
  if (lVeg) lDishes.push(lVeg);

  /* ---------- 晚餐 ---------- */
  const dRatio = stage.key === 'mid' ? 0.85 : 0.75;
  const dLabel = stage.key === 'mid' ? '大半碗' : '半碗';
  const dSt = take(p.staple, seed + 2, '米饭', '主食');
  const dStapleFood = scaled(dSt.food, dRatio, dLabel);
  const dProt = pickProtein(p, 'dinner', seed + 1, missing, needBuy);
  const dMain = pickRecipeDish(dProt, seed + 1, [lMain.name]);

  const dDishes = [dMain, {
    name: `${dStapleFood.n}（${dLabel}）`,
    items: [{ food: dStapleFood, need: dSt.need }],
    oil: 0,
    flavor: '主食',
    how: '主食只装' + dLabel + '，把胃口留给菜和蛋白。'
  }];
  const usedVeg = (lMain.need || []).concat(dMain.need || []).concat(lVeg ? lVeg.need : []);
  const dVeg = takeVegDish(p, seed + 1, usedVeg);
  if (dVeg) dDishes.push(dVeg);
  const soup = soups.length ? soupDish(cyc(soups, seed), seed) : null;
  if (soup) dDishes.push(soup);

  /* ---------- 加餐 ---------- */
  const snackDishes = [];
  const fruit = cyc(p.fruit, seed);
  if (fruit) {
    snackDishes.push({
      name: fruit.n, items: [{ food: fruit, need: false }], oil: 0, flavor: '水果',
      how: '两餐之间吃，别和正餐一起塞。'
    });
  }
  const extra = p.dairy.length ? cyc(p.dairy, seed + 2) : cyc(p.snack, seed);
  if (extra) {
    snackDishes.push({
      name: extra.n, items: [{ food: extra, need: false }], oil: 0,
      flavor: p.dairy.length ? '乳品' : '加餐',
      how: p.dairy.length ? '酸奶常温放 5 分钟再吃。' : '原味坚果，一次一小把。'
    });
  }
  if (!snackDishes.length) {
    missing.add('水果 / 加餐');
    const fb = foodByName('苹果');
    needBuy.add(fb.n);
    snackDishes.push({ name: fb.n, items: [{ food: fb, need: true }], oil: 0, flavor: '水果', how: '两餐之间吃一个。' });
  }

  /* ---------- 汇总 ---------- */
  const meals = [
    mkMeal('breakfast', '早餐', 'BREAKFAST', bDishes, '主食 1 份 · 蛋白 1 份 · 奶 1 杯'),
    mkMeal('lunch', '午餐', 'LUNCH', lDishes, '主食 1 碗 · 蛋白 1 掌心 · 蔬菜 2 拳'),
    mkMeal('dinner', '晚餐', 'DINNER', dDishes, '主食 ' + dLabel + ' · 蛋白 1 掌心 · 蔬菜 2 拳'),
    mkMeal('snack', '加餐', 'SNACK', snackDishes, '水果 1 份 · 奶类 1 份')
  ];

  return {
    meals,
    total: meals.reduce((s, m) => s + m.kcal, 0),
    missing: Array.from(missing),
    needBuy: Array.from(needBuy)
  };
}

/**
 * 早餐：按家里有的东西组合，保证「主食 + 蛋白 + 一份菜或奶」
 * 依次尝试 汤面 / 三明治 / 饺子 / 粥 / 炒饭 / 蒸根茎 / 包子，兜底小米粥
 * @returns {Array} 早餐菜品数组
 */
function breakfastDishes(p, seed, missing, needBuy) {
  const eggs = p.protein.filter(f => has(f, 'egg'));
  const dairy = p.dairy;
  const breads = p.staple.filter(f => has(f, 'bread'));
  const dumplings = p.staple.filter(f => has(f, 'dumpling'));
  const buns = p.staple.filter(f => has(f, 'bun') || f.n === '馒头');
  const noodles = p.staple.filter(f => has(f, 'noodle') || f.n === '面条' || f.n === '荞麦面');
  const porridges = p.staple.filter(f => has(f, 'porridge'));
  const roots = p.staple.filter(f => ['红薯', '紫薯', '玉米', '山药', '芋头', '土豆'].indexOf(f.n) > -1);
  const rice = p.staple.filter(f => ['米饭', '大米', '糙米饭', '紫米饭', '藜麦饭'].indexOf(f.n) > -1);
  const tomatoes = p.veg.filter(f => has(f, 'tomato'));
  const greens = p.veg.filter(f => has(f, 'green'));

  const dishes = [];
  let hasProtein = false;

  /** 加一个蛋：煎蛋 / 卤蛋 / 水煮蛋轮换 */
  function addEgg(d) {
    if (!eggs.length) return;
    const egg = cyc(eggs, d);
    const st = cyc([
      { name: '煎蛋', oil: 40, how: '少油小火煎到全熟，边缘微焦。' },
      { name: '卤蛋', oil: 0, how: '提前卤好，吃前加热，全熟。' },
      { name: '水煮蛋', oil: 0, how: '冷水下锅，水开后煮 8 分钟，全熟再吃。' }
    ], d);
    dishes.push({ name: st.name, flavor: '咸香', oil: st.oil, items: [{ food: egg, need: false }], how: st.how });
    hasProtein = true;
  }

  // 1) 番茄鸡蛋面
  if (noodles.length && eggs.length && tomatoes.length) {
    const nd = cyc(noodles, seed), egg = cyc(eggs, seed), tm = cyc(tomatoes, seed);
    dishes.push({
      name: `番茄鸡蛋${nd.n}`, flavor: '酸甜', oil: 30,
      items: [{ food: nd, need: false }, { food: egg, need: false }, { food: tm, need: false }],
      how: '番茄炒出汁加水煮开，下面煮熟，淋蛋液，少盐。' + noteSuffix([{ food: nd }])
    });
    hasProtein = true;
  }
  // 2) 煎蛋三明治
  else if (breads.length && eggs.length) {
    const br = cyc(breads, seed), egg = cyc(eggs, seed), salad = cyc(greens, seed);
    const items = [{ food: br, need: false }, { food: egg, need: false }];
    if (salad) items.push({ food: salad, need: false });
    dishes.push({
      name: '煎蛋三明治', flavor: '咸香', oil: 30, items,
      how: '面包烤脆，煎一个全熟蛋，夹上生菜，酱少抹。'
    });
    hasProtein = true;
  }
  // 3) 饺子 / 馄饨
  else if (dumplings.length) {
    const dm = cyc(dumplings, seed);
    const isWonton = dm.n === '馄饨';
    dishes.push({
      name: isWonton ? '小馄饨' : `煎${dm.n}`, flavor: '咸香',
      oil: isWonton ? 10 : 40,
      items: [{ food: dm, need: false }],
      how: isWonton ? '水开下锅，浮起后再煮 2 分钟，汤里少盐。' : '平底锅少油，煎到底部金黄，加少量水焖 3 分钟，确保馅熟透。'
    });
    hasProtein = true;
    if (eggs.length) addEgg(seed + 1);
  }
  // 4) 粥 + 蛋 + 凉拌小菜
  else if (porridges.length) {
    const pg = cyc(porridges, seed);
    dishes.push({
      name: `${pg.n}粥`, flavor: '原味', oil: 5,
      items: [{ food: pg, need: false }],
      how: `${pg.n}洗净加水煮 20 分钟，煮到软烂。`
    });
    addEgg(seed);
    if (greens.length) {
      const g = cyc(greens, seed);
      dishes.push({
        name: `凉拌${g.n}`, flavor: '爽口', oil: 15,
        items: [{ food: g, need: false }],
        how: `${g.n}焯熟过凉开水，加蒜末和醋拌匀，现拌现吃。` + noteSuffix([{ food: g }])
      });
    }
  }
  // 5) 蛋炒饭
  else if (rice.length && eggs.length) {
    const rc = cyc(rice, seed), egg = cyc(eggs, seed);
    dishes.push({
      name: '蛋炒饭', flavor: '咸香', oil: 60,
      items: [{ food: rc, need: false }, { food: egg, need: false }],
      how: '隔夜饭打散，鸡蛋炒散后下饭翻炒，少盐，可以撒点葱花。'
    });
    hasProtein = true;
  }
  // 6) 蒸根茎 + 蛋
  else if (roots.length) {
    const rt = cyc(roots, seed);
    dishes.push({
      name: `蒸${rt.n}`, flavor: '原味', oil: 0,
      items: [{ food: rt, need: false }],
      how: '上锅蒸 15 分钟，蒸透再吃。'
    });
    addEgg(seed + 1);
  }
  // 7) 包子 / 馒头 + 蛋
  else if (buns.length) {
    const bn = cyc(buns, seed);
    dishes.push({
      name: bn.n === '馒头' ? '蒸馒头' : `蒸${bn.n}`, flavor: '原味', oil: 0,
      items: [{ food: bn, need: false }],
      how: '上锅蒸 8 分钟，热透再吃。'
    });
    if (bn.n === '肉包') hasProtein = true;
    addEgg(seed);
  }
  // 8) 兜底：小米粥
  else {
    missing.add('主食');
    const fb = foodByName('小米');
    needBuy.add(fb.n);
    dishes.push({
      name: '小米粥', flavor: '原味', oil: 5,
      items: [{ food: fb, need: true }],
      how: '小米洗净加水煮 20 分钟。'
    });
    addEgg(seed);
  }

  // 蛋白兜底：没蛋就用奶，奶也没有就标「需补买鸡蛋」
  if (!hasProtein) {
    if (dairy.length) {
      const dy = cyc(dairy, seed);
      dishes.push({ name: dairyLabel(dy), flavor: '乳品', oil: 0, items: [{ food: dy, need: false }], how: '温热到 40℃ 左右，配主食一起喝。' });
    } else {
      missing.add('蛋白');
      const fb = foodByName('鸡蛋');
      needBuy.add(fb.n);
      dishes.push({ name: '水煮蛋', flavor: '原味', oil: 0, items: [{ food: fb, need: true }], how: '冷水下锅，水开后煮 8 分钟，全熟再吃。' });
    }
  }

  // 每天保证一份奶补钙；早餐已有乳品就不重复
  const hasDairy = dishes.some(d => d.items.some(it => it.food.role === 'dairy'));
  if (!hasDairy && dairy.length) {
    const dy = cyc(dairy, seed + 1);
    dishes.push({ name: dairyLabel(dy), flavor: '乳品', oil: 0, items: [{ food: dy, need: false }], how: '温热后再喝，别空腹喝凉的。' });
  }

  return dishes;
}

/** 选择蛋白来源：午餐偏肉，晚餐偏鱼和豆制品 */
function pickProtein(p, meal, d, missing, needBuy) {
  const eggs = p.protein.filter(f => has(f, 'egg'));
  const meats = p.protein.filter(f => has(f, 'meat') && !has(f, 'liver'));
  const fishes = p.protein.filter(f => has(f, 'fish'));
  const tofus = p.protein.filter(f => has(f, 'tofu'));
  const livers = p.protein.filter(f => has(f, 'liver'));

  let pool;
  if (meal === 'lunch') {
    pool = meats.length ? meats : (fishes.length ? fishes : (eggs.length ? eggs : (tofus.length ? tofus : livers)));
  } else {
    pool = fishes.length ? fishes : (tofus.length ? tofus : (eggs.length ? eggs : meats));
  }
  if (pool && pool.length) return { food: cyc(pool, d), need: false };

  missing.add('蛋白');
  const fb = foodByName('鸡蛋');
  if (needBuy) needBuy.add(fb.n);
  return { food: fb, need: true };
}

/**
 * 从真实菜谱库里选一道主菜
 * 只选「need 里的食材家里都有」的菜，且尽量避开今天已经用过的菜名
 * @param {object} prot 蛋白食材项
 * @param {number} d 轮换种子
 * @param {string[]} used 今天已用过的菜名
 * @returns {object} 菜品对象
 */
function pickRecipeDish(prot, d, used) {
  const f = prot.food;
  const book = PROTEIN_BOOK[f.n] || [];
  const ok = r => r.need.every(nm => state.pantry.has(nm));

  let pool = book.filter(r => ok(r) && used.indexOf(r.n) === -1);
  if (!pool.length) pool = book.filter(ok);
  if (!pool.length) return genericDish(prot);

  const r = cyc(pool, d);
  const items = [{ food: f, need: prot.need }].concat(
    r.need.map(nm => ({ food: foodByName(nm), need: false })).filter(it => it.food)
  );
  return {
    name: r.n,
    items: items,
    oil: r.oil,
    flavor: r.flavor,
    how: r.how + noteSuffix(items),
    need: r.need.slice()
  };
}

/** 菜谱库没覆盖时的兜底：按食材真实类别分支，绝不把虾仁当鱼 */
function genericDish(prot) {
  const f = prot.food;
  if (has(f, 'egg')) {
    return { name: '蒸蛋羹', items: [prot], oil: 15, flavor: '清淡', how: '蛋液加 1.5 倍温水打匀过筛，中小火蒸 10 分钟。', need: [] };
  }
  if (f.n === '虾仁') {
    return { name: '清炒虾仁', items: [prot], oil: 50, flavor: '咸鲜', how: '虾仁擦干，热锅少油快速翻炒到变色，少盐出锅。', need: [] };
  }
  if (has(f, 'shell')) {
    return { name: `姜葱炒${f.n}`, items: [prot], oil: 50, flavor: '咸鲜', how: `${f.n}洗净，热锅下姜葱爆香，倒入翻炒到全部开口或卷曲。`, need: [] };
  }
  if (has(f, 'fish')) {
    return { name: `清蒸${f.n}`, items: [prot], oil: 15, flavor: '清鲜', how: `${f.n}处理干净，鱼身铺姜丝，水开后蒸 8 分钟，淋少量生抽。`, need: [] };
  }
  if (has(f, 'tofu')) {
    return { name: '家常豆腐', items: [prot], oil: 70, flavor: '家常', how: '豆腐切块煎至微黄，加少量生抽和水焖 5 分钟。', need: [] };
  }
  return { name: `香煎${f.n}`, items: [prot], oil: 50, flavor: '焦香', how: `${f.n}擦干水汽，少油中小火煎到两面金黄。`, need: [] };
}

/**
 * 从家里剩下的蔬菜里配一道时蔬
 * 绿叶菜走蒜蓉 / 蚝油 / 清炒；其他蔬菜走专属做法或「清炒X」
 */
function takeVegDish(p, d, used) {
  const skip = used || [];
  const base = p.veg.filter(f => !has(f, 'tomato') && ['冬瓜', '海带', '紫菜'].indexOf(f.n) === -1);
  let pool = base.filter(f => skip.indexOf(f.n) === -1);
  // 家里只有一种菜时，宁可晚餐重复也不要没菜
  if (!pool.length) pool = base;
  if (!pool.length) return null;
  const greens = pool.filter(f => has(f, 'green'));
  return vegDish({ food: greens.length ? cyc(greens, d) : cyc(pool, d), need: false }, d);
}

/** 生成一道时蔬（菜名均为真实家常菜） */
function vegDish(taken, d) {
  const f = taken.food;
  if (has(f, 'green')) {
    const st = cyc(VEG_STYLES, d);
    return {
      name: st.name(f.n), items: [taken], oil: st.oil,
      flavor: st.label === '清炒' ? '家常' : st.label,
      how: st.how(f.n) + noteSuffix([taken]), need: [f.n]
    };
  }
  const sp = VEG_SPECIAL[f.n];
  if (sp) {
    return { name: sp.n, items: [taken], oil: sp.oil, flavor: sp.flavor, how: sp.how + noteSuffix([taken]), need: [f.n] };
  }
  return {
    name: `清炒${f.n}`, items: [taken], oil: 55, flavor: '家常',
    how: '大火快炒 2 分钟，少油少盐，别炒太久。' + noteSuffix([taken]), need: [f.n]
  };
}

/**
 * 汤品：只从真实汤谱里选，配料家里有才做
 * @param {object} soupFood 汤底蔬菜
 * @param {number} d 轮换种子
 * @returns {object|null} 没有可用汤谱时返回 null，宁可不喝汤也不拼假菜
 */
function soupDish(soupFood, d) {
  const book = SOUP_BOOK[soupFood.n] || [];
  const pool = book.filter(r => r.need.every(nm => state.pantry.has(nm)));
  if (!pool.length) return null;

  const r = cyc(pool, d);
  const items = [{ food: soupFood, need: false }].concat(
    r.need.map(nm => ({ food: foodByName(nm), need: false })).filter(it => it.food)
  );
  return { name: r.n, items: items, oil: r.oil, flavor: '鲜香', how: r.how, need: r.need.slice() };
}

/** 组装一餐：算总热量和最长耗时 */
function mkMeal(key, title, en, dishes, ratio) {
  const list = dishes.filter(Boolean);
  let kcal = 0;
  let time = 0;
  list.forEach(dish => {
    dish.items.forEach(it => { kcal += it.food.kcal; });
    kcal += dish.oil || 0;
    const t = Math.max.apply(null, dish.items.map(it => it.food.t || 0));
    if (t > time) time = t;
  });
  return { key, title, en, dishes: list, kcal, time: time + 5, ratio };
}

/** 主食的做法文案 */
function stapleHow(food) {
  if (has(food, 'porridge')) return `${food.n}洗净，加水煮 20 分钟，煮到软烂。`;
  if (food.n === '面条' || food.n === '荞麦面' || has(food, 'noodle')) return '水开下面煮 3–5 分钟，配少量青菜。';
  if (food.n === '馒头' || food.n === '全麦面包' || has(food, 'bread') || has(food, 'bun')) return '蒸热或烤一下，配蛋和菜一起吃。';
  if (food.n === '红薯' || food.n === '玉米' || food.n === '山药' || food.n === '紫薯' || food.n === '芋头') return '上锅蒸 15 分钟，蒸透再吃。';
  if (has(food, 'dumpling')) return '水开下锅煮到浮起，再煮 2 分钟，确保馅熟透。';
  return '提前煮好分装，吃前复热 2 分钟。';
}

/** 乳品的叫法 */
function dairyLabel(food) {
  if (has(food, 'milk')) return '温牛奶';
  if (has(food, 'yogurt')) return '无糖酸奶';
  if (has(food, 'soy')) return '热豆浆';
  return food.n;
}

/* ---------------- 忌口检测 ---------------- */

/**
 * 扫描输入中命中的忌口词
 * @param {string} text 原文 + 已选食材
 */
function scanAvoid(text) {
  const hits = [];
  AVOID.forEach(rule => {
    const hitKey = rule.keys.filter(k => text.indexOf(k) > -1)[0];
    if (hitKey) hits.push({ word: hitKey, why: rule.why });
  });
  return hits;
}

/* ---------------- 饮食记录 ---------------- */

const LOG_KEY = 'pmp_meal_log_v1';
let mealLog = loadLog();
let logTarget = null;                                  // 正在记录的菜 {slot, dish}
let logDraft = { ate: '吃了', sym: [], note: '' };     // 弹层里的临时选择

/** 从浏览器本地读取记录；环境不支持时返回空数组 */
function loadLog() {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(LOG_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list : [];
  } catch (e) {
    return [];
  }
}

/** 把记录写回浏览器本地 */
function saveLog() {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(LOG_KEY, JSON.stringify(mealLog));
  } catch (e) {
    /* 浏览器禁用了本地存储时，记录只在本次打开有效 */
  }
}

/** 今天的日期字符串 YYYY-MM-DD */
function todayStr() {
  const d = new Date();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return d.getFullYear() + '-' + m + '-' + day;
}

/** 把日期格式化成「12月10日 周三」 */
function fmtDate(str) {
  const parts = str.split('-');
  const d = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
  const w = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][d.getDay()];
  return Number(parts[1]) + '月' + Number(parts[2]) + '日 ' + w;
}

/** 打开记录弹层 */
function openLogModal(slot, dish) {
  logTarget = { slot: slot, dish: dish };
  logDraft = { ate: '吃了', sym: [], note: '' };
  el.logTitle.textContent = dish;
  el.logSub.textContent = slot + ' · ' + fmtDate(todayStr());
  el.logNote.value = '';
  renderDraft();
  el.logModal.hidden = false;
}

/** 关闭记录弹层 */
function closeLogModal() {
  el.logModal.hidden = true;
  logTarget = null;
}

/** 重绘弹层里的选项按钮 */
function renderDraft() {
  el.segAte.innerHTML = LOG_ATES.map(a =>
    `<button type="button" data-ate="${a}" class="${logDraft.ate === a ? 'on' : ''}">${a}</button>`
  ).join('');
  el.segSym.innerHTML = LOG_SYMPTOMS.map(s => {
    const on = s === '没有不适'
      ? (logDraft.sym.length === 0 ? 'on' : '')
      : (logDraft.sym.indexOf(s) > -1 ? 'on' : '');
    return `<button type="button" data-sym="${s}" class="${on}">${s}</button>`;
  }).join('');
}

/** 保存一条记录 */
function saveLogEntry() {
  if (!logTarget) return;
  mealLog.push({
    id: Date.now() + '_' + Math.random().toString(36).slice(2, 7),
    date: todayStr(),
    slot: logTarget.slot,
    dish: logTarget.dish,
    ate: logDraft.ate,
    sym: logDraft.sym.slice(),
    note: (el.logNote.value || '').trim()
  });
  saveLog();
  renderLog();
  closeLogModal();
}

/** 删除一条记录 */
function deleteLog(id) {
  mealLog = mealLog.filter(it => it.id !== id);
  saveLog();
  renderLog();
}

/** 单条记录的 HTML */
function logItemHTML(it) {
  const ateCls = it.ate === '没吃' ? 'bad' : (it.ate === '吃一半' ? 'mid' : 'ok');
  return `<div class="log-item">
    <span class="log-slot">${it.slot}</span>
    <span class="log-dish">${it.dish}</span>
    <span class="log-tag ${ateCls}">${it.ate}</span>
    ${it.sym.map(s => `<span class="log-tag bad">${s}</span>`).join('')}
    ${it.note ? `<span class="log-note">${it.note}</span>` : ''}
    <button class="log-del" data-del-log="${it.id}" aria-label="删除这条记录">×</button>
  </div>`;
}

/** 按日期倒序渲染记录清单 */
function renderLog() {
  if (!el.logBody) return;
  if (!mealLog.length) {
    el.logBody.innerHTML = '<p class="empty-tip">还没有记录。生成菜单后点每道菜右边的「记一笔」，记下吃没吃、有没有孕反，几天后就能看出哪些菜你真的吃得下。</p>';
    return;
  }
  const groups = {};
  mealLog.forEach(it => { (groups[it.date] = groups[it.date] || []).push(it); });
  const dates = Object.keys(groups).sort().reverse();
  el.logBody.innerHTML = dates.map(date => {
    const items = groups[date].slice().reverse();
    const ateNum = items.filter(i => i.ate !== '没吃').length;
    const badNum = items.filter(i => i.sym.length > 0).length;
    const head = date === todayStr() ? '今天 · ' + fmtDate(date) : fmtDate(date);
    return `<div class="log-day">
      <div class="log-day-head">
        <span class="log-date">${head}</span>
        <span class="log-stat">吃下 ${ateNum} 道 · 有反应 ${badNum} 道</span>
      </div>
      ${items.map(logItemHTML).join('')}
    </div>`;
  }).join('');
}

/* ---------------- 渲染 ---------------- */

/**
 * 当天菜单指纹：把每餐的菜名拼起来，用于判断「换一换」是否真的换了
 * @param {object} day 生成的一天菜单
 * @returns {string}
 */
function daySignature(day) {
  if (!day) return '';
  return day.meals.map(m => m.dishes.map(d => d.name).join('|')).join('||');
}

/** 换一换：种子 +1 重排；若组合没变化，提示食材太单一 */
function shuffleCombination() {
  // AI 方案下继续让模型换一套，不要悄悄退回本地规则
  if (state.lastMode === 'ai' && typeof generateAI === 'function') {
    generateAI({ shuffle: true });
    return;
  }
  const before = daySignature(state.day);
  state.seed += 1;
  generate();
  if (before && state.day && daySignature(state.day) === before) {
    state.inputNote = '食材太单一，换不出新组合；再加 1–2 样菜会更丰富';
    el.note.textContent = state.inputNote;
  }
}

const el = {
  stages: document.getElementById('stages'),
  quick: document.getElementById('quick'),
  picked: document.getElementById('picked'),
  pickedCount: document.getElementById('pickedCount'),
  input: document.getElementById('foodInput'),
  addBtn: document.getElementById('addBtn'),
  genBtn: document.getElementById('genBtn'),
  clearBtn: document.getElementById('clearBtn'),
  demoBtn: document.getElementById('demoBtn'),
  note: document.getElementById('inputNote'),
  result: document.getElementById('result'),
  stageMeta: document.getElementById('stageMeta'),
  logBody: document.getElementById('logBody'),
  logModal: document.getElementById('logModal'),
  logTitle: document.getElementById('logTitle'),
  logSub: document.getElementById('logSub'),
  logClose: document.getElementById('logClose'),
  segAte: document.getElementById('segAte'),
  segSym: document.getElementById('segSym'),
  logNote: document.getElementById('logNote'),
  logSave: document.getElementById('logSave')
};

/** 总渲染入口 */
function render() {
  renderStages();
  renderQuick();
  renderPicked();
  renderStageMeta();
  renderResult();
  el.note.textContent = state.inputNote;
}

/** 渲染阶段切换按钮 */
function renderStages() {
  el.stages.innerHTML = Object.keys(STAGES).map(k => {
    const s = STAGES[k];
    const on = state.stage === k ? ' on' : '';
    return `<button class="stage${on}" data-stage="${k}">
      <b>${s.name}</b><span>${s.weeks}</span>
    </button>`;
  }).join('');
}

/** 渲染阶段信息条 */
function renderStageMeta() {
  const s = STAGES[state.stage];
  el.stageMeta.innerHTML = `<b>${s.name} · ${s.weeks}</b>
    <span>目标 ${s.kcal} kcal / 天 · ${s.focus}</span>`;
}

/** 渲染快捷食材（保留滚动位置） */
function renderQuick() {
  const keep = el.quick.scrollTop;
  el.quick.innerHTML = QUICK_GROUPS.map(g => {
    const chips = g.items.map(n => {
      const on = state.pantry.has(n) ? ' on' : '';
      return `<button class="chip${on}" data-food="${n}">${n}</button>`;
    }).join('');
    return `<div class="qgroup"><div class="qtitle">${g.title}</div><div class="chips">${chips}</div></div>`;
  }).join('');
  el.quick.scrollTop = keep;
}

/** 渲染已选食材 */
function renderPicked() {
  const list = Array.from(state.pantry);
  el.pickedCount.textContent = list.length;
  if (!list.length) {
    el.picked.innerHTML = '<p class="empty-tip">还没选食材，点上面的常用菜，或在输入框里直接写。</p>';
    return;
  }
  el.picked.innerHTML = list.map(n =>
    `<span class="tag">${n}<button data-remove="${n}" aria-label="移除${n}">×</button></span>`
  ).join('');
}

/** 渲染结果区 */
function renderResult() {
  if (!state.generated || !state.day) {
    el.result.innerHTML = `<div class="blank">
      <div class="blank-idx">01</div>
      <h2>先告诉我家里有什么</h2>
      <p>点选或输入食材，按「生成今日三餐」，自动排出早午晚 + 加餐，并算出热量、耗时和配比。</p>
      <div class="blank-hint">例：菠菜、鸡蛋、番茄、鸡胸肉、米饭、牛奶</div>
    </div>`;
    return;
  }

  const day = state.day;
  const target = STAGES[state.stage].kcal;
  const pct = Math.min(100, Math.round(day.total / target * 100));
  const diff = target - day.total;

  const head = `
    <div class="summary">
      <div class="sum-main">
        <div class="sum-kcal"><b>${day.total}</b><span>kcal · 今日合计</span></div>
        <div class="sum-meta">目标 ${target} kcal · ${diff > 0 ? '还差 ' + diff : '超出 ' + Math.abs(diff)} kcal</div>
        <div class="sum-bar"><i style="width:${pct}%"></i></div>
      </div>
      <div class="sum-side">
        <button class="shuffle" data-shuffle>换一换组合</button>
        <div class="sum-tip">${advice(day.total, target)}</div>
      </div>
    </div>`;

  const meals = day.meals.map(mealHTML).join('');
  const alerts = alertsHTML(day);

  el.result.innerHTML = head + `<div class="meals">${meals}</div>` + alerts;
}

/** 按热量差给一句建议 */
function advice(total, target) {
  const d = target - total;
  if (d > 250) return '还差得比较多，按下面「怎么补」加一份就够。';
  if (d > 100) return '差一点点，加一份水果或半杯牛奶。';
  if (d < -200) return '超得有点多，主食减 1/4 碗，汤少喝一碗。';
  if (d < -80) return '略超一点，主食少盛两口就行。';
  return '热量刚好落在目标区间，保持这个量。';
}

/** 单餐卡片：每道菜单独一行，带「记一笔」按钮 */
function mealHTML(meal) {
  const dishes = meal.dishes.map(d => {
    const items = d.items.map(it => {
      const cls = it.need ? 'food need' : 'food';
      const flag = it.need ? '<b>需补买</b>' : '';
      return `<span class="${cls}">${it.food.n}<em>${it.food.p}</em>${flag}</span>`;
    }).join('');
    return `<div class="dish-block">
      <div class="dish-row">
        <span class="dish-name">${d.name}</span>
        <span class="dish-flavor">${d.flavor || '家常'}</span>
        <button class="log-btn" data-log-dish="${d.name}" data-log-slot="${meal.title}">记一笔</button>
      </div>
      <div class="foods">${items}</div>
      ${d.steps && d.steps.length
        ? (() => {
            const head = d.steps.slice(0, 6);
            const rest = d.steps.slice(6);
            const list = arr => `<ol class="steps" start="${arr === head ? 1 : 7}">${arr.map(s => `<li>${s}</li>`).join('')}</ol>`;
            return list(head) + (rest.length
              ? `<details class="steps-more"><summary>展开其余 ${rest.length} 步</summary>${list(rest)}</details>`
              : '');
          })()
        : `<p class="dish-how">${d.how}</p>`}
    </div>`;
  }).join('');

  return `<article class="meal">
    <header class="meal-head">
      <span class="meal-title">${meal.title}</span>
      <span class="meal-en">${meal.en}</span>
      <span class="meal-kcal">${meal.kcal} kcal</span>
      <span class="meal-time">${meal.time} min</span>
    </header>
    <div class="meal-body">
      ${dishes}
      <div class="ratio">${meal.ratio}</div>
    </div>
  </article>`;
}

/** 忌口 + 营养缺口 + 需补买 + 限量 + 加量建议 */
function alertsHTML(day) {
  const rawText = [state.rawText, Array.from(state.pantry).join(' ')].join(' ');
  const avoidHits = scanAvoid(rawText);
  const target = STAGES[state.stage].kcal;

  let html = '<div class="alerts">';

  if (avoidHits.length) {
    html += `<section class="alert danger">
      <div class="alert-head"><b>这些先别吃</b><span>AVOID</span></div>
      <ul>${avoidHits.map(h => `<li><b>${h.word}</b>${h.why}</li>`).join('')}</ul>
    </section>`;
  }

  if (day.missing.length) {
    const fix = {
      '主食': '缺主食，加米饭 / 面条 / 红薯任一份',
      '蛋白': '缺蛋白，加鸡蛋、豆腐或牛奶',
      '绿叶菜': '缺绿叶菜，叶酸和膳食纤维都会不够',
      '蔬菜': '缺蔬菜，叶酸和膳食纤维都会不够',
      '水果 / 加餐': '缺加餐，备点水果或无糖酸奶'
    };
    html += `<section class="alert warn">
      <div class="alert-head"><b>营养还差这几样</b><span>GAP</span></div>
      <ul>${day.missing.map(m => `<li><b>${m}</b>${fix[m] || '建议补充'}</li>`).join('')}</ul>
    </section>`;
  }

  const gap = target - day.total;
  if (gap > 100) {
    html += `<section class="alert warn">
      <div class="alert-head"><b>还差 ${gap} kcal，怎么补</b><span>TOP UP</span></div>
      <ul>
        <li><b>${gap > 300 ? '加 1 份主食' : '加 1 份奶'}</b>${gap > 300 ? '半碗米饭或一根玉米，约 150–200 kcal' : '牛奶 250ml 或酸奶 150g，约 100–160 kcal'}</li>
        <li><b>再加 1 份水果</b>苹果、橙子、蓝莓任一，约 60–90 kcal</li>
        <li><b>少吃多餐</b>拆成两顿加餐，比一次吃完更舒服</li>
      </ul>
    </section>`;
  }

  if (day.needBuy.length) {
    html += `<section class="alert buy">
      <div class="alert-head"><b>清单里要补买</b><span>BUY</span></div>
      <div class="buy-tags">${day.needBuy.map(n => `<span>${n}</span>`).join('')}</div>
    </section>`;
  }

  // 限量食材（如猪肝）单独提醒次数
  const limited = [];
  day.meals.forEach(m => m.dishes.forEach(d => d.items.forEach(it => {
    if (it.food.limit && limited.indexOf(it.food.n) === -1) limited.push(it.food.n);
  })));
  if (limited.length) {
    html += `<section class="alert warn">
      <div class="alert-head"><b>这几样要限量</b><span>LIMIT</span></div>
      <ul>${limited.map(n => `<li><b>${n}</b>${(foodByName(n) || {}).limit || '适量'}</li>`).join('')}</ul>
    </section>`;
  }

  html += `<p class="disclaimer">热量按家常份量估算；有妊娠糖尿病、贫血或体重增长异常，请以产检医生和营养师的方案为准。</p>`;
  html += '</div>';
  return html;
}

/* ---------------- 事件 ---------------- */

/** 切换食材选中状态 */
function toggleFood(name) {
  if (state.pantry.has(name)) state.pantry.delete(name);
  else state.pantry.add(name);
  state.inputNote = '';
  if (state.generated) generate(); else render();
}

/** 从输入框加入食材 */
function addFromInput() {
  const text = el.input.value;
  const res = parseInput(text);
  if (!res.matched.length && !res.unknown.length) {
    state.inputNote = '先写点东西，比如：菠菜、鸡蛋、番茄';
    render();
    return;
  }
  res.matched.forEach(n => state.pantry.add(n));
  state.rawText += ' ' + text;
  state.inputNote = res.matched.length
    ? `已加入 ${res.matched.length} 种：${res.matched.join('、')}`
    : `没认出来：${res.unknown.join('、')}，可以直接点上面的常用菜`;
  el.input.value = '';
  if (state.generated) generate(); else render();
}

/** 绑定全部交互 */
function bindEvents() {
  document.addEventListener('click', e => {
    const foodBtn = e.target.closest('[data-food]');
    if (foodBtn) { toggleFood(foodBtn.getAttribute('data-food')); return; }

    const rm = e.target.closest('[data-remove]');
    if (rm) { toggleFood(rm.getAttribute('data-remove')); return; }

    const st = e.target.closest('[data-stage]');
    if (st) {
      state.stage = st.getAttribute('data-stage');
      if (state.generated) generate(); else render();
      return;
    }

    const sh = e.target.closest('[data-shuffle]');
    if (sh) { shuffleCombination(); return; }

    const lg = e.target.closest('[data-log-dish]');
    if (lg) {
      openLogModal(lg.getAttribute('data-log-slot'), lg.getAttribute('data-log-dish'));
      return;
    }

    const del = e.target.closest('[data-del-log]');
    if (del) { deleteLog(del.getAttribute('data-del-log')); return; }
  });

  el.addBtn.addEventListener('click', addFromInput);
  el.input.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); addFromInput(); }
  });

  el.genBtn.addEventListener('click', () => {
    if (!state.pantry.size) {
      state.inputNote = '先选几样家里有的菜，再生成';
      render();
      return;
    }
    generate();
  });

  el.clearBtn.addEventListener('click', () => {
    state.pantry.clear();
    state.rawText = '';
    state.generated = false;
    state.seed = 0;
    state.day = null;
    state.inputNote = '';
    el.input.value = '';
    render();
  });

  el.demoBtn.addEventListener('click', () => {
    ['米饭', '鸡蛋', '番茄', '菠菜', '鸡胸肉', '牛奶', '苹果', '豆腐']
      .forEach(n => state.pantry.add(n));
    state.inputNote = '已载入示例：米饭、鸡蛋、番茄、菠菜、鸡胸肉、牛奶、苹果、豆腐';
    state.seed = 0;
    generate();
  });

  // 记录弹层
  el.logClose.addEventListener('click', closeLogModal);
  el.logModal.addEventListener('click', e => {
    if (e.target === el.logModal) closeLogModal();
  });
  el.segAte.addEventListener('click', e => {
    const b = e.target.closest('[data-ate]');
    if (!b) return;
    logDraft.ate = b.getAttribute('data-ate');
    renderDraft();
  });
  el.segSym.addEventListener('click', e => {
    const b = e.target.closest('[data-sym]');
    if (!b) return;
    const s = b.getAttribute('data-sym');
    if (s === '没有不适') {
      logDraft.sym = [];
    } else {
      const i = logDraft.sym.indexOf(s);
      if (i > -1) logDraft.sym.splice(i, 1); else logDraft.sym.push(s);
    }
    renderDraft();
  });
  el.logSave.addEventListener('click', saveLogEntry);
}

/* ---------------- 启动 ---------------- */
bindEvents();
render();
renderLog();
