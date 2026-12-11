# -*- coding: utf-8 -*-
"""采集源适配器包。

新增一个源的做法：
  1. 在本目录建 <site>.py，提供 fetch(limit) -> Iterator[RawPage] 与
     parse(page, foods) -> dict|None，并导出一个 Source 实例；
  2. 在 collect.py 的 build_sources() 里登记；
  3. 若源站禁止转载，Source.redistribute_allowed 置 False（默认不采集）。
"""
from .base import RawPage, RateLimiter, Source, http_get, strip_tags

__all__ = ["RawPage", "RateLimiter", "Source", "http_get", "strip_tags"]
