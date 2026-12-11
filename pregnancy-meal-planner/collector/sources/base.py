# -*- coding: utf-8 -*-
"""采集源适配层的公共契约。

一个源 = 抓取函数（limit -> 页面迭代器）+ 解析函数（页面 -> 菜谱 dict|None）。
管线（落原始层 → 解析 → 去重入库 → 导出）统一由 collect.py 负责，源只关心自己的格式。

限速：每个源自带 crawl_delay（来自 robots.txt 的 Crawl-delay，缺省取保守值），
所有请求串行经过同一个 RateLimiter，失败只影响当前页。
"""
from dataclasses import dataclass, field
from typing import Callable, Dict, Iterator, Optional
import time
from urllib.request import Request, urlopen

UA = "PregnancyMealPlannerBot/2.0 (personal, low-volume; recipe research)"


@dataclass(frozen=True)
class RawPage:
    """一份原始内容：url 用于溯源与去重，meta 供解析器取源站特有字段"""
    url: str
    content: str
    meta: Dict[str, object] = field(default_factory=dict)


@dataclass(frozen=True)
class Source:
    """一个采集源。

    redistribute_allowed=False 表示源站明确禁止转载/未给出许可，
    默认不参与采集，只有显式传 --include-restricted 才会跑。

    fetch(limit, offset)：offset 在源内直接作用在列表切片上，
    避免为了跳过前 N 条而白请求 N 个页面。
    """
    key: str                      # 入库 source 字段
    label: str                    # 日志里显示的名字
    license: str                  # 许可证/版权说明，写入 recipes.license
    redistribute_allowed: bool
    crawl_delay: float            # 两次请求之间的最小间隔（秒）
    fetch: Callable[[int, int], Iterator[RawPage]]
    parse: Callable[[RawPage, dict], Optional[dict]]


class RateLimiter:
    """串行限速器：保证同一源两次请求间隔不小于 min_interval 秒"""

    def __init__(self, min_interval: float):
        self._min = max(0.0, float(min_interval))
        self._last = 0.0

    def wait(self) -> None:
        if self._min <= 0:
            return
        gap = time.monotonic() - self._last
        if gap < self._min:
            time.sleep(self._min - gap)
        self._last = time.monotonic()


def http_get(url: str, limiter: RateLimiter, timeout: int = 30,
             retries: int = 2, headers: Optional[dict] = None) -> bytes:
    """限速 + 重试的 GET；最终失败抛 RuntimeError，由调用方计入该源失败数"""
    last = None
    for attempt in range(retries + 1):
        limiter.wait()
        try:
            req = Request(url, headers=dict({"User-Agent": UA}, **(headers or {})))
            with urlopen(req, timeout=timeout) as resp:
                return resp.read()
        except Exception as exc:  # 网络/HTTP/编码各类失败统一在这里兜住
            last = exc
            if attempt < retries:
                time.sleep(2 * (attempt + 1))
    raise RuntimeError(f"请求失败 {url}: {last}")


def strip_tags(html: str) -> str:
    """去脚本/样式/标签，压成一行可解析文本"""
    import re
    text = re.sub(r"<script[\s\S]*?</script>", " ", html, flags=re.I)
    text = re.sub(r"<style[\s\S]*?</style>", " ", text, flags=re.I)
    text = re.sub(r"<br\s*/?>", " ", text, flags=re.I)
    text = re.sub(r"<[^>]+>", " ", text)
    text = text.replace("&nbsp;", " ").replace("&amp;", "&").replace("&lt;", "<").replace("&gt;", ">")
    return re.sub(r"\s+", " ", text).strip()
