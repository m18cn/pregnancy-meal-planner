# -*- coding: utf-8 -*-
"""美食天下（home.meishichina.com）菜谱源。

可抓性：robots.txt 为 `User-agent: * / Allow: /`（Content-Signal: ai-train=no,
use=reference），因此按 reference 用途、低频率抓取。
**但**页面正文标注「本菜谱为作者独家发布于美食天下，禁止其他平台或个人转载」，
所以本源 redistribute_allowed=False：默认不参与采集，必须显式 --include-restricted。

解析依据实测页面结构（2026-12-11 抓取 recipe-666811）：
  食材：<fieldset class="particulars"><legend>主料</legend>…<b>名称</b>…
  步骤：<div class="recipeStep"><ul><li>…<div class="recipeStep_word">…文字</div>
"""
import re
from typing import Iterator, Optional

from .base import RawPage, RateLimiter, Source, http_get, strip_tags
from .foodmatch import match_food, parse_amount
from .lexicon import CONDIMENTS_UNION, FORBIDDEN_UNION, SYNONYMS

LIST_URL = "https://home.meishichina.com/recipe.html"
DETAIL_RE = re.compile(r'href="(https://home\.meishichina\.com/recipe-\d+\.html)"')
ROOT_VEG = {"土豆", "山药", "红薯", "紫薯", "芋头", "南瓜", "莲藕", "玉米"}
STAPLE_NAME_RE = re.compile(r"粥|面|饭|包|饺|馒头|吐司|饼|粉|年糕")


def _detail_urls(limit: int, offset: int, limiter: RateLimiter) -> list:
    """从菜谱大全列表页取详情页链接（去重保序），按 offset/limit 切片"""
    html = http_get(LIST_URL, limiter).decode("utf-8", "ignore")
    urls, seen = [], set()
    for u in DETAIL_RE.findall(html):
        if u in seen:
            continue
        seen.add(u)
        urls.append(u)
    if limit:
        return urls[offset:offset + limit]
    return urls[offset:] if offset else urls


def fetch(limit: int = 0, offset: int = 0) -> Iterator[RawPage]:
    """抓取阶段：先取列表，再逐个取详情；单页失败只丢该页"""
    limiter = RateLimiter(CRAWL_DELAY)
    try:
        urls = _detail_urls(limit, offset, limiter)
    except Exception:
        return
    for url in urls:
        try:
            html = http_get(url, limiter).decode("utf-8", "ignore")
        except Exception:
            continue
        yield RawPage(url=url, content=html, meta={"source_page": "detail"})


def _name_of(html: str) -> str:
    m = re.search(r"<title>([\s\S]*?)</title>", html, re.I)
    if not m:
        return ""
    title = strip_tags(m.group(1))
    return title.split("的做法")[0].split("_")[0].strip()


def _ingredients(html: str) -> list:
    """返回 [(名称, 用量文案)]，只取“主料/辅料”，调料不算核心食材"""
    out = []
    for block in re.findall(r'<fieldset class="particulars">([\s\S]*?)</fieldset>', html):
        legend = re.search(r"<legend>([\s\S]*?)</legend>", block)
        group = strip_tags(legend.group(1)) if legend else ""
        if "调料" in group:
            continue
        for li in re.findall(r"<li>([\s\S]*?)</li>", block):
            name = re.search(r"<b>([\s\S]*?)</b>", li)
            if not name:
                continue
            amount = re.search(r'<span class="category_s2">([\s\S]*?)</span>', li)
            out.append((strip_tags(name.group(1)), strip_tags(amount.group(1)) if amount else ""))
    return out


def _steps(html: str) -> list:
    """返回步骤文字数组；去掉纯「成品」类尾图与连续重复"""
    block = re.search(r'<div class="recipeStep">([\s\S]*?)</ul>', html)
    if not block:
        return []
    steps = []
    for li in re.findall(r"<li>([\s\S]*?)</li>", block.group(1)):
        k = li.find("recipeStep_word")
        if k < 0:
            continue
        # 从该属性所在标签的 '<div' 起切，否则会残留 'recipeStep_word">' 文本
        start = li.rfind("<div", 0, k)
        text = re.sub(r"^\d+\s*", "", strip_tags(li[start:] if start >= 0 else li[k:])).strip()
        if len(text) < 4 or text in ("成品", "成品图", "完成"):
            continue
        if steps and steps[-1] == text:
            continue
        steps.append(text)
    return steps


def _classify(core: list, name: str, foods: dict) -> tuple:
    """按核心食材的真实类别决定分类与餐次（与 HowToCook 的 DIR_RULES 对齐）"""
    tags = set()
    roles = set()
    for n in core:
        info = foods.get(n, {})
        roles.add(info.get("role"))
        tags.update(info.get("tags") or [])
    if "staple" in roles and STAPLE_NAME_RE.search(name):
        return "主食", ["早餐", "午餐", "晚餐"]
    if "protein" in roles or tags & {"meat", "fish", "tofu", "egg"}:
        return "优质蛋白", ["午餐", "晚餐"]
    if "dairy" in roles or "fruit" in roles:
        return "水果奶制品", ["加餐"]
    if "veg" in roles:
        if any(n in ROOT_VEG for n in core):
            return "根茎类", ["午餐", "晚餐"]
        return "绿叶菜", ["午餐", "晚餐"]
    return "", []


def parse(page: RawPage, foods: dict) -> Optional[dict]:
    """详情页 HTML → 菜谱结构；不合格返回 None"""
    html = page.content
    name = _name_of(html)
    if not (2 <= len(name) <= 14):
        return None

    core, kcal = [], 0.0
    for raw_name, amount in _ingredients(html):
        std = match_food(SYNONYMS.get(raw_name, raw_name), foods)
        if not std or std in CONDIMENTS_UNION or std in core:
            continue
        info = foods[std]
        grams = info.get("grams") or 100
        kcal += info.get("kcal", 0) * parse_amount(amount) / grams
        core.append(std)

    steps = _steps(html)
    if not core or len(steps) < 2:
        return None
    if any(w in name + "".join(steps) for w in FORBIDDEN_UNION):
        return None
    if not any(ch in name for item in core for ch in item):
        return None

    category, slots = _classify(core, name, foods)
    if not category:
        return None

    return {
        "name": name,
        "category": category,
        "slots": slots,
        "core": core[:4],
        "kcal": max(80, min(650, int(round(kcal / 10) * 10))),
        "steps": steps[:6],
        "avoid": [],
        "source": "meishichina",
        "license": "© 美食天下，作者独家授权，禁止转载（仅供本地个人参考）",
        "url": page.url,
    }


CRAWL_DELAY = 2.0  # robots 未给 Crawl-delay，按“每源限速”取保守值 2s

SOURCE = Source(
    key="meishichina",
    label="美食天下",
    license="© 美食天下（禁止转载）",
    redistribute_allowed=False,
    crawl_delay=CRAWL_DELAY,
    fetch=fetch,
    parse=parse,
)
