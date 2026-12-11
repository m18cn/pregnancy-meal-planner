/**
 * foods.json → foods.runtime.js 生成器（单源防漂移）
 * author ：m18cn
 * 更改时间：2026-12-11 12:20:00
 * 更新·新增：新增
 * return：--check 时返回退出码（0 一致 / 1 已漂移）
 *
 * 为什么需要它：页面是 <script> 直出、支持 file:// 直接打开，不能 import JSON；
 * 所以 JSON 作为唯一事实源，运行时脚本由它生成。
 * 改营养数据只改 src/data/foods.json，然后跑 `node scripts/gen-foods.mjs`。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const JSON_PATH = path.join(ROOT, 'src/data/foods.json');
const OUT_PATH = path.join(ROOT, 'src/data/foods.runtime.js');

const FIELDS = ['n', 'p', 'kcal', 't', 'role', 'tags', 'alias', 'note', 'limit'];

/** 按固定字段顺序序列化，避免无意义 diff */
function pick(food) {
  const out = {};
  for (const k of FIELDS) {
    if (food[k] !== undefined) out[k] = food[k];
  }
  for (const k of Object.keys(food)) {
    if (!FIELDS.includes(k)) out[k] = food[k];
  }
  return out;
}

export function render(foods) {
  const body = foods.map((f) => JSON.stringify(pick(f))).join(',\n  ');
  return `/* 由 scripts/gen-foods.mjs 从 src/data/foods.json 生成，请勿手改。
 * 改营养数据：编辑 src/data/foods.json 后执行 node scripts/gen-foods.mjs
 */
const FOODS = [
  ${body}
];
`;
}

function main() {
  const foods = JSON.parse(fs.readFileSync(JSON_PATH, 'utf8'));
  if (!Array.isArray(foods) || !foods.length) {
    console.error('foods.json 不是非空数组');
    process.exit(1);
  }
  const names = new Set();
  for (const f of foods) {
    if (!f || typeof f.n !== 'string' || !f.n) throw new Error('存在缺少 n 的条目');
    if (typeof f.kcal !== 'number') throw new Error(`${f.n} 的 kcal 不是数字`);
    if (names.has(f.n)) throw new Error(`食材重名：${f.n}`);
    names.add(f.n);
  }

  const text = render(foods);
  const check = process.argv.includes('--check');

  if (check) {
    const current = fs.existsSync(OUT_PATH) ? fs.readFileSync(OUT_PATH, 'utf8') : '';
    if (current !== text) {
      console.error('foods.runtime.js 与 foods.json 不一致，请运行 node scripts/gen-foods.mjs');
      process.exit(1);
    }
    console.log(`foods.runtime.js 与 JSON 一致（${foods.length} 条）`);
    return;
  }

  fs.writeFileSync(OUT_PATH, text, 'utf8');
  console.log(`已生成 ${path.relative(ROOT, OUT_PATH)}（${foods.length} 条）`);
}

main();
