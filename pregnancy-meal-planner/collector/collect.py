# -*- coding: utf-8 -*-
"""
菜谱采集器（多源 + 原始层 + 增量去重）。

管线：各源 fetch → raw_pages（原始层，按 源+URL+内容哈希 去重）
        → parse（源自己负责格式）→ recipes（SQLite，去重合并）
        → 导出 out/recipes.json + out/recipes.js

用法：
    python collect.py --list-sources                 # 看有哪些源、是否可采
    python collect.py --once                         # 跑全部可用源
    python collect.py --once --source wikibooks --limit 5
    python collect.py --once --source howtocook --limit 5 --offset 20   # 跳过列表前 20 条
    python collect.py --once --include-restricted --source meishichina --limit 5
    python collect.py --loop --interval 21600
    python collect.py --report
    python collect.py --rebuild

产物一律落在 collector/out/（已被 .gitignore 排除）。
"""
import argparse
import json
import re
import shutil
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from pathlib import Path
from urllib.parse import quote, unquote

import store
import sources_wikibooks as wikibooks
from sources import meishichina
from sources.base import RawPage, RateLimiter, Source, http_get
from sources.foodmatch import match_food, parse_amount, parse_grams
from sources.lexicon import CONDIMENTS_UNION, FORBIDDEN_UNION

BASE_DIR = Path(__file__).resolve().parent
PROJECT_DIR = BASE_DIR.parent
OUT_DIR = PROJECT_DIR / "out"        # 产物统一放项目根 out/，已被 .gitignore 排除
FOODS_JSON = PROJECT_DIR / "src" / "data" / "foods.json"
RECIPES_JSON = OUT_DIR / "recipes.json"
RECIPES_JS = OUT_DIR / "recipes.js"
STATE_JSON = OUT_DIR / "state.json"
LOG_PATH = OUT_DIR / "collect.log"

TREE_API = "https://api.github.com/repos/Anduin2017/HowToCook/git/trees/master?recursive=1"
RAW_BASE = "https://raw.githubusercontent.com/Anduin2017/HowToCook/master/"
HEADERS = {"User-Agent": "pregnancy-meal-planner-collector/2.0"}

# 既有源的词表保持原样（新源用 sources/lexicon.py 的并集），避免改变存量去重结果
FORBIDDEN = ["刺身", "生腌", "醉虾", "醉蟹", "溏心", "生鱼片", "生鸡蛋", "料酒", "黄酒", "啤酒", "白酒", "红酒",
             "葡萄酒", "金枪鱼", "剑鱼", "鲨鱼", "旗鱼", "方头鱼", "未杀菌", "生豆浆", "发芽"]
CONDIMENTS = {"葱", "姜", "蒜", "大葱", "小葱", "生姜", "大蒜", "香菜", "食用油", "盐", "糖", "生抽", "老抽",
              "醋", "蚝油", "豆瓣酱", "淀粉", "花椒", "干辣椒", "八角", "胡椒", "黑胡椒", "孜然", "芝麻",
              "香油", "咖喱", "蒸鱼豉油", "柠檬", "海盐", "米酒", "味醂", "鸡精", "味精"}

DIR_RULES = {
    "breakfast": ("主食", ["早餐"]),
    "staple": ("主食", ["午餐", "晚餐"]),
    "meat_dish": ("优质蛋白", ["午餐", "晚餐"]),
    "aquatic": ("优质蛋白", ["午餐", "晚餐"]),
    "vegetable_dish": ("绿叶菜", ["午餐", "晚餐"]),
    "soup": ("绿叶菜", ["晚餐"]),
    "dessert": ("水果奶制品", ["加餐"]),
    "drink": ("水果奶制品", ["加餐"]),
}
ROOT_VEG = {"土豆", "山药", "红薯", "紫薯", "芋头", "南瓜", "莲藕", "玉米"}
STAPLE_HINTS = {"米饭", "面条", "小米", "燕麦", "全麦面包", "馒头", "饺子", "馄饨", "玉米", "红薯",
                "紫薯", "芋头", "土豆", "山药", "吐司", "面包", "面粉", "米粉", "河粉", "年糕"}


