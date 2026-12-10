"""
孕期备餐 · 本地模型代理
------------------------------------------------------------
前端不直接持有 API Key，所有模型请求都经由本机 Python 服务转发。
内置两条通道，均按 OpenAI 兼容格式调用：

  1) default      通义千问 / 智谱 / DeepSeek 官方等（LLM_*）
  2) chatanywhere ChatAnywhere 中转（CHATANYWHERE_*，默认 deepseek-v4.1-flash）

启动（PowerShell）：
    pip install -r requirements.txt
    $env:LLM_API_KEY="你的key"
    python server.py

使用 ChatAnywhere 通道：
    $env:CHATANYWHERE_API_KEY="你的 chatanywhere key"
    $env:CHATANYWHERE_BASE_URL="https://api.chatanywhere.tech/v1"
    $env:CHATANYWHERE_MODEL="deepseek-v4.1-flash"
    python server.py

接口：
    GET  /api/health     健康检查（不返回 key）
    GET  /api/providers  可用通道列表
    POST /api/plan       只从菜谱库挑选一天三餐
    POST /api/chat       通用单轮/多轮对话透传
"""

import json
import os
import re
from pathlib import Path
from typing import Any, Dict, List, Optional

import httpx
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel


def _load_dotenv(path: Path) -> None:
    """读取同目录 .env；已存在的环境变量优先，方便命令行临时覆盖"""
    if not path.exists():
        return
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip().strip('"').strip("'")
        if key and key not in os.environ:
            os.environ[key] = value


_load_dotenv(Path(__file__).with_name(".env"))


def _env(key: str, default: str = "") -> str:
    """读取环境变量并去掉首尾空白"""
    return os.getenv(key, default).strip()


# 两条通道：key 只存在服务端环境变量，不下发给浏览器
PROVIDERS: Dict[str, Dict[str, str]] = {
    "default": {
        "label": "默认通道（通义 / 智谱）",
        "base_url": _env("LLM_BASE_URL", "https://dashscope.aliyuncs.com/compatible-mode/v1").rstrip("/"),
        "api_key": _env("LLM_API_KEY"),
        "model": _env("LLM_MODEL", "qwen-plus"),
    },
    "chatanywhere": {
        "label": "ChatAnywhere（DeepSeek）",
        "base_url": _env("CHATANYWHERE_BASE_URL", "https://api.chatanywhere.tech/v1").rstrip("/"),
        "api_key": _env("CHATANYWHERE_API_KEY"),
        "model": _env("CHATANYWHERE_MODEL", "deepseek-v4.1-flash"),
    },
}

app = FastAPI(title="Pregnancy Meal Planner Proxy")

# 页面可能是 file:// 打开，Origin 为 null，这里统一放开；服务只监听 127.0.0.1
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


class PlanRequest(BaseModel):
    """前端传来的搭配请求"""
    pantry: List[str] = []
    stage: str = "mid"
    target: int = 2000
    lib: List[Dict[str, Any]] = []
    provider: str = "default"
    variation: int = 0
    avoid_names: List[str] = []
    prefer: str = ""
    mode: str = "free"           # free=自由生成，lib=只从菜谱库选
    ingredients: List[str] = []  # 自由生成时允许使用的食材清单


class ChatRequest(BaseModel):
    """通用对话请求，等价于直接调 /chat/completions"""
    messages: List[Dict[str, str]]
    provider: str = "default"
    model: Optional[str] = None
    temperature: float = 0.3


STAGE_NAMES = {"early": "孕早期（1–13 周）", "mid": "孕中期（14–27 周）", "late": "孕晚期（28 周后）"}

