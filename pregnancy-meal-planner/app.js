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
  rawText: '',        // 用户输入过的原文，用于忌口扫描
  feelings: new Set(),// 今天的身体状态：恶心 / 烧心 / 胀气 / 便秘
  quickMode: false    // 「今天不想做饭」：单餐只选耗时 <= 15 分钟的菜
};

/* ---------------- 菜品特征与耗时 ---------------- */

/**
 * 做法标签：只表达「怎么做」。
 * 长词在前，保证「清蒸」不被「蒸」抢先、「红烧」不被「烧」抢先。
 */
const COOK_TAGS = [
  ['红烧', '红烧'], ['清蒸', '清蒸'], ['清炒', '清炒'], ['蒜蓉', '蒜蓉'],
  ['蚝油', '蚝油'], ['凉拌', '凉拌'], ['爆炒', '爆炒'], ['干煸', '干煸'],
  ['炖', '炖煮'], ['焖', '焖'], ['烤', '烤'], ['炸', '炸'], ['煎', '煎'],
  ['蒸', '蒸'], ['炒', '炒'], ['煮', '煮'], ['拌', '凉拌'], ['烧', '红烧'], ['卤', '卤']
];

/** 形态标签：只表达「成品是什么形态」，与主食词（面/饭/饼）分开统计 */
const FORM_TAGS = [
  ['汤', '带汤'], ['羹', '羹粥'], ['粥', '羹粥'], ['糊', '羹粥']
];

/**
 * 步骤里的形态线索：菜名没写“汤/羹/粥”，但做法明确是汤面、汤饭一类时，
 * 仍然归为「带汤」。只认这些明确动作，避免把普通炒菜误判成汤。
 */
const FORM_STEP_HINTS = ['加水煮开', '煮成汤', '汤汁', '高汤', '水煮开', '煮开'];

/**
 * 从菜名 + steps 提取确定性标签。
 * 规则：菜名优先；菜名无命中才用 steps 兜底，且只取「步骤顺序里第一个命中的主动作」，
 * 不全扫拼接，避免「先焯水后红烧」被误判成焯。
 * 长词优先：命中「清蒸」后不再把「蒸」当独立标签（同一条规则只记一个做法）。
 * 预处理词（焯/洗/切/腌）不参与判定。flavor 是运行时字段，这里不读。
 */
function dishTraits(d) {
  const name = String((d && d.name) || '');
  const steps = (d && d.steps) || [];
  const cooks = [];
  const forms = [];

  // 1) 菜名优先：长词先匹配，被更长词覆盖的短词不再计入
  const matched = [];
  for (const [word, tag] of COOK_TAGS) {
    let at = name.indexOf(word);
    while (at > -1) {
      matched.push({ word, tag, at, len: word.length });
      at = name.indexOf(word, at + 1);
    }
  }
  // 短词的整段区间若落在某个更长词内，视为重复，丢弃
  const coveredBy = (m) => matched.some((o) => o !== m && o.len > m.len
    && o.at <= m.at && o.at + o.len >= m.at + m.len);
  const kept = matched.filter((m) => !coveredBy(m));
  // 长词优先排序，保证「清蒸」稳定排在「蒸」之前
  kept.sort((a, b) => b.len - a.len || a.at - b.at);
  kept.forEach((m) => {
    if (cooks.indexOf(m.tag) === -1) cooks.push(m.tag);
  });
  for (const [word, tag] of FORM_TAGS) {
    if (name.indexOf(word) > -1 && forms.indexOf(tag) === -1) forms.push(tag);
  }

  // 2) 菜名没给出做法时，用 steps 里的第一个主动作
  if (!cooks.length) {
    const mapped = steps
      .map((s) => COOK_TAGS.find(([word]) => String(s).indexOf(word) > -1))
      .filter(Boolean);
    if (mapped.length) cooks.push(mapped[0][1]);
  }
  // 形态也可能只在 steps 里出现（如「加水煮开」而菜名没写“汤”）
  if (!forms.length) {
    const mapped = steps
      .map((s) => FORM_TAGS.find(([word]) => String(s).indexOf(word) > -1))
      .filter(Boolean);
    if (mapped.length) forms.push(mapped[0][1]);
    else if (steps.some((s) => FORM_STEP_HINTS.some((h) => String(s).indexOf(h) > -1))) {
      forms.push('带汤');
    }
  }

  return { cooks, forms };
}