def ensure_out() -> None:
    """产物目录必须存在，否则落库直接失败"""
    OUT_DIR.mkdir(parents=True, exist_ok=True)


def log(message: str) -> None:
    """同时输出到控制台和采集日志（日志在 out/ 下）"""
    line = f"[{datetime.now():%Y-%m-%d %H:%M:%S}] {message}"
    print(line)
    ensure_out()
    with open(LOG_PATH, "a", encoding="utf-8") as fh:
        fh.write(line + "\n")


# ---------------------------------------------------------------- 食材表

def load_foods(path: Path) -> dict:
    """读取 src/data/foods.json（唯一事实源）：名称 -> 热量/参考重量/别名/角色/标签"""
    if not path.exists():
        raise SystemExit(f"找不到食材表：{path}")
    items = json.loads(path.read_text(encoding="utf-8"))
    foods = {}
    for f in items:
        foods[f["n"]] = {
            "kcal": int(f.get("kcal", 0)),
            "grams": parse_grams(f.get("p", "")) or 100,
            "alias": list(f.get("alias") or []),
            "role": f.get("role", ""),
            "tags": list(f.get("tags") or []),
        }
    if not foods:
        raise SystemExit(f"食材表为空：{path}")
    return foods


# ---------------------------------------------------------------- 解析工具

def clean_step(text: str) -> str:
    """清理 markdown 残留，保留完整步骤文字"""
    text = re.sub(r"!\[[^\]]*\]\([^)]*\)", "", text)
    text = re.sub(r"\[([^\]]*)\]\([^)]*\)", r"\1", text)
    text = text.replace("**", "").replace("`", "").replace("<br>", " ").replace("<br/>", " ")
    return re.sub(r"\s+", " ", text).strip()


def parse_markdown(md: str) -> dict:
    """解析 HowToCook markdown：标题、食材、完整步骤、标注热量"""
    title, section = "", ""
    ingredients, steps = [], []
    kcal_m = re.search(r"预估卡路里[：:]\s*(\d+)", md)
    declared = int(kcal_m.group(1)) if kcal_m else 0

    for line in md.splitlines():
        s = line.strip()
        if not s:
            continue
        if s.startswith("# ") and not title:
            title = re.sub(r"的做法$", "", s[2:].strip())
            continue
        if s.startswith("## "):
            section = s[3:].strip()
            continue
        if s.startswith("!") or "](./" in s or "](http" in s:
            continue
        if section.startswith("必备原料") or section.startswith("计算"):
            m = re.match(r"^[-*]\s*(.+)$", s)
            if m:
                ingredients.append(m.group(1).strip())
        elif section.startswith("操作"):
            m = re.match(r"^\d+[.、]\s*(.+)$", s) or re.match(r"^[-*]\s*(.+)$", s)
            if m:
                text = clean_step(m.group(1))
                if len(text) > 3:
                    steps.append(text)
            elif steps:
                text = clean_step(s)
                if len(text) > 3:
                    steps[-1] = (steps[-1] + " " + text).strip()
    return {"title": title, "ingredients": ingredients, "steps": steps, "kcal": declared}


