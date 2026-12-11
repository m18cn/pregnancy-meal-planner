# 采集源清单与可抓性实测（2026-12-11）

本文件记录**实际探测结果**，不是计划。新增源前先看这里，别重复踩坑。

## 已接入

| key | 站点 | 许可 | 允许转载 | 限速 | 状态 |
|---|---|---|---|---|---|
| `howtocook` | [HowToCook](https://github.com/Anduin2017/HowToCook)（GitHub 原始 md） | Unlicense | 是 | 并发 8，无间隔 | 可用 |
| `wikibooks` | [中文维基教科书](https://zh.wikibooks.org) Category:食譜 | CC BY-SA 4.0 | 是 | API 自带 1.2s | 可用 |
| `meishichina` | [美食天下](https://home.meishichina.com) | © 作者独家授权 | **否** | 2.0s | 默认关闭 |

`meishichina` 默认不采集：robots 允许抓取（`User-agent: * / Allow: /`），
但详情页正文标注「本菜谱为作者独家发布于美食天下，禁止其他平台或个人转载」。
需要本地个人使用时显式开启：

```bash
python collect.py --once --source meishichina --limit 5 --include-restricted
```

## 已排除（实测不可用）

| 站点 | 结果 | 结论 |
|---|---|---|
| 下厨房 xiachufang.com | robots 可读，但列表页返回 **418**（反爬） | 不抓 |
| 豆果美食 douguo.com | robots 可读，列表页 **403** | 不抓 |
| 香哈 xiangha.com | robots **403**，栏目页 **500** | 不抓 |
| 美食杰 meishij.net | robots **404**（无规则），首页 **403** | 无明确许可 + 拒绝访问 |
| 好豆 haodou.com / 家常菜谱 jiachangcai.net / 中华美食网 zhms.cn / chinacaipu.com | 连接失败（DNS/TLS/超时） | 不可达 |
| 28sp.cn | **502** | 不可用 |

## 新增一个源的步骤

1. 建 `collector/sources/<site>.py`，实现：
   - `fetch(limit) -> Iterator[RawPage]`：抓列表 → 逐条抓详情，所有请求走 `RateLimiter`
   - `parse(page, foods) -> dict | None`：不合格返回 `None`（会被计入 invalid）
   - 模块底部导出 `SOURCE = Source(...)`
2. 在 `collect.py` 的 `build_sources()` 里登记。
3. 源站禁止转载 → `redistribute_allowed=False`。
4. **先离线验证解析器**：把一页 HTML 存到本地，直接调 `parse(RawPage(...), foods)` 看
   `core` / `kcal` / `steps` 是否正常——本项目就是这么发现「步骤残留 `recipeStep_word">`」
   和「主料全被丢弃」的，联网盲跑会浪费请求。

## 数据管线要点

- 产物全部在项目根 `out/`（`.gitignore` 已排除）：`recipes.db`、`raw/<source>/*.jsonl`、
  `recipes.json`、`recipes.js`、`state.json`、`collect.log`。
- 食材表唯一事实源是 `src/data/foods.json`；`src/data/foods.runtime.js` 由
  `node scripts/gen-foods.mjs` 生成，改完跑 `--check` 校验一致。
- 入库去重键是 `sha1(name_norm + category + core)`：**同名但分类或主料不同会各存一条**，
  前端 `data.js` 合并时再按菜名收敛（手写库优先）。