/**
 * 单菜备餐耗时：core 食材 FOODS.t 的最大值（不求和——切菜可并行，煮炖不能）。
 * 缺失 t、或食材不在 FOODS 里时按 0 计，并把 missing 记下来供文案标注。
 */
function dishMinutes(d) {
  let best = 0;
  let missing = 0;
  const core = (d && d.core) || [];
  core.forEach((n) => {
    const f = foodByName(n);
    if (!f) { missing += 1; return; }
    const t = typeof f.t === 'number' ? f.t : 0;
    if (t > best) best = t;
  });
  return { minutes: best, missing, incomplete: missing > 0 };
}

/** 快速模式阈值：单菜耗时阈值 */
const QUICK_LIMIT = 15;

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

/**
 * 「今天不舒服」状态下不宜做的菜：油多、太腻、刺激。
 * 数据取自菜品自身的 flavor / oil 字段，不新增任何食材或菜谱。
 */
const FEELING_AVOID = {
  '恶心': { label: '恶心', test: d => (d.oil || 0) >= 50 || d.flavor === '咖喱' },
  '烧心': { label: '烧心', test: d => d.flavor === '微辣' || d.flavor === '酸甜' || d.flavor === '咖喱' },
  '胀气': { label: '胀气', test: d => d.flavor === '咖喱' },
  '便秘': { label: '便秘', test: d => false }
};

/** 当前感受是否可以排除某道菜；无感受时不排除任何菜 */
function feelingBlocks() {
  const keys = state.feelings ? Array.from(state.feelings) : [];
  return keys.map(k => FEELING_AVOID[k]).filter(Boolean);
}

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
let logDate = '';                                      // 要记到哪一天，空表示今天

/**
 * 菜品反馈库：把「记一笔」的记录汇总成按菜名的结论，供推荐时降权。
 * 只读 mealLog，不改动记录本身。
 * @returns {{good: Set<string>, bad: Set<string>, stats: Array}}
 *   good 吃得下（没吐、没反胃）的菜；bad 吃不下或有反应的菜
 */
function dishFeedback() {
  const by = {};
  mealLog.forEach(it => {
    const s = by[it.dish] || (by[it.dish] = { dish: it.dish, n: 0, ok: 0, bad: 0 });
    s.n += 1;
    if (it.ate !== '没吃' && it.sym.length === 0) s.ok += 1;
    else s.bad += 1;
  });
  const stats = Object.keys(by).map(k => by[k]).sort((a, b) => b.bad - a.bad || b.n - a.n);
  const good = new Set();
  const bad = new Set();
  stats.forEach(s => {
    if (s.bad > s.ok) bad.add(s.dish);
    else if (s.ok > s.bad) good.add(s.dish);
  });
  return { good, bad, stats };
}

/** 单条记录里的菜名做转义，避免备注/菜名里的尖括号被当成标签 */
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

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

