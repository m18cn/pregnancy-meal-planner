# -*- coding: utf-8 -*-
"""
菜谱采集器（原始层 + 增量去重版）。

流程：
    抓取 → raw_pages（原始层，按内容哈希去重）→ 解析 → recipes（SQLite，去重合并）
         → 导出 recipes.json / recipes.js 给前端

用法：
    python collect.py --once
    python collect.py --loop --interval 21600
    python collect.py --report
    python collect.py --rebuild
"""
import argparse
import json
import re
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from pathlib import Path
from urllib.parse import quote, unquote
from urllib.request import Request, urlopen

import store
import sources_wikibooks as wikibooks

BASE_DIR = Path(__file__).resolve().parent
PROJECT_DIR = BASE_DIR.parent
DATA_JS = PROJECT_DIR / "data.js"
RECIPES_JSON = BASE_DIR / "recipes.json"
TREE_API = "https://api.github.com/repos/Anduin2017/HowToCook/git/trees/master?recursive=1"
RAW_BASE = "https://raw.githubusercontent.com/Anduin2017/HowToCook/master/"
HEADERS = {"User-Agent": "pregnancy-meal-planner-collector/2.0"}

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


def log(message: str) -> None:
    """同时输出到控制台和采集日志"""
    line = f"[{datetime.now():%Y-%m-%d %H:%M:%S}] {message}"
    print(line)
    with open(BASE_DIR / "collect.log", "a", encoding="utf-8") as fh:
        fh.write(line + "\n")


def http_get(url: str, timeout: int = 40) -> bytes:
    """带重试的 GET"""
    last = None
    for _ in range(3):
        try:
            with urlopen(Request(url, headers=HEADERS), timeout=timeout) as resp:
                return resp.read()
        except Exception as exc:
            last = exc
            time.sleep(2)
    raise RuntimeError(f"请求失败：{url} ({last})")


def parse_grams(text: str, default: float = 100.0) -> float:
    """从“1 碗 150g / 1 个 / 80g”解析参考重量"""
    if not text:
        return default
    m = re.search(r"(\d+(?:\.\d+)?)\s*(kg|千克|g|克|ml|毫升)", text)
    if m:
        value = float(m.group(1))
        return value * 1000 if m.group(2) in ("kg", "千克") else value
    if re.search(r"\d+\s*(个|只|颗|根|片|勺|碗|把)", text):
        return 50.0
    return default


def parse_amount(text: str, default_unit: float = 50.0) -> float:
    """解析用量并折算成克"""
    m = re.search(r"(\d+(?:\.\d+)?)\s*(kg|千克|g|克|ml|毫升|个|只|颗|根|片|勺|汤匙|碗|把)", text)
    if not m:
        return default_unit
    value = float(m.group(1))
    unit = m.group(2)
    if unit in ("kg", "千克"):
        return value * 1000
    if unit in ("g", "克", "ml", "毫升"):
        return value
    if unit in ("勺", "汤匙"):
        return value * 10
    if unit == "碗":
        return value * 150
    return value * default_unit


def parse_food_table(data_js: Path) -> dict:
    """从 data.js 解析食材表：名称 -> 热量、参考重量、别名"""
    text = data_js.read_text(encoding="utf-8")
    foods = {}
    for m in re.finditer(r"\{[^{}]*?n:\s*'([^']+)'[^{}]*?\}", text):
        block = m.group(0)
        kcal_m = re.search(r"kcal:\s*(\d+)", block)
        p_m = re.search(r"p:\s*'([^']*)'", block)
        alias_m = re.search(r"alias:\s*\[([^\]]*)\]", block)
        foods[m.group(1)] = {
            "kcal": int(kcal_m.group(1)) if kcal_m else 0,
            "grams": parse_grams(p_m.group(1)) if p_m else 100,
            "alias": re.findall(r"'([^']+)'", alias_m.group(1)) if alias_m else [],
        }
    return foods


def match_food(raw: str, foods: dict) -> str:
    """把菜谱食材名对齐到食材库标准名"""
    name = re.sub(r"[（(].*?[)）]", "", raw).strip()
    if name in foods:
        return name
    for std, info in foods.items():
        if name in info.get("alias", []) or std in name or name in std:
            return std
    return ""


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


def build_recipe(path: str, md: str, foods: dict) -> dict:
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


def fetch_howtocook(limit: int = 0) -> list:
    """拉取 HowToCook 原始文本，返回 [(path, markdown)]"""
    tree = json.loads(http_get(TREE_API))
    paths = sorted(n["path"] for n in tree.get("tree", [])
                   if n["path"].startswith("dishes/") and n["path"].endswith(".md"))
    if limit:
        paths = paths[:limit]

    def work(path: str):
        try:
            return path, http_get(RAW_BASE + quote(path)).decode("utf-8", "ignore")
        except Exception as exc:
            log(f"跳过 {path}: {exc}")
            return None

    with ThreadPoolExecutor(max_workers=8) as pool:
        return [x for x in pool.map(work, paths) if x]


