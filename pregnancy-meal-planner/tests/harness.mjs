/* 测试装载器：按 index.html 的 <script> 顺序，把页面脚本逐个求值进同一个 vm 沙箱。
 * 页面脚本全是顶层 const/function，不会自动进 context 对象；加载完再 runInContext 一句，
 * 把需要的符号挂到 globalThis.__exports 带出来。
 * 产品代码只读：这里只补 document / localStorage / state 桩。
 */
import vm from 'node:vm';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** index.html 里 app.js 之前的加载顺序 */
export const LOAD_ORDER = [
  'out/recipes.js',
  'src/data/foods.runtime.js',
  'data.js',
  'engine.js',
  'app.js'
];

function readScript(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

/**
 * state 桩：与 app.js 里的 `const state = {...}` 同形。
 * 加载期 engine.js 顶层的 render() 就会读 state，所以必须预置；
 * 预置的是对象（不是块级声明），不会与 app.js 的 `const state` 冲突。
 * 加载完成后沙箱句柄会切到 app.js 的真实 state（见 adoptAppState）。
 */
export function makeStateStub() {
  return { stage: 'mid', pantry: new Set(), seed: 0, day: null, generated: false, inputNote: '', rawText: '' };
}

/** 让引擎按给定食材运行：engine.js 读的是 state.pantry */
export function setPantry(box, names) {
  box.state.pantry = new Set(names);
}

/** getElementById 返回的假元素：任何 DOM 操作都静默 */
function stubElement() {
  return {
    style: {}, dataset: {}, scrollTop: 0, scrollHeight: 0,
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    children: [], innerHTML: '', textContent: '', value: '', hidden: false,
    addEventListener() {}, removeEventListener() {}, appendChild() { return null; },
    querySelector() { return null; }, querySelectorAll() { return []; },
    closest() { return null; }, setAttribute() {}, getAttribute() { return null; },
    focus() {}, blur() {}, remove() {}
  };
}

/** 空 localStorage 桩 */
function makeStorage() {
  const map = new Map();
  return {
    getItem: k => (map.has(String(k)) ? map.get(String(k)) : null),
    setItem: (k, v) => { map.set(String(k), String(v)); },
    removeItem: k => { map.delete(String(k)); },
    clear: () => map.clear(),
    key: i => Array.from(map.keys())[i] ?? null,
    get length() { return map.size; }
  };
}

/**
 * 沙箱句柄：ctx 是 vm 上下文对象本身；state 是引擎实际读取的那个 state
 * （app.js 里 const state 的绑定，经 __exports 带出）。
 */
export class Sandbox {
  constructor(ctx, state) {
    this.ctx = ctx;
    this.globalThis = ctx;
    this.state = state;
  }
}

function evalScript(box, code, filename) {
  const ctx = vm.isContext(box.ctx) ? box.ctx : vm.createContext(box.ctx);
  box.ctx = ctx;
  return new vm.Script(code, { filename }).runInContext(ctx);
}

/**
 * 建沙箱（ctx.globalThis = ctx）并按顺序加载脚本。
 * @param {string[]} files 相对项目根的文件列表
 * @param {{stubState?: boolean}} [opts]
 */
export function createSandbox(files, { stubState = true } = {}) {
  const stateStub = makeStateStub();
  const ctx = vm.createContext({ console });
  if (stubState) ctx.state = stateStub;
  ctx.globalThis = ctx;
  ctx.window = ctx;
  ctx.self = ctx;
  ctx.document = (() => {
    // 真实浏览器里 getElementById 对同一 id 永远返回同一个节点；
    // 桩若每次返回新对象，app.js 里 el 的快照和后续读取就不是同一个节点，渲染结果会丢。
    const nodes = new Map();
    const getById = (id) => {
      const key = String(id);
      if (!nodes.has(key)) nodes.set(key, stubElement());
      return nodes.get(key);
    };
    return {
      getElementById: getById,
      querySelector: () => stubElement(),
      querySelectorAll: () => [],
      createElement: () => stubElement(),
      addEventListener() {},
      removeEventListener() {},
      body: stubElement(),
      documentElement: stubElement()
    };
  })();
  ctx.localStorage = makeStorage();
  ctx.sessionStorage = makeStorage();
  ctx.navigator = { userAgent: 'node', language: 'zh-CN' };
  ctx.location = { href: 'http://localhost/', search: '', hash: '' };
  ctx.setTimeout = setTimeout;
  ctx.clearTimeout = clearTimeout;
  ctx.requestAnimationFrame = fn => setTimeout(() => fn(Date.now()), 0);
  ctx.cancelAnimationFrame = id => clearTimeout(id);

  const box = new Sandbox(ctx, stateStub);
  for (const rel of files) evalScript(box, readScript(rel), path.join(ROOT, rel));
  return adoptAppState(box);
}

/**
 * 加载后把箱里指向 app.js `const state` 的绑定取出来（引擎读的就是它）。
 * 桩对象若被脚本引用会被快照进全局，所以必须显式切换。
 */
function adoptAppState(box) {
  // 不能直接用 __exports.state：状态对象同源，跨 realm 的 instanceof 判定会失败
  box.state = runIn(box, 'typeof state === "object" && state ? state : null') || box.state;
  return box;
}

/** 在指定沙箱里求值一段代码 */
export function runIn(box, code) {
  return evalScript(box, code, 'inline.js');
}

/** 顶层 const 不挂到 context：再跑一句，把需要的符号挂到 globalThis.__exports 带出来 */
export function exportSymbols(box, names) {
  runIn(box, 'globalThis.__exports = {' +
    names.map(n => `${JSON.stringify(n)}: (typeof ${n} !== 'undefined' ? ${n} : undefined)`).join(',') +
    '};');
  return box.ctx.__exports;
}

const ENGINE_SYMBOLS = [
  'COLLECTED_RECIPES', 'FOODS', 'STAGES', 'DISH_LIB', 'buildDayEngine',
  'foodByName', 'cyc', 'has', 'libToDish', 'stapleDish', 'mkMealEngine',
  'pantryBuckets', 'PROTEIN_BOOK', 'VEG_SPECIAL', 'SOUP_BOOK', 'VEG_STYLES'
];

/**
 * 核心引擎：recipes → foods → data → engine → app。
 * app.js 并非可选：engine.js 里的 cyc / foodByName / has / dairyLabel / stapleHow / mkMeal
 * 是调用时才解析的全局，全部定义在 app.js。
 * @param {{stubState?: boolean}} [opts] stubState=false 用于对照：不预置 state 桩时的真实行为
 */
export function loadEngine({ stubState = true } = {}) {
  const box = createSandbox(LOAD_ORDER, { stubState });
  return { box, api: exportSymbols(box, ENGINE_SYMBOLS) };
}

/** 不预置 state 桩时的真实行为（对照用，会抛错则如实抛出） */
export function probeWithoutStateStub() {
  return loadEngine({ stubState: false });
}

/**
 * 把 app.js 放进同一沙箱，取它定义的状态与分桶函数（app.js 一个字节都不改）。
 * @returns {{ok: true, box: Sandbox, app: object} | {ok: false, error: string}}
 */
export function loadWithApp() {
  try {
    const { box } = loadEngine();
    const app = exportSymbols(box, ['state', 'pantryBuckets', 'foodByName', 'FOODS', 'buildDayEngine']);
    return typeof app.pantryBuckets === 'function'
      ? { ok: true, box, app }
      : { ok: false, error: 'app.js 已求值，但未导出 pantryBuckets' };
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : String(err) };
  }
}

/** 探测结果缓存：失败原因记录一次即可，用例里只读缓存不重放 */
let noStubProbe = null;
export function probeWithoutStateStubResult() {
  if (!noStubProbe) {
    try {
      probeWithoutStateStub();
      noStubProbe = { ok: true };
    } catch (err) {
      noStubProbe = { ok: false, error: err && err.message ? err.message : String(err) };
    }
  }
  return noStubProbe;
}

export const EMPTY_PANTRY = [];
export const FULL_PANTRY = ['米饭', '鸡蛋', '番茄', '菠菜', '鸡胸肉', '牛奶', '苹果', '豆腐'];