/** 打开记录弹层；date 用于补记（如昨晚忘了记），留空表示今天 */
function openLogModal(slot, dish, date) {
  logTarget = { slot: slot, dish: dish };
  logDate = date || todayStr();
  logDraft = { ate: '吃了', sym: [], note: '' };
  el.logTitle.textContent = dish;
  el.logSub.textContent = slot + ' · ' + fmtDate(logDate);
  el.logNote.value = '';
  if (el.logDate) el.logDate.value = logDate;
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

/** 保存一条记录（日期取弹层里选的，缺省今天，用于补记） */
function saveLogEntry() {
  if (!logTarget) return;
  const chosen = (el.logDate && el.logDate.value) || logDate || todayStr();
  mealLog.push({
    id: Date.now() + '_' + Math.random().toString(36).slice(2, 7),
    date: chosen > todayStr() ? todayStr() : chosen,   // 不允许记到未来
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

/** 单条记录的 HTML（字段全部转义：备注与菜名都可能含用户输入的尖括号） */
function logItemHTML(it) {
  const ateCls = it.ate === '没吃' ? 'bad' : (it.ate === '吃一半' ? 'mid' : 'ok');
  return `<div class="log-item">
    <span class="log-slot">${esc(it.slot)}</span>
    <span class="log-dish">${esc(it.dish)}</span>
    <span class="log-tag ${ateCls}">${esc(it.ate)}</span>
    ${(it.sym || []).map(s => `<span class="log-tag bad">${esc(s)}</span>`).join('')}
    ${it.note ? `<span class="log-note">${esc(it.note)}</span>` : ''}
    <button class="log-again" data-relog-dish="${esc(it.dish)}" data-relog-slot="${esc(it.slot)}" data-relog-date="${esc(it.date)}" aria-label="按这一天的日期再记一笔">补记</button>
    <button class="log-del" data-del-log="${esc(it.id)}" aria-label="删除这条记录">×</button>
  </div>`;
}

/**
 * 「吃得下 / 吃不下」小结：兑现「几天后就能看出哪些菜你真的吃得下」这句承诺。
 * 记录少于 2 条时不显示，避免单条记录就下结论。
 */
function feedbackHTML() {
  if (mealLog.length < 2) return '';
  const { good, bad } = dishFeedback();
  const chips = (list, cls) => list.map(n => `<span class="fb-chip ${cls}">${esc(n)}</span>`).join('');
  // 导出入口在所有分支都要出现：记录还不成结论时，用户同样需要备份
  const exportBtn = `<button class="fb-export" data-export-log>导出记录（JSON）</button>`;
  if (!good.size && !bad.size) {
    return `<div class="log-feedback"><p>已记录 ${mealLog.length} 条，继续记几天就能看出偏好。</p>${exportBtn}</div>`;
  }
  return `<div class="log-feedback">
    ${bad.size ? `<div class="fb-row"><b>这些先别做</b>${chips(Array.from(bad), 'bad')}</div>` : ''}
    ${good.size ? `<div class="fb-row"><b>吃得下的</b>${chips(Array.from(good), 'good')}</div>` : ''}
    ${exportBtn}
  </div>`;
}

/** 导出记录为 JSON 文件：数据只在本机，丢了没法找回 */
function exportLog() {
  const data = JSON.stringify({ version: 1, exported_at: new Date().toISOString(), items: mealLog }, null, 2);
  const blob = new Blob([data], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'meal-log-' + todayStr() + '.json';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 0);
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
  el.logBody.innerHTML = feedbackHTML() + dates.map(date => {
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
  logSave: document.getElementById('logSave'),
  logDate: document.getElementById('logDate'),
  feelings: document.getElementById('feelings'),
  quickToggle: document.getElementById('quickToggle'),
  shoppingBox: document.getElementById('shoppingBox'),
  traitNote: document.getElementById('traitNote')
};

/* ---------------- 采购清单 ---------------- */

const SHOP_KEY = 'pmp_shopping_checked_v1';

/** 读取已勾选的食材（按食材名）；旧数据缺失或损坏时返回空对象 */
function loadShoppingChecked() {
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw = localStorage.getItem(SHOP_KEY);
    const obj = raw ? JSON.parse(raw) : {};
    return obj && typeof obj === 'object' && !Array.isArray(obj) ? obj : {};
  } catch (e) {
    return {};
  }
}

let shoppingChecked = loadShoppingChecked();

/** 写回已勾选状态 */
function saveShoppingChecked() {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(SHOP_KEY, JSON.stringify(shoppingChecked));
  } catch (e) {
    /* 存储被禁用时只在本次有效 */
  }
}

/**
 * 采购清单：直接来自 day.needBuy（只有食材名，不猜分类和用量），按名去重。
 * 勾选状态按食材名持久化到 localStorage，跨菜单保留——用户可能还没买完。
 */
function renderShopping() {
  // 直接按 id 取，保证写到当前 DOM 节点（el 是加载时快照）
  const box = document.getElementById('shoppingBox');
  if (!box) return;
  const day = state.day;
  if (!day || !state.generated) {
    box.hidden = true;
    box.innerHTML = '';
    return;
  }
  const names = Array.from(new Set(day.needBuy || []));
  if (!names.length) {
    box.hidden = false;
    box.innerHTML = `<div class="shop-head"><b>要补买</b><span>0 样</span></div>
      <p class="shop-empty">这顿菜单的食材都齐了，不用买。</p>`;
    return;
  }
  const left = names.filter(n => !shoppingChecked[n]).length;
  box.hidden = false;
  box.innerHTML = `<div class="shop-head">
      <b>要补买</b><span>${left} / ${names.length} 样未勾</span>
    </div>
    <ul class="shop-list">${names.map(n => {
      const on = shoppingChecked[n] ? ' checked' : '';
      return `<li class="shop-item${on}">
        <label><input type="checkbox" data-shop-check="${esc(n)}"${on ? ' checked' : ''}>${esc(n)}</label>
      </li>`;
    }).join('')}</ul>
    <div class="shop-actions">
      <button type="button" class="shop-btn" data-copy-shop>复制给家人</button>
      <button type="button" class="shop-btn ghost" data-clear-shop>清空已勾</button>
    </div>`;
}

/** 生成给家人的纯文本：只含未勾选项，不带多余符号 */
function shoppingText() {
  const day = state.day;
  const names = Array.from(new Set((day && day.needBuy) || []))
    .filter(n => !shoppingChecked[n]);
  if (!names.length) return '';
  const head = '帮忙买这几样菜：';
  return head + '\n' + names.join('\n');
}

/** 复制：优先 Clipboard API，不支持时退回 textarea 选中 */
async function copyShopping() {
  const text = shoppingText();
  if (!text) {
    state.inputNote = '都勾上了，没有要买的东西';
    renderShopping();
    el.note.textContent = state.inputNote;
    return;
  }
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
    } else {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    const n = text.split('\n').length - 1;
    state.inputNote = `已复制 ${n} 样食材`;
  } catch (e) {
    state.inputNote = '复制失败，请手动长按选择清单';
  }
  el.note.textContent = state.inputNote;
}

/* ---------------- 近期记录规律提示 ---------------- */

/** 单条记录对应的做法/形态标签：用菜名回查菜谱库；查不到就跳过 */
function traitsOfDishName(name) {
  const d = DISH_LIB.filter(x => x.name === name)[0];
  return d ? dishTraits(d) : { cooks: [], forms: [] };
}

/**
 * 按症状统计特征频次，只产出「规律提示」，不出医学结论。
 * 门槛：同一特征在同一症状下至少出现 MIN_SAMPLE 次才提示。
 */
const MIN_SAMPLE = 3;

function symptomTraits() {
  const agg = {};   // { symptom: { tag: {hit, total} } }
  let usable = 0;
  mealLog.forEach(it => {
    const t = traitsOfDishName(it.dish);
    const tags = [].concat(t.cooks.map(x => ['做法', x]), t.forms.map(x => ['形态', x]));
    if (!tags.length) return;
    usable += 1;
    const bad = it.ate !== '吃了' || (it.sym && it.sym.length);
    const syms = (it.sym && it.sym.length) ? it.sym : (it.ate === '没吃' ? ['吃不下'] : []);
    syms.forEach(s => {
      agg[s] = agg[s] || {};
      tags.forEach(([kind, tag]) => {
        const key = kind + '·' + tag;
        agg[s][key] = agg[s][key] || { kind, tag, hit: 0, total: 0 };
        agg[s][key].total += 1;
        if (bad) agg[s][key].hit += 1;
      });
    });
  });

  const lines = [];
  Object.keys(agg).forEach(sym => {
    Object.keys(agg[sym]).forEach(key => {
      const v = agg[sym][key];
      if (v.total < MIN_SAMPLE) return;
      const rate = v.hit / v.total;
      if (rate < 0.6) return;   // 只在「多数次都吃不下」时提示
      lines.push({
        text: `近期${v.kind}为「${v.tag}」的菜共出现 ${v.total} 次，其中 ${v.hit} 次伴「${sym}」`
      });
    });
  });
  return { usable, lines };
}

/** 渲染规律提示区：样本不足时直接说「再记几顿」，不硬挤结论 */
function renderTraitNote() {
  // 直接按 id 取，保证与当前 DOM 是同一个节点（el 是加载时快照，重渲染后可能过期）
  const box = document.getElementById('traitNote');
  if (!box) return;
  const { usable, lines } = symptomTraits();
  if (mealLog.length < MIN_SAMPLE || usable < MIN_SAMPLE) {
    box.innerHTML = `<p class="trait-empty">再记几顿就能看出规律（已记 ${mealLog.length} 条）。</p>`;
    return;
  }
  if (!lines.length) {
    box.innerHTML = `<p class="trait-empty">目前的记录还看不出稳定的规律，继续记就会更清楚。</p>`;
    return;
  }
  box.innerHTML = `<ul class="trait-list">${lines.slice(0, 4).map(l =>
    `<li>${esc(l.text)}</li>`).join('')}</ul>
    <p class="trait-hint">这只是你自己的记录规律，不是医学结论；实在难受请咨询医生。</p>`;
}

/** 渲染「今天不想做饭」开关 */
function renderQuickToggle() {
  if (!el.quickToggle) return;
  const on = state.quickMode === true;
  el.quickToggle.innerHTML = `<button type="button" class="quick-toggle${on ? ' on' : ''}" data-quick-toggle aria-pressed="${on ? 'true' : 'false'}">
    ${on ? '✓ 今天不想做饭' : '今天不想做饭'}
  </button>
  <span class="quick-hint">${on ? '单餐优先 15 分钟内能做的菜' : '开启后单餐优先选 15 分钟内的菜'}</span>`;
}

/** 总渲染入口 */
function render() {
  renderStages();
  renderFeelings();
  renderQuickToggle();
  renderQuick();
  renderPicked();
  renderStageMeta();
  renderResult();
  renderShopping();
  renderTraitNote();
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

/** 渲染「今天不舒服」快捷选择（可多选，选中即参与当餐筛选） */
function renderFeelings() {
  if (!el.feelings) return;
  const keys = Object.keys(FEELING_AVOID);
  const on = state.feelings || new Set();
  el.feelings.innerHTML = `<span class="feel-label">今天</span>` + keys.map(k =>
    `<button type="button" class="feel${on.has(k) ? ' on' : ''}" data-feel="${k}">${k}</button>`
  ).join('');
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

/** 按菜名回查库里的耗时信息；查不到返回 null */
function dishInfoOfName(name) {
  const d = DISH_LIB.filter(x => x.name === name)[0];
  return d ? dishMinutes(d) : null;
}

/** 单餐卡片：每道菜单独一行，带「记一笔」按钮 */
function mealHTML(meal) {
  const dishes = meal.dishes.map(d => {
    const items = d.items.map(it => {
      const cls = it.need ? 'food need' : 'food';
      const flag = it.need ? '<b>需补买</b>' : '';
      return `<span class="${cls}">${it.food.n}<em>${it.food.p}</em>${flag}</span>`;
    }).join('');
    // 快速模式下这道菜超出了 15 分钟：明确标出来，不静默
    const overFlag = d.quickFallback
      ? (() => {
          const m = dishInfoOfName(d.name);
          const t = m ? m.minutes : 0;
          const inc = m && m.incomplete ? '，含未登记食材' : '';
          return `<span class="dish-over" title="快速模式下没有 15 分钟内的候选，已取本餐最短的一道">超时兜底 · ${t} 分钟${inc}</span>`;
        })()
      : '';
    return `<div class="dish-block${d.quickFallback ? ' is-over' : ''}">
      <div class="dish-row">
        <span class="dish-name">${d.name}</span>
        <span class="dish-flavor">${d.flavor || '家常'}</span>
        ${overFlag}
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

    const again = e.target.closest('[data-relog-dish]');
    if (again) {
      openLogModal(again.getAttribute('data-relog-slot'), again.getAttribute('data-relog-dish'),
        again.getAttribute('data-relog-date'));
      return;
    }

    const exp = e.target.closest('[data-export-log]');
    if (exp) { exportLog(); return; }

    const feel = e.target.closest('[data-feel]');
    if (feel) {
      const k = feel.getAttribute('data-feel');
      if (state.feelings.has(k)) state.feelings.delete(k); else state.feelings.add(k);
      state.inputNote = state.feelings.size
        ? '已按「' + Array.from(state.feelings).join('、') + '」调整：油多和重口味的菜会先避开'
        : '';
      if (state.generated) generate(); else render();
      return;
    }

    const qt = e.target.closest('[data-quick-toggle]');
    if (qt) {
      state.quickMode = !state.quickMode;
      state.inputNote = state.quickMode
        ? '已开启「今天不想做饭」：单餐优先 15 分钟内能做的菜'
        : '';
      if (state.generated) generate(); else render();
      return;
    }

    const copyShop = e.target.closest('[data-copy-shop]');
    if (copyShop) { copyShopping(); return; }

    const clearShop = e.target.closest('[data-clear-shop]');
    if (clearShop) {
      shoppingChecked = {};
      saveShoppingChecked();
      state.inputNote = '已清空勾选';
      renderShopping();
      el.note.textContent = state.inputNote;
      return;
    }
  });

  // 勾选状态用 change 事件（checkbox 才有 checked），单独监听
  document.addEventListener('change', e => {
    const box = e.target.closest('[data-shop-check]');
    if (!box) return;
    const name = box.getAttribute('data-shop-check');
    if (box.checked) shoppingChecked[name] = true;
    else delete shoppingChecked[name];
    saveShoppingChecked();
    renderShopping();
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
