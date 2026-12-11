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
# 繁体/异体写法在维基页面里很常见（製法、作法、饀料…），白名单要一并覆盖
MATERIAL_RE = re.compile(r"材料|食材|原料|配料|用料|主料|辅料|调料|调味|餡料|餡|备料|備料")
STEP_RE = re.compile(r"做法|作法|步骤|制作|烹|烹饪|製法|烹饪|炮製|炮制|製|炒法|煮法")

FORBIDDEN = ["刺身", "生腌", "醉虾", "醉蟹", "溏心", "生鱼片", "生鸡蛋", "料酒", "黄酒", "啤酒", "白酒",
             "红酒", "葡萄酒", "金枪鱼", "剑鱼", "鲨鱼", "旗鱼", "方头鱼", "未杀菌", "生豆浆", "发芽"]
CONDIMENTS = {"葱", "姜", "蒜", "大葱", "小葱", "生姜", "大蒜", "香菜", "食用油", "盐", "糖", "生抽", "老抽",
              "醋", "蚝油", "豆瓣酱", "淀粉", "花椒", "干辣椒", "八角", "胡椒", "黑胡椒", "孜然", "芝麻",
              "香油", "咖喱", "米酒", "味醂", "鸡精", "味精"}
PROTEIN = {"鸡", "鸭", "牛", "猪", "羊", "鱼", "虾", "蟹", "贝", "蛤", "鱿", "蛋", "豆腐", "豆干", "腐竹", "牛奶", "酸奶"}
FRUIT_DAIRY = {"苹果", "香蕉", "橙", "梨", "葡萄", "草莓", "蓝莓", "芒果", "西瓜", "桃", "樱桃", "牛奶", "酸奶", "奶酪"}
ROOT = {"土豆", "山药", "红薯", "紫薯", "芋头", "南瓜", "莲藕", "玉米"}
STAPLE = {"米饭", "面条", "小米", "燕麦", "馒头", "饺子", "馄饨", "玉米", "红薯", "紫薯", "芋头", "土豆", "山药", "吐司", "面包", "米粉", "河粉", "年糕", "饼"}

# 维基食谱大量使用繁体/异体字，而食材库是简体。
# 这里只做字级繁→简映射（覆盖食材与常见繁体字），不引入第三方依赖。
_T2S_PAIRS = [
    ("馬鈴薯", "土豆"), ("洋芋", "土豆"), ("蕃茄", "番茄"), ("西紅柿", "番茄"),
    ("白蘿蔔", "白萝卜"), ("胡蘿蔔", "胡萝卜"), ("蘿蔔", "萝卜"), ("麵包", "面包"),
    ("麵粉", "面粉"), ("豬肉", "猪肉"), ("雞蛋", "鸡蛋"), ("鴨蛋", "鸭蛋"), ("雞肉", "鸡肉"),
    ("牛肉", "牛肉"), ("羊肉", "羊肉"), ("蘿蔔", "萝卜"),
    ("雞", "鸡"), ("鴨", "鸭"), ("鵝", "鹅"), ("豬", "猪"), ("魚", "鱼"),
    ("蝦", "虾"), ("貝", "贝"), ("魷", "鱿"), ("鹽", "盐"), ("醬", "酱"),
    ("薑", "姜"), ("蔥", "葱"), ("飯", "饭"), ("麵", "面"), ("湯", "汤"),
    ("筍", "笋"), ("蘿", "萝"), ("蓮", "莲"), ("紅", "红"), ("綠", "绿"),
    ("鮮", "鲜"), ("內", "内"), ("裡", "里"), ("條", "条"), ("絲", "丝"),
    ("塊", "块"), ("隻", "只"), ("個", "个"), ("顆", "颗"), ("鮮奶", "鲜奶"),
    ("適量", "适量"), ("少許", "少许"), ("堅果", "坚果"), ("雞粉", "鸡精"),
]


def to_simplified(name: str) -> str:
    """食材名繁→简：长词优先替换，未收录的字原样保留"""
    out = name
    for zh, simp in sorted(_T2S_PAIRS, key=lambda kv: -len(kv[0])):
        out = out.replace(zh, simp)
    return out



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

    # 维基页面格式极不统一：材料区可能是 ==材料== 章节，也可能只是
    # 「'''材料:'''」「'''原料'''」这样的加粗小标题；列表项可能是 * / # / 1.
    # 也可能就是裸文本。所以这里按「当前处于哪一区」而不是按行前缀判断。
    section, area, ingredients, steps = "", "", [], []
    in_recipe = False
    for line in text.splitlines():
        s = line.strip()
        head = re.match(r"^(==+)\s*(.+?)\s*==+$", s)
        if head:
            level = len(head.group(1))
            label = head.group(2)
            if level <= 2:
                # 二级标题是新的一区；===xxx=== 只是当前区里的小分组（如「===甜酸汁===」），不重置
                section, area = label, ""
                if MATERIAL_RE.search(label):
                    in_recipe = True
            continue
        if not s or s.startswith("[[") or s.startswith("----") or s.startswith("{{"):
            continue

        # 加粗小标题：'''材料:''' / '''原料''' / '''做法:'''
        bold = re.fullmatch(r"'{2,3}\s*([^']{1,12}?)\s*[:：]?\s*'{2,3}", s)
        if bold:
            label = bold.group(1)
            if MATERIAL_RE.search(label):
                area = "material"
            elif STEP_RE.search(label):
                area = "step"
            else:
                area = ""
            continue

        body = re.sub(r"^([*#]+|\d+[.、])\s*", "", s).strip()
        if not body:
            continue

        # 材料区里排得太靠后的段落是说明文字，不是材料
        if area == "material" and len(ingredients) >= 3 and len(body) > 40:
            area = ""
            continue

        in_material_section = bool(MATERIAL_RE.search(section))
        in_step_section = bool(STEP_RE.search(section))
        if area == "material" or (not area and in_material_section) \
                or (not area and not in_step_section and in_recipe and s[:1] in ("*", "#")):
            # 一行里可能并列多个材料，按中文逗号/顿号拆开
            for part in re.split(r"[，,、；;]", strip_wiki(body)):
                part = part.strip()
                if part:
                    ingredients.append(part)
        elif area == "step" or (not area and in_step_section) \
                or (not area and not in_material_section and not in_recipe):
            step = strip_wiki(body)
            if len(step) > 3:
                steps.append(step)

    if len(steps) < 2 or not ingredients:
        return None

    body = name + "".join(steps)
    if any(w in body for w in FORBIDDEN):
        return None

    core, kcal = [], 0.0
    for line in ingredients:
        raw = re.split(r"[：:，,、\s/]", line)[0]
        # 剥掉「猪里脊肉400克」这类紧跟数字的行内用量
        raw = re.sub(r"^\d+(?:\.\d+)?\s*(?:克|g|千克|kg|毫升|ml|个|只|根|片|勺|汤匙|碗|把|瓣|颗)?\s*", "", raw)
        raw = re.sub(r"(适量|少许|若干)$", "", raw).strip()
        std = match_food(to_simplified(raw), foods)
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


def fetch_pages(limit: int = 0, offset: int = 0) -> list:
    """拉取分类下所有页面的 wikitext，返回 [(title, content)]；offset 跳过列表前 N 条"""
    data = api({"action": "query", "list": "categorymembers", "cmtitle": "Category:食譜",
                "cmtype": "page", "cmlimit": "500"})
    titles = [m["title"] for m in data.get("query", {}).get("categorymembers", [])]
    if limit:
        titles = titles[offset:offset + limit]
    elif offset:
        titles = titles[offset:]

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
