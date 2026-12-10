# -*- coding: utf-8 -*-
"""维基教科书（zh.wikibooks.org）食谱采集适配器。

协议：CC BY-SA，允许转载，需保留来源链接。
接口：MediaWiki API，批量取页面 wikitext，按“材料 / 做法”章节解析。
"""
import json
import re
import time
from urllib.parse import quote
from urllib.request import Request, urlopen

API = "https://zh.wikibooks.org/w/api.php"
HEADERS = {"User-Agent": "PregnancyMealPlanner/1.0 (personal, low-volume recipe research)"}

FORBIDDEN = ["刺身", "生腌", "醉虾", "醉蟹", "溏心", "生鱼片", "生鸡蛋", "料酒", "黄酒", "啤酒", "白酒",
             "红酒", "葡萄酒", "金枪鱼", "剑鱼", "鲨鱼", "旗鱼", "方头鱼", "未杀菌", "生豆浆", "发芽"]
CONDIMENTS = {"葱", "姜", "蒜", "大葱", "小葱", "生姜", "大蒜", "香菜", "食用油", "盐", "糖", "生抽", "老抽",
              "醋", "蚝油", "豆瓣酱", "淀粉", "花椒", "干辣椒", "八角", "胡椒", "黑胡椒", "孜然", "芝麻",
              "香油", "咖喱", "米酒", "味醂", "鸡精", "味精"}
PROTEIN = {"鸡", "鸭", "牛", "猪", "羊", "鱼", "虾", "蟹", "贝", "蛤", "鱿", "蛋", "豆腐", "豆干", "腐竹", "牛奶", "酸奶"}
FRUIT_DAIRY = {"苹果", "香蕉", "橙", "梨", "葡萄", "草莓", "蓝莓", "芒果", "西瓜", "桃", "樱桃", "牛奶", "酸奶", "奶酪"}
ROOT = {"土豆", "山药", "红薯", "紫薯", "芋头", "南瓜", "莲藕", "玉米"}
STAPLE = {"米饭", "面条", "小米", "燕麦", "馒头", "饺子", "馄饨", "玉米", "红薯", "紫薯", "芋头", "土豆", "山药", "吐司", "面包", "米粉", "河粉", "年糕", "饼"}


def api(params: dict) -> dict:
    """调用 MediaWiki API"""
    query = "&".join(f"{k}={quote(str(v))}" for k, v in params.items())
    req = Request(API + "?" + query + "&format=json&formatversion=2", headers=HEADERS)
    with urlopen(req, timeout=40) as resp:
        return json.loads(resp.read().decode("utf-8", "ignore"))


def strip_wiki(text: str) -> str:
    """去掉常见 wiki 标记，保留可读文字"""
    text = re.sub(r"<ref[^>]*>.*?</ref>", "", text, flags=re.S)
    text = re.sub(r"<[^>]+>", "", text)
    text = re.sub(r"\[\[[^\]|]*\|([^\]]*)\]\]", r"\1", text)
    text = re.sub(r"\[\[([^\]]*)\]\]", r"\1", text)
    text = re.sub(r"\{\{[^{}]*\}\}", "", text)
    text = text.replace("'''", "").replace("''", "").replace("__", "")
    return re.sub(r"\s+", " ", text).strip()


def parse_page(title: str, text: str, foods: dict) -> dict:
    """把一页 wikitext 解析成菜谱；不合格返回 None"""
    name = strip_wiki(title.split("/")[-1]).strip()
    if len(name) < 2 or len(name) > 14 or re.search(r"参考|目录|索引|附录|分类", name):
        return None

    section, ingredients, steps = "", [], []
    for line in text.splitlines():
        s = line.strip()
        head = re.match(r"^==+\s*(.+?)\s*==+$", s)
        if head:
            section = head.group(1)
            continue
        if re.search(r"材料|食材|原料|配料", section) and s.startswith("*"):
            item = strip_wiki(s.lstrip("*").strip())
            if item:
                ingredients.append(item)
        elif re.search(r"做法|作法|步骤|制作|烹", section) and s.startswith("#"):
            step = strip_wiki(s.lstrip("#").strip())
            if len(step) > 3:
                steps.append(step)

    if len(steps) < 2 or not ingredients:
        return None

    body = name + "".join(steps)
    if any(w in body for w in FORBIDDEN):
        return None

    core, kcal = [], 0.0
    for line in ingredients:
        raw = re.split(r"[：:，,、\s]", line)[0]
        std = match_food(raw, foods)
        if not std or std in CONDIMENTS or std in core:
            continue
        info = foods[std]
        core.append(std)
        kcal += info["kcal"] * 100.0 / (info.get("grams") or 100)

    if not core:
        return None
    if not any(ch in name for item in core for ch in item):
        return None

    if re.search(r"饭|面|粥|粉|饺|包|馒头|饼|吐司", name):
        category, slots = "主食", ["早餐", "午餐", "晚餐"]
    elif any(k in item for item in core for k in PROTEIN):
        category, slots = "优质蛋白", ["午餐", "晚餐"]
    elif any(k in item for item in core for k in FRUIT_DAIRY):
        category, slots = "水果奶制品", ["加餐"]
    elif any(c in ROOT for c in core):
        category, slots = "根茎类", ["午餐", "晚餐"]
    else:
        category, slots = "绿叶菜", ["午餐", "晚餐"]

    return {
        "name": name,
        "category": category,
        "slots": slots,
        "core": core[:4],
        "kcal": max(100, min(600, int(round(kcal / 10) * 10))),
        "steps": steps,
        "avoid": [],
        "source": "Wikibooks",
        "url": "https://zh.wikibooks.org/wiki/" + quote(title.replace(" ", "_")),
    }


def match_food(raw: str, foods: dict) -> str:
    """把食材名对齐到食材库标准名"""
    name = re.sub(r"[（(].*?[)）]", "", raw).strip()
    if name in foods:
        return name
    for std, info in foods.items():
        if name in info.get("alias", []) or std in name or name in std:
            return std
    return ""


def fetch_pages(limit: int = 0) -> list:
    """拉取分类下所有页面的 wikitext，返回 [(title, content)]"""
    data = api({"action": "query", "list": "categorymembers", "cmtitle": "Category:食譜",
                "cmtype": "page", "cmlimit": "500"})
    titles = [m["title"] for m in data.get("query", {}).get("categorymembers", [])]
    if limit:
        titles = titles[:limit]

    pages = []
    for i in range(0, len(titles), 20):
        batch = titles[i:i + 20]
        try:
            resp = api({"action": "query", "prop": "revisions", "rvprop": "content",
                        "rvslots": "main", "titles": "|".join(batch)})
        except Exception:
            time.sleep(2)
            continue
        time.sleep(1.2)  # 遵守 Wikimedia 限流
        for page in resp.get("query", {}).get("pages", []):
            revs = page.get("revisions") or []
            if not revs:
                continue
            try:
                pages.append((page.get("title", ""), revs[0]["slots"]["main"]["content"]))
            except (KeyError, TypeError):
                continue
    return pages


def collect_wikibooks(foods: dict, existing_names: set, limit: int = 0) -> list:
    """兼容旧接口：拉取 + 解析"""
    recipes = []
    for title, text in fetch_pages(limit):
        item = parse_page(title, text, foods)
        if item and item["name"] not in existing_names:
            existing_names.add(item["name"])
            recipes.append(item)
    return recipes