SYSTEM_PROMPT = """你是孕期一日三餐搭配助手。用户会给一份菜谱库和家里现有食材，你只能从菜谱库里选菜，禁止编造库外菜名。

目标：给出孕妇可以吃、家常口味、结构完整的一日三餐。不需要刻意清淡，炒、炖、红烧、煎、蒸都可以，只要不选孕期忌口食材即可。

硬性规则：
1. 早餐 1 道，必须选餐次含“早餐”的条目（条目本身已含主食 + 蛋/奶）；可再选 1 道“水果奶制品”。
2. 午餐、晚餐各 3 道：1 道“主食” + 1 道“优质蛋白” + 1 道“绿叶菜/根茎类”。
3. 加餐 1–2 道，只能选“水果奶制品”。
4. 同一天不能重复同一道菜；除主食外，不能重复核心食材。
5. 优先选核心食材与“家里现有食材”重合度高的菜；每道菜最多缺 1 样核心食材，缺的会进补买清单。
6. 三餐口味要有变化，不要三顿都是清蒸或水煮。
7. 总热量尽量接近目标热量。主食给 portion：0.75 / 1 / 1.25 / 1.5，分别代表大半碗 / 1 碗 / 1 碗半 / 2 碗。
8. 不得选择 avoid 里包含当前阶段的菜。
9. 如果用户给出“需要避开的菜名”，本次必须全部避开，早餐尤其要换一道不同的。

只输出 JSON，不要解释，格式：
{"breakfast":[{"name":"菜名","portion":1}],"lunch":[{"name":"菜名","portion":1}],"dinner":[{"name":"菜名","portion":1}],"snack":[{"name":"菜名"}],"note":"一句话说明"}"""


FREE_SYSTEM_PROMPT = """你是中国家庭孕期一日三餐搭配助手。根据家里现有食材，自由设计真实存在、大众常见的家常菜。

铁律：
1. 菜名必须是真实家常菜，禁止编造，禁止把“食材名 + 做法”硬拼成不存在的菜。
2. core 里的食材必须从“允许食材清单”里选，不能出现清单外食材；葱姜蒜、油盐酱醋只在步骤里出现，不放进 core。
3. 菜名必须和 core 对得上，例如“番茄炒蛋”对应番茄、鸡蛋；虾仁的菜里不能出现“鱼身”。
4. 做法必须符合这道菜的真实烹饪逻辑：菜正好 3 步；水果、奶类可以 1–3 步。
5. 孕妇可吃，不忌口即可；禁止生食、酒（含料酒）、高汞鱼、未杀菌奶、未熟豆角。
6. 三餐口味要有变化，不要三顿清蒸水煮。
7. 优先用家里现有食材，缺的会进补买清单，每道菜最多缺 1 样 core。

结构：
- 早餐 1 道：category 固定“主食”，本身要含主食 + 蛋/奶；可再加 1 道“水果奶制品”。
- 午餐、晚餐各 3 道：1 主食 + 1 优质蛋白 + 1 绿叶菜/根茎类。
- 加餐 1–2 道，只能“水果奶制品”。

每道菜字段：{"name":"真实菜名","category":"主食|优质蛋白|绿叶菜|根茎类|水果奶制品","core":["允许清单里的食材"],"kcal":估算热量,"steps":["步骤1","步骤2","步骤3"],"avoid":[]}
只输出 JSON：{"breakfast":[],"lunch":[],"dinner":[],"snack":[],"note":""}"""