def build_recipe(path: str, md: str, foods: dict):
    """HowToCook 原始文本 → 菜谱结构；不合格返回 None"""
    parsed = parse_markdown(md)
    name = parsed["title"]
    if not (2 <= len(name) <= 14):
        return None
    if any(w in name + "".join(parsed["steps"]) for w in FORBIDDEN):
        return None

    parts = path.split("/")
    folder = parts[1] if len(parts) > 1 else ""
    if folder not in DIR_RULES:
        return None
    category, slots = DIR_RULES[folder]

    core, kcal = [], 0.0
    for line in parsed["ingredients"]:
        raw = re.split(r"[：:]", line)[0].strip()
        raw = re.sub(r"^\d+(?:\.\d+)?\s*(g|克|ml|毫升|个|只|颗|根|片|勺)?\s*", "", raw).strip()
        std = match_food(raw, foods)
        if not std or std in CONDIMENTS or std in core:
            continue
        info = foods[std]
        kcal += info["kcal"] * parse_amount(line) / (info.get("grams") or 100)
        core.append(std)

    if not core or len(parsed["steps"]) < 2:
        return None
    if not any(ch in name for item in core for ch in item):
        return None

    if category == "绿叶菜" and any(c in ROOT_VEG for c in core):
        category = "根茎类"
    if folder == "soup" and re.search(r"粥|饭|面|粉|饺|包|馒头", name):
        category, slots = "主食", ["早餐", "午餐", "晚餐"]
    if folder == "breakfast" and not (set(core) & STAPLE_HINTS) \
            and not re.search(r"粥|面|包|饺|馒头|吐司|饼|玉米|红薯", name):
        return None

    return {
        "name": name, "category": category, "slots": slots, "core": core[:4],
        "kcal": max(80, min(650, int(parsed["kcal"] or round(kcal / 10) * 10))),
        "steps": parsed["steps"], "avoid": [], "source": "HowToCook", "license": "Unlicense",
        "url": "https://github.com/Anduin2017/HowToCook/blob/master/" + path,
    }


# ---------------------------------------------------------------- 各源的抓取与解析

def fetch_howtocook(limit: int = 0, offset: int = 0):
    """GitHub 公开仓库，无 robots 限制；并发 8 但共享无延迟限速器"""
    limiter = RateLimiter(0)
    tree = json.loads(http_get(TREE_API, limiter, timeout=40))
    paths = sorted(n["path"] for n in tree.get("tree", [])
                   if n["path"].startswith("dishes/") and n["path"].endswith(".md"))
    if limit:
        paths = paths[offset:offset + limit]
    elif offset:
        paths = paths[offset:]

    def work(path: str):
        try:
            body = http_get(RAW_BASE + quote(path), limiter, timeout=40)
            return RawPage(url="https://github.com/Anduin2017/HowToCook/blob/master/" + path,
                           content=body.decode("utf-8", "ignore"), meta={"path": path})
        except Exception as exc:
            log(f"[howtocook] 跳过 {path}: {exc}")
            return None

    with ThreadPoolExecutor(max_workers=8) as pool:
        for page in pool.map(work, paths):
            if page:
                yield page


def parse_howtocook(page: RawPage, foods: dict):
    return build_recipe(str(page.meta.get("path", "")), page.content, foods)


def fetch_wikibooks(limit: int = 0, offset: int = 0):
    """中文维基教科书，MediaWiki API 自带 1.2s 间隔"""
    for title, content in wikibooks.fetch_pages(limit, offset):
        yield RawPage(url="https://zh.wikibooks.org/wiki/" + quote(title.replace(" ", "_")),
                      content=content, meta={"title": title})


def parse_wikibooks(page: RawPage, foods: dict):
    rec = wikibooks.parse_page(str(page.meta.get("title", "")), page.content, foods)
    if rec:
        rec["license"] = "CC BY-SA 4.0"
    return rec


def build_sources() -> list:
    """登记所有源。redistribute_allowed=False 的源默认不跑。"""
    return [
        Source(key="howtocook", label="HowToCook(GitHub)", license="Unlicense",
               redistribute_allowed=True, crawl_delay=0.0,
               fetch=fetch_howtocook, parse=parse_howtocook),
        Source(key="wikibooks", label="中文维基教科书", license="CC BY-SA 4.0",
               redistribute_allowed=True, crawl_delay=1.2,
               fetch=fetch_wikibooks, parse=parse_wikibooks),
        meishichina.SOURCE,
    ]


def select_sources(only, include_restricted: bool) -> list:
    """按 --source / --include-restricted 过滤；被挡下的源要说明原因"""
    all_sources = build_sources()
    known = {s.key for s in all_sources}
    for key in sorted(set(only or []) - known):
        log(f"[{key}] 未知源，已忽略")

    picked = []
    for src in all_sources:
        if only and src.key not in only:
            continue
        if not src.redistribute_allowed and not include_restricted:
            log(f"[{src.key}] 跳过：源站未授权转载（{src.license}），如需采集加 --include-restricted")
            continue
        picked.append(src)
    return picked