def ingest(conn, source: str, url: str, content: str, parser) -> str:
    """原始层入库 + 解析 + 增量去重，返回 upsert 结果"""
    store.save_raw(conn, source, url, content)
    rec = parser()
    if not rec:
        return "invalid"
    rec.setdefault("url", url)
    return store.upsert_recipe(conn, rec)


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


def run_once(limit: int = 0) -> dict:
    """跑一轮：两个源 → 原始层 → 主库 → 导出"""
    conn = store.connect()
    bootstrap_from_json(conn)
    foods = parse_food_table(DATA_JS)
    counters = {"insert": 0, "merge": 0, "skip": 0, "invalid": 0, "new_raw": 0}

    # 源 1：HowToCook
    pages = fetch_howtocook(limit)
    log(f"HowToCook 拉取 {len(pages)} 份")
    for path, md in pages:
        url = "https://github.com/Anduin2017/HowToCook/blob/master/" + path
        before = conn.execute("SELECT COUNT(*) FROM raw_pages").fetchone()[0]
        result = ingest(conn, "howtocook", url, md, lambda p=path, m=md: build_recipe(p, m, foods))
        counters[result] = counters.get(result, 0) + 1
        after = conn.execute("SELECT COUNT(*) FROM raw_pages").fetchone()[0]
        counters["new_raw"] += (after - before)

    try:
        # 源 2：中文维基教科书
        pages = wikibooks.fetch_pages(limit)
        log(f"Wikibooks 拉取 {len(pages)} 页")
        for title, content in pages:
            url = "https://zh.wikibooks.org/wiki/" + quote(title.replace(" ", "_"))
            result = ingest(conn, "wikibooks", url, content,
                            lambda t=title, c=content: _wiki_recipe(t, c, foods))
            counters[result] = counters.get(result, 0) + 1
    except Exception as exc:
        log(f"Wikibooks 跳过：{exc}")

    recipes = store.export_recipes(conn)
    write_outputs(recipes)
    info = store.stats(conn)
    log(f"本轮 新增{counters['insert']} 合并{counters['merge']} 跳过{counters['skip']} "
        f"无效{counters['invalid']} 新原始页{counters['new_raw']} | 主库{info['recipes']} 原始页{info['raw_pages']}")
    conn.close()
    return counters


def _wiki_recipe(title: str, content: str, foods: dict):
    """维基页面解析并补齐许可证"""
    rec = wikibooks.parse_page(title, content, foods)
    if rec:
        rec["license"] = "CC BY-SA 4.0"
    return rec


def write_outputs(recipes: list) -> None:
    """导出 JSON 与前端 JS"""
    RECIPES_JSON.write_text(json.dumps(recipes, ensure_ascii=False, indent=2), encoding="utf-8")
    header = ("/* 自动生成：collector/collect.py 采集并去重，请勿手改。\n"
              " * 来源：HowToCook（Unlicense）、中文维基教科书（CC BY-SA 4.0）。\n"
              " * 每条数据保留 source 与 url，便于溯源。\n */\n")
    (PROJECT_DIR / "recipes.js").write_text(
        header + "const COLLECTED_RECIPES = " + json.dumps(recipes, ensure_ascii=False, indent=2) + ";\n",
        encoding="utf-8")
    (BASE_DIR / "state.json").write_text(json.dumps({
        "updated_at": datetime.now().isoformat(timespec="seconds"), "count": len(recipes),
    }, ensure_ascii=False, indent=2), encoding="utf-8")


def rebuild(limit: int = 0) -> None:
    """只重跑解析：从原始层重建主库，不重新抓取"""
    conn = store.connect()
    foods = parse_food_table(DATA_JS)
    rows = conn.execute("SELECT source,url,content FROM raw_pages ORDER BY id").fetchall()
    if limit:
        rows = rows[-limit:]
    conn.execute("DELETE FROM recipes")
    conn.commit()
    for source, url, content in rows:
        if source == "howtocook":
            path = unquote(url.split("/master/")[-1])
            rec = build_recipe(path, content, foods)
        else:
            title = unquote(url.split("/wiki/")[-1]).replace("_", " ")
            rec = _wiki_recipe(title, content, foods)
        if rec:
            rec["url"] = url
            store.upsert_recipe(conn, rec)
    recipes = store.export_recipes(conn)
    write_outputs(recipes)
    log(f"重建完成：主库 {len(recipes)} 道")
    conn.close()


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--once", action="store_true")
    parser.add_argument("--loop", action="store_true")
    parser.add_argument("--interval", type=int, default=21600)
    parser.add_argument("--limit", type=int, default=0)
    parser.add_argument("--rebuild", action="store_true")
    parser.add_argument("--report", action="store_true")
    args = parser.parse_args()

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
            run_once(args.limit)
        except Exception as exc:
            log(f"采集失败：{exc}")
        if not args.loop:
            break
        log(f"等待 {args.interval} 秒后再次采集")
        time.sleep(args.interval)


if __name__ == "__main__":
    main()