CATEGORIES = {"主食", "优质蛋白", "绿叶菜", "根茎类", "水果奶制品"}
STAPLE_KEYS = ["米饭", "杂粮饭", "面条", "米粉", "河粉", "意面", "小米", "燕麦", "全麦面包", "馒头", "饺子", "馄饨", "红薯", "紫薯", "芋头", "玉米", "土豆", "山药", "年糕"]
PROTEIN_KEYS = ["鸡蛋", "鸭蛋", "豆腐", "豆干", "腐竹", "千张", "豆皮", "牛奶", "酸奶", "豆浆", "鸡", "鸭肉", "牛肉", "牛腩", "猪", "五花肉", "排骨", "羊肉", "虾", "蛤蜊", "鱿鱼", "扇贝", "蛏子", "鲈鱼", "鳕鱼", "三文鱼", "鲳鱼", "带鱼", "黄鱼", "鲅鱼", "龙利鱼", "猪肝", "毛豆", "花生米"]
VEG_KEYS = ["菠菜", "生菜", "油麦菜", "小白菜", "娃娃菜", "包菜", "西兰花", "菜花", "芹菜", "韭菜", "蒜苔", "蒜苗", "韭黄", "芦笋", "莴笋", "空心菜", "茼蒿", "豆角", "豆芽", "茄子", "番茄", "番茄", "黄瓜", "冬瓜", "丝瓜", "南瓜", "苦瓜", "西葫芦", "莲藕", "白萝卜", "胡萝卜", "木耳", "香菇", "杏鲍菇", "金针菇", "紫甘蓝", "荷兰豆", "秋葵", "银耳", "洋葱", "玉米", "山药", "土豆", "红薯"]
FRUIT_DAIRY_KEYS = ["苹果", "香蕉", "橙子", "猕猴桃", "草莓", "蓝莓", "葡萄", "梨", "桃", "火龙果", "樱桃", "西梅", "芒果", "西瓜", "牛奶", "酸奶", "豆浆"]
FORBIDDEN_WORDS = ["生鱼", "刺身", "寿司", "醉虾", "醉蟹", "溏心", "生鸡蛋", "生蚝", "啤酒", "红酒", "黄酒", "白酒", "料酒", "剑鱼", "鲨鱼", "旗鱼", "方头鱼", "金枪鱼", "未杀菌", "生豆浆", "发芽", "山楂", "桂圆", "薏米"]
WHOLE_FISH = {"鲈鱼", "鳕鱼", "黄鱼", "带鱼", "鲳鱼", "三文鱼", "鲅鱼", "龙利鱼"}
CLASSIC_WHITELIST = {"地三鲜", "蚂蚁上树", "锅包肉", "鱼香肉丝", "宫保鸡丁", "麻婆豆腐", "回锅肉", "糖醋里脊", "红烧肉", "可乐鸡翅", "番茄炒蛋", "青椒肉丝", "土豆炖牛肉", "清蒸鲈鱼", "红烧带鱼", "蒜蓉西兰花", "蚝油生菜", "紫菜蛋花汤", "海带豆腐汤", "冬瓜排骨汤"}


def _hit(core: List[str], keys: List[str]) -> bool:
    """core 中是否有食材命中给定类别关键词"""
    for item in core:
        for key in keys:
            if key in item or item in key:
                return True
    return False


def _char_hit(text: str, core: List[str]) -> bool:
    """文本里是否出现 core 中任一字，用于菜名/做法与食材的粗校验"""
    for item in core:
        for ch in item:
            if ch in text:
                return True
    return False


