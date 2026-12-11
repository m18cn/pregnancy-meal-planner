# -*- coding: utf-8 -*-
"""用量解析与食材名对齐（原先内联在 collect.py，抽出供各源复用）。

行为与 collect.py 里原来的三个函数完全一致，只是换了位置。
"""
import re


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
    """解析用量并折算成克；“适量/少许/没有数字”一律回落到默认值"""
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


def match_food(raw: str, foods: dict) -> str:
    """把菜谱食材名对齐到食材库标准名；对不上返回空串"""
    name = re.sub(r"[（(].*?[)）]", "", raw).strip()
    if name in foods:
        return name
    for std, info in foods.items():
        if name in info.get("alias", []) or std in name or name in std:
            return std
    return ""