# ---------------------------------------------------------------- 管线

def run_source(conn, src: Source, foods: dict, limit: int, offset: int = 0) -> dict:
    """跑一个源：逐页落原始层 → 解析 → 去重入库；单页失败只计失败数。

    offset 用于跳过列表开头的低质量页：各源列表前几条常年被判无效，
    取样时总要能拿到有效样本才能判断管线是否正常。
    """
    counters = {"fetch": 0, "new_raw": 0, "insert": 0, "merge": 0,
                "skip": 0, "invalid": 0, "error": 0}
    for page in src.fetch(limit, offset):
        counters["fetch"] += 1
        try:
            if store.save_raw(conn, src.key, page.url, page.content):
                counters["new_raw"] += 1
            rec = src.parse(page, foods)
            if not rec:
                counters["invalid"] += 1
                continue
            rec.setdefault("url", page.url)
            rec.setdefault("source", src.key)
            rec.setdefault("license", src.license)
            counters[store.upsert_recipe(conn, rec)] += 1
        except Exception as exc:
            counters["error"] += 1
            log(f"[{src.key}] 单页失败 {page.url}: {exc}")
    return counters


def bootstrap_from_json(conn) -> None:
    """首次运行：把已有 recipes.json 导入主库，避免重复抓取"""
    if conn.execute("SELECT COUNT(*) FROM recipes").fetchone()[0] or not RECIPES_JSON.exists():
        return
    try:
        items = json.loads(RECIPES_JSON.read_text(encoding="utf-8"))
    except Exception:
        return
    for rec in items:
        rec.setdefault("license", "Unlicense" if rec.get("source") == "HowToCook" else "CC BY-SA 4.0")
        store.upsert_recipe(conn, rec)
    log(f"已从 recipes.json 导入 {len(items)} 条历史数据")


def run_once(limit: int = 0, only=None, include_restricted: bool = False,
             offset: int = 0) -> dict:
    """跑一轮：选中的每个源各自抓取→解析→入库，最后统一导出"""
    ensure_out()
    if not FOODS_JSON.exists():
        raise SystemExit(f"食材表缺失：{FOODS_JSON}（先跑 scripts/gen-foods.mjs 生成）")
    conn = store.connect()
    bootstrap_from_json(conn)
    foods = load_foods(FOODS_JSON)

    total = {"fetch": 0, "new_raw": 0, "insert": 0, "merge": 0,
             "skip": 0, "invalid": 0, "error": 0}
    sources = select_sources(only, include_restricted)
    if not sources:
        log("没有可跑的源")
    for src in sources:
        try:
            c = run_source(conn, src, foods, limit, offset)
        except Exception as exc:  # 整源失败（例如列表页取不到）不影响其它源
            log(f"[{src.key}] 整源失败：{exc}")
            total["error"] += 1
            continue
        for k in total:
            total[k] += c.get(k, 0)
        log(f"[{src.key}] {src.label} 抓取{c['fetch']} 新原始页{c['new_raw']} "
            f"新增{c['insert']} 合并{c['merge']} 跳过{c['skip']} 无效{c['invalid']} 失败{c['error']}"
            + (f"（跳过前 {offset} 条）" if offset else ""))

    recipes = store.export_recipes(conn)
    write_outputs(recipes)
    info = store.stats(conn)
    log(f"合计 新增{total['insert']} 合并{total['merge']} 跳过{total['skip']} 无效{total['invalid']} "
        f"失败{total['error']} 新原始页{total['new_raw']} | 主库{info['recipes']} 原始页{info['raw_pages']}")
    conn.close()
    return total