def _validate_free(plan: Dict[str, Any], req: PlanRequest) -> List[str]:
    """自由生成模式的校验：结构、食材词表、菜名与做法一致性、忌口"""
    errors: List[str] = []
    allowed = set(req.ingredients)
    meals = {k: plan.get(k) or [] for k in ("breakfast", "lunch", "dinner", "snack")}

    for key, items in meals.items():
        if not isinstance(items, list):
            errors.append(f"{key} 必须是数组")

    if len(meals["breakfast"]) not in (1, 2):
        errors.append("早餐必须是 1 道完整主食，最多再加 1 道水果奶制品")
    if len(meals["lunch"]) != 3:
        errors.append("午餐必须是 1 主食 + 1 荤菜 + 1 蔬菜，共 3 道")
    if len(meals["dinner"]) != 3:
        errors.append("晚餐必须是 1 主食 + 1 荤菜 + 1 蔬菜，共 3 道")
    if len(meals["snack"]) > 2:
        errors.append("加餐最多 2 道")

    for key in ("lunch", "dinner"):
        cats = [d.get("category") for d in meals[key] if isinstance(d, dict)]
        if cats.count("主食") != 1 or cats.count("优质蛋白") != 1:
            errors.append(f"{key} 必须各有 1 道主食和 1 道优质蛋白")
        if sum(1 for c in cats if c in ("绿叶菜", "根茎类")) != 1:
            errors.append(f"{key} 必须有 1 道绿叶菜或根茎类")

    if meals["breakfast"] and isinstance(meals["breakfast"][0], dict):
        if meals["breakfast"][0].get("category") != "主食":
            errors.append("早餐第一道必须是主食")
    for item in meals["breakfast"][1:]:
        if item.get("category") != "水果奶制品":
            errors.append("早餐第二道只能是水果奶制品")
    for item in meals["snack"]:
        if item.get("category") != "水果奶制品":
            errors.append("加餐只能是水果奶制品")

    seen_names = set()
    used_core = set()

    for key, items in meals.items():
        for dish in items:
            if not isinstance(dish, dict):
                errors.append(f"{key} 里有非对象菜品")
                continue
            name = str(dish.get("name") or "").strip()
            core = dish.get("core") or []
            steps = dish.get("steps") or []
            category = dish.get("category")

            if not (2 <= len(name) <= 12):
                errors.append(f"菜名长度不合适：{name}")
            if name in req.avoid_names:
                errors.append(f"出现了要求避开的菜名：{name}")
            if category not in CATEGORIES:
                errors.append(f"{name} 的分类不合法：{category}")
            if not isinstance(core, list) or not (1 <= len(core) <= 5):
                errors.append(f"{name} 的 core 必须是 1–5 种食材")
                core = []
            outside = [c for c in core if c not in allowed]
            if outside:
                errors.append(f"{name} 用了允许清单外的食材：{'、'.join(outside)}")
            if not (isinstance(dish.get("kcal"), (int, float)) and 50 <= dish.get("kcal") <= 700):
                errors.append(f"{name} 的热量不合理")

            if not isinstance(steps, list) or not (1 <= len(steps) <= 3) or any(len(str(s)) < 4 for s in steps):
                errors.append(f"{name} 需要 1–3 步做法，每步不少于 4 个字")
            elif category != "水果奶制品" and len(steps) != 3:
                errors.append(f"{name} 必须是 3 步做法")

            text = name + "".join(str(s) for s in steps)
            bad = [w for w in FORBIDDEN_WORDS if w in text]
            if bad:
                errors.append(f"{name} 含孕期禁忌：{'、'.join(bad)}")
            if ("鱼身" in text or "整条" in text) and not (set(core) & WHOLE_FISH):
                errors.append(f"{name} 写了鱼身/整条，但 core 不是整鱼")
            if core and name not in CLASSIC_WHITELIST and not _char_hit(name, core):
                errors.append(f"{name} 的菜名和 core 对不上")
            if core and not _char_hit("".join(str(s) for s in steps), core):
                errors.append(f"{name} 的做法里没提到主料")

            if category == "主食" and not _hit(core, STAPLE_KEYS):
                errors.append(f"{name} 标成主食但没有主食食材")
            if category == "优质蛋白" and not _hit(core, PROTEIN_KEYS):
                errors.append(f"{name} 标成优质蛋白但没有蛋白食材")
            if category in ("绿叶菜", "根茎类") and not _hit(core, VEG_KEYS):
                errors.append(f"{name} 标成蔬菜但没有蔬菜食材")
            if category == "水果奶制品" and not _hit(core, FRUIT_DAIRY_KEYS):
                errors.append(f"{name} 标成水果奶制品但食材不符")

            if name in seen_names and category != "主食":
                errors.append(f"重复菜品：{name}")
            seen_names.add(name)
            if category != "主食":
                dup = used_core & set(core)
                if dup:
                    errors.append(f"同一天重复核心食材：{'、'.join(dup)}")
                used_core |= set(core)

    total = sum(d.get("kcal", 0) for items in meals.values() for d in items if isinstance(d, dict))
    if total and abs(total - req.target) > 400:
        errors.append(f"总热量 {total} kcal 与目标 {req.target} 偏差过大")

    return errors


def _get_provider(key: str) -> Dict[str, str]:
    """取出通道配置；未配置 key 时给出明确提示"""
    provider = PROVIDERS.get(key or "default")
    if not provider:
        raise HTTPException(status_code=400, detail=f"未知通道：{key}")
    if not provider["api_key"]:
        env_name = "CHATANYWHERE_API_KEY" if key == "chatanywhere" else "LLM_API_KEY"
        raise HTTPException(status_code=500, detail=f"通道 {key} 未配置 {env_name}")
    return provider


def _extract_json(text: str) -> Dict[str, Any]:
    """从模型输出里抠出第一个 JSON 对象，兼容 ```json 包裹"""
    clean = re.sub(r"```(?:json)?", "", text).strip()
    start = clean.find("{")
    end = clean.rfind("}")
    if start == -1 or end == -1 or end <= start:
        raise ValueError("模型没有返回 JSON")
    return json.loads(clean[start:end + 1])


def _validate(plan: Dict[str, Any], lib: List[Dict[str, Any]]) -> None:
    """基础校验：菜名必须在库内，且不能重复（主食允许午晚各一份）"""
    names = {d.get("name"): d for d in lib}
    seen = set()
    for key in ("breakfast", "lunch", "dinner", "snack"):
        items = plan.get(key) or []
        if not isinstance(items, list):
            raise ValueError(f"{key} 不是数组")
        for item in items:
            name = item if isinstance(item, str) else (item or {}).get("name")
            if name not in names:
                raise ValueError(f"库外菜品：{name}")
            category = names[name].get("category")
            if name in seen and category != "主食":
                raise ValueError(f"重复菜品：{name}")
            seen.add(name)


async def _call_model(
    provider_key: str,
    messages: List[Dict[str, str]],
    use_json_mode: bool,
    model_override: Optional[str] = None,
    temperature: float = 0.3,
) -> str:
    """调用 OpenAI 兼容接口，返回文本内容"""
    provider = _get_provider(provider_key)
    body: Dict[str, Any] = {
        "model": model_override or provider["model"],
        "messages": messages,
        "temperature": temperature,
        "max_tokens": 1200,
    }
    if use_json_mode:
        body["response_format"] = {"type": "json_object"}

    headers = {"Authorization": f"Bearer {provider['api_key']}", "Content-Type": "application/json"}
    async with httpx.AsyncClient(timeout=60) as client:
        resp = await client.post(f"{provider['base_url']}/chat/completions", headers=headers, json=body)

    if resp.status_code >= 400:
        raise HTTPException(
            status_code=502,
            detail=f"{provider_key} 接口错误 {resp.status_code}: {resp.text[:200]}",
        )
    data = resp.json()
    try:
        return data["choices"][0]["message"]["content"]
    except (KeyError, IndexError) as exc:
        raise HTTPException(status_code=502, detail=f"{provider_key} 返回格式异常: {exc}")


@app.get("/api/health")
def health() -> Dict[str, Any]:
    """健康检查：只说明是否配置，不返回任何 key"""
    return {
        "ok": True,
        "providers": [
            {"key": k, "label": v["label"], "model": v["model"], "configured": bool(v["api_key"])}
            for k, v in PROVIDERS.items()
        ],
    }


@app.get("/api/providers")
def providers() -> Dict[str, Any]:
    """列出可用通道，供前端下拉框使用"""
    return health()


@app.get("/api/prompt")
def prompt() -> Dict[str, Any]:
    """返回库内/自由生成两套系统提示词"""
    return {"ok": True, "lib": SYSTEM_PROMPT, "free": FREE_SYSTEM_PROMPT}


@app.post("/api/chat")
async def chat(req: ChatRequest) -> Dict[str, Any]:
    """通用对话接口：直接透传给所选通道"""
    if not req.messages:
        raise HTTPException(status_code=400, detail="messages 不能为空")
    content = await _call_model(req.provider, req.messages, False, req.model)
    provider = _get_provider(req.provider)
    return {
        "ok": True,
        "provider": req.provider,
        "model": req.model or provider["model"],
        "content": content,
    }