def write_outputs(recipes: list) -> None:
    """导出 JSON 与前端 JS 到 out/"""
    ensure_out()
    RECIPES_JSON.write_text(json.dumps(recipes, ensure_ascii=False, indent=2), encoding="utf-8")
    header = ("/* 自动生成：collector/collect.py 采集并去重，请勿手改。\n"
              " * 来源：HowToCook（Unlicense）、中文维基教科书（CC BY-SA 4.0）；\n"
              " * 可选源：美食天下（© 该作者独家授权，禁止转载，默认不采集）。\n"
              " * 每条数据保留 source 与 url，便于溯源。\n */\n")
    RECIPES_JS.write_text(
        header + "const COLLECTED_RECIPES = " + json.dumps(recipes, ensure_ascii=False, indent=2) + ";\n",
        encoding="utf-8")
    STATE_JSON.write_text(json.dumps({
        "updated_at": datetime.now().isoformat(timespec="seconds"), "count": len(recipes),
    }, ensure_ascii=False, indent=2), encoding="utf-8")


def _restore_meta(source: str, url: str) -> dict:
    """rebuild 时按源还原解析所需的最小上下文"""
    if source == "howtocook":
        return {"path": unquote(url.split("/master/")[-1])}
    if source == "wikibooks":
        return {"title": unquote(url.split("/wiki/")[-1]).replace("_", " ")}
    return {}


def rebuild(limit: int = 0) -> None:
    """只重跑解析：从原始层重建主库，不重新抓取（先备份主库）"""
    ensure_out()
    conn = store.connect()
    db_path = OUT_DIR / "recipes.db"
    if db_path.exists():
        shutil.copy2(db_path, db_path.with_suffix(".db.bak"))
    foods = load_foods(FOODS_JSON)
    by_key = {s.key: s for s in build_sources()}

    rows = conn.execute("SELECT source,url,content FROM raw_pages ORDER BY id").fetchall()
    if limit:
        rows = rows[-limit:]
    conn.execute("DELETE FROM recipes")
    conn.commit()
    for source, url, content in rows:
        src = by_key.get(source)
        if not src:
            log(f"未知来源 {source}，跳过 {url}")
            continue
        rec = src.parse(RawPage(url=url, content=content, meta=_restore_meta(source, url)), foods)
        if rec:
            rec["url"] = url
            rec.setdefault("source", source)
            rec.setdefault("license", src.license)
            store.upsert_recipe(conn, rec)
    recipes = store.export_recipes(conn)
    write_outputs(recipes)
    log(f"重建完成：主库 {len(recipes)} 道（备份 db.bak）")
    conn.close()


def print_sources() -> None:
    """列出所有源及其可采状态"""
    print(f"{'key':<14}{'允许转载':<10}{'限速(s)':<10}label")
    for src in build_sources():
        print(f"{src.key:<14}{'是' if src.redistribute_allowed else '否':<10}"
              f"{src.crawl_delay:<10}{src.label}")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--once", action="store_true")
    parser.add_argument("--loop", action="store_true")
    parser.add_argument("--interval", type=int, default=21600)
    parser.add_argument("--limit", type=int, default=0)
    parser.add_argument("--offset", type=int, default=0,
                        help="跳过列表前 N 条（列表开头多为低质量页，取样时用）")
    parser.add_argument("--source", action="append", default=None,
                        help="只跑指定源，可重复传，如 --source wikibooks")
    parser.add_argument("--include-restricted", action="store_true",
                        help="允许采集源站未授权转载的内容（默认关闭）")
    parser.add_argument("--list-sources", action="store_true")
    parser.add_argument("--rebuild", action="store_true")
    parser.add_argument("--report", action="store_true")
    args = parser.parse_args()

    if args.list_sources:
        print_sources()
        return
    if args.report:
        conn = store.connect()
        print(json.dumps(store.stats(conn), ensure_ascii=False, indent=2))
        conn.close()
        return
    if args.rebuild:
        rebuild(args.limit)
        return

    while True:
        try:
            run_once(args.limit, args.source, args.include_restricted, args.offset)
        except SystemExit:
            raise
        except Exception as exc:
            log(f"采集失败：{exc}")
        if not args.loop:
            break
        log(f"等待 {args.interval} 秒后再次采集")
        time.sleep(args.interval)


if __name__ == "__main__":
    main()