async def _plan_free(req: PlanRequest) -> Dict[str, Any]:
    """自由生成：模型自己组合真实家常菜，服务端逐项校验，失败带错误重试一次"""
    if not req.ingredients:
        raise HTTPException(status_code=400, detail="允许食材清单为空")

    stage_name = STAGE_NAMES.get(req.stage, req.stage)
    extra = ""
    if req.variation:
        extra += f"这是第 {req.variation} 次生成，请换一套明显不同的组合，早餐必须换。\n"
    if req.avoid_names:
        extra += "本次必须避开这些菜名：" + "、".join(req.avoid_names) + "\n"
    if req.prefer:
        extra += f"额外要求：{req.prefer}\n"

    user_prompt = (
        f"当前阶段：{stage_name}\n"
        f"每日目标热量：{req.target} kcal\n"
        f"家里现有食材：{'、'.join(req.pantry) if req.pantry else '（未填写）'}\n"
        f"{extra}"
        f"允许食材清单（core 只能从这里选）：{json.dumps(req.ingredients, ensure_ascii=False)}"
    )
    messages = [
        {"role": "system", "content": FREE_SYSTEM_PROMPT},
        {"role": "user", "content": user_prompt},
    ]
    temperature = 0.5 if not req.variation else (0.7 if req.variation == 1 else 0.9)
    errors: List[str] = []

    for attempt in range(3):
        content = await _call_model(req.provider, messages, attempt == 0, temperature=temperature)
        try:
            parsed = _extract_json(content)
        except Exception as exc:
            errors = [f"不是合法 JSON：{exc}"]
        else:
            errors = _validate_free(parsed, req)
            if not errors:
                provider = _get_provider(req.provider)
                return {
                    "ok": True,
                    "mode": "free",
                    "provider": req.provider,
                    "model": provider["model"],
                    "plan": parsed,
                }

        # 把上一版和错误一起回灌，让模型定向修正
        messages = messages + [
            {"role": "assistant", "content": content[:1200]},
            {"role": "user", "content": "上面的搭配有这些问题：\n- " + "\n- ".join(errors) + "\n请修正后只输出完整 JSON，不要解释。"},
        ]
        temperature = 0.6

    raise HTTPException(status_code=502, detail="自由生成未通过校验：" + "；".join(errors[:4]))


@app.post("/api/plan")
async def plan(req: PlanRequest) -> Dict[str, Any]:
    """按模式生成一天三餐：free=自由生成并校验，lib=只从菜谱库挑选"""
    if req.mode == "free":
        return await _plan_free(req)

    if not req.lib:
        raise HTTPException(status_code=400, detail="菜谱库为空")

    stage_name = STAGE_NAMES.get(req.stage, req.stage)
    lib_min = [
        {
            "name": d.get("name"),
            "slots": d.get("slots"),
            "category": d.get("category"),
            "core": d.get("core"),
            "kcal": d.get("kcal"),
            "avoid": d.get("avoid", []),
        }
        for d in req.lib
    ]

    extra = ""
    if req.variation:
        extra += f"这是第 {req.variation} 次生成，请给出与上一套明显不同的组合，早餐必须换一道。\n"
    if req.avoid_names:
        extra += "本次必须避开这些菜名：" + "、".join(req.avoid_names) + "\n"
    if req.prefer:
        extra += f"额外要求：{req.prefer}\n"

    user_prompt = (
        f"当前阶段：{stage_name}\n"
        f"每日目标热量：{req.target} kcal\n"
        f"家里现有食材：{'、'.join(req.pantry) if req.pantry else '（未填写）'}\n"
        f"{extra}"
        f"菜谱库（只能从这里选）：\n{json.dumps(lib_min, ensure_ascii=False)}"
    )
    messages = [
        {"role": "system", "content": SYSTEM_PROMPT},
        {"role": "user", "content": user_prompt},
    ]

    # 换组合时提高温度，避免每次都给同一套
    temperature = 0.4 if not req.variation else (0.6 if req.variation == 1 else 0.85)

    last_error = ""
    # 第一次尝试 JSON 模式；不支持 response_format 的中转会自动退回普通模式
    for attempt, use_json in enumerate((True, False)):
        try:
            content = await _call_model(req.provider, messages, use_json, temperature=temperature)
            parsed = _extract_json(content)
            _validate(parsed, req.lib)
            provider = _get_provider(req.provider)
            return {"ok": True, "provider": req.provider, "model": provider["model"], "plan": parsed}
        except HTTPException as exc:
            last_error = str(exc.detail)
            if attempt == 0:
                continue
            raise
        except Exception as exc:  # JSON 解析失败或菜品校验失败时重试一次
            last_error = str(exc)

    raise HTTPException(status_code=502, detail=f"模型没有给出合规搭配：{last_error}")


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="127.0.0.1", port=8000)
