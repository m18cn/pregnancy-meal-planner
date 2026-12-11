# -*- coding: utf-8 -*-
"""采集数据层：原始层 + SQLite 主库 + 增量去重 + 导出。"""
import hashlib
import json
import re
import sqlite3
from datetime import datetime
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
OUT_DIR = BASE_DIR.parent / "out"   # 产物统一放项目根 out/，已被 .gitignore 排除
DB_PATH = OUT_DIR / "recipes.db"
RAW_DIR = OUT_DIR / "raw"
PARSER_VERSION = "2.0"

ALIAS = {"西红柿": "番茄", "蕃茄": "番茄", "马铃薯": "土豆", "洋芋": "土豆",
         "鸡胸": "鸡胸肉", "土鸡蛋": "鸡蛋", "青菜": "小白菜"}


def connect() -> sqlite3.Connection:
    """打开数据库并保证表结构存在（产物目录不存在时自动创建）"""
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(DB_PATH)
    conn.execute("PRAGMA journal_mode=WAL")
    conn.executescript("""
    CREATE TABLE IF NOT EXISTS raw_pages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source TEXT NOT NULL,
      url TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      fetched_at TEXT NOT NULL,
      raw_path TEXT NOT NULL,
      content TEXT NOT NULL,
      UNIQUE(source, url, content_hash)
    );
    CREATE TABLE IF NOT EXISTS recipes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      name_norm TEXT NOT NULL,
      category TEXT NOT NULL,
      slots TEXT NOT NULL,
      core TEXT NOT NULL,
      kcal INTEGER NOT NULL,
      steps TEXT NOT NULL,
      sources TEXT NOT NULL,
      source_url TEXT NOT NULL,
      license TEXT NOT NULL DEFAULT '',
      dedupe_hash TEXT NOT NULL UNIQUE,
      parser_version TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_recipes_norm ON recipes(name_norm);
    """)
    conn.commit()
    return conn


def sha1(text: str) -> str:
    """计算短哈希，用于原始页与菜谱指纹"""
    return hashlib.sha1(text.encode("utf-8", "ignore")).hexdigest()


def norm_name(name: str) -> str:
    """菜名归一：去后缀、括号、空格和标点，统一常见别名"""
    text = re.sub(r"的做法$", "", name.strip())
    text = re.sub(r"[（(].*?[)）]", "", text)
    text = re.sub(r"[\s·、，,。!！?？\-—_]+", "", text)
    for old, new in ALIAS.items():
        text = text.replace(old, new)
    return text.lower()


def jaccard(a, b) -> float:
    """集合相似度"""
    sa, sb = set(a), set(b)
    if not sa or not sb:
        return 0.0
    return len(sa & sb) / len(sa | sb)


def save_raw(conn: sqlite3.Connection, source: str, url: str, content: str) -> bool:
    """原始层落库并归档到 raw/<source>/<date>.jsonl；新内容返回 True"""
    digest = sha1(content)
    now = datetime.now()
    rel = Path("raw") / source / (now.strftime("%Y-%m-%d") + ".jsonl")
    abs_path = OUT_DIR / rel
    abs_path.parent.mkdir(parents=True, exist_ok=True)
    try:
        conn.execute(
            "INSERT INTO raw_pages(source,url,content_hash,fetched_at,raw_path,content) VALUES(?,?,?,?,?,?)",
            (source, url, digest, now.isoformat(timespec="seconds"), str(rel), content))
        conn.commit()
    except sqlite3.IntegrityError:
        return False  # 同一页同一内容已采过
    with open(abs_path, "a", encoding="utf-8") as fh:
        fh.write(json.dumps({"url": url, "hash": digest, "fetched_at": now.isoformat(timespec="seconds"),
                             "content": content}, ensure_ascii=False) + "\n")
    return True


def upsert_recipe(conn: sqlite3.Connection, rec: dict) -> str:
    """增量去重后写入；返回 insert / merge / skip"""
    name_norm = norm_name(rec["name"])
    core = rec.get("core") or []
    slots = rec.get("slots") or []
    steps = rec.get("steps") or []
    if not name_norm or not core or not steps:
        return "skip"

    dedupe_hash = sha1(name_norm + "|" + rec["category"] + "|" + "|".join(sorted(core)))
    now = datetime.now().isoformat(timespec="seconds")
    source_item = {"source": rec.get("source", ""), "url": rec.get("url", "")}

    row = conn.execute("SELECT id, steps, sources FROM recipes WHERE dedupe_hash=?", (dedupe_hash,)).fetchone()
    if row:
        merged = _merge_sources(row[2], source_item)
        conn.execute("UPDATE recipes SET sources=?, updated_at=? WHERE id=?", (merged, now, row[0]))
        conn.commit()
        return "merge"

    # 同名菜：主料重合度高则合并，保留步骤更全的一份
    candidates = conn.execute(
        "SELECT id, core, steps, sources FROM recipes WHERE name_norm=?", (name_norm,)).fetchall()
    for cid, core_json, steps_json, sources_json in candidates:
        if jaccard(json.loads(core_json), core) >= 0.6:
            old_steps = json.loads(steps_json)
            merged_steps = steps if len("".join(steps)) > len("".join(old_steps)) else old_steps
            conn.execute(
                "UPDATE recipes SET steps=?, sources=?, kcal=?, updated_at=? WHERE id=?",
                (json.dumps(merged_steps, ensure_ascii=False), _merge_sources(sources_json, source_item),
                 rec["kcal"], now, cid))
            conn.commit()
            return "merge"

    # 近重复：主料高度重合且菜名也相似，视为同一道菜
    for rid, rname, rcore in conn.execute("SELECT id, name_norm, core FROM recipes").fetchall():
        if rname != name_norm and jaccard(rname, name_norm) >= 0.5 and jaccard(json.loads(rcore), core) >= 0.85:
            return "skip"

    conn.execute(
        "INSERT INTO recipes(name,name_norm,category,slots,core,kcal,steps,sources,source_url,license,dedupe_hash,parser_version,created_at,updated_at)"
        " VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        (rec["name"], name_norm, rec["category"], json.dumps(slots, ensure_ascii=False),
         json.dumps(core, ensure_ascii=False), int(rec["kcal"]),
         json.dumps(steps, ensure_ascii=False), json.dumps([source_item], ensure_ascii=False),
         rec.get("url", ""), rec.get("license", ""), dedupe_hash, PARSER_VERSION, now, now))
    conn.commit()
    return "insert"


def _merge_sources(existing_json: str, new_item: dict) -> str:
    """把新来源合并进已有来源列表，按 url 去重"""
    try:
        items = json.loads(existing_json)
    except Exception:
        items = []
    if not any(x.get("url") == new_item.get("url") and x.get("source") == new_item.get("source") for x in items):
        items.append(new_item)
    return json.dumps(items, ensure_ascii=False)


def export_recipes(conn: sqlite3.Connection) -> list:
    """从主库导出前端结构"""
    rows = conn.execute(
        "SELECT name,category,slots,core,kcal,steps,sources,source_url FROM recipes ORDER BY id").fetchall()
    out = []
    for name, category, slots, core, kcal, steps, sources, url in rows:
        src = json.loads(sources) if sources else []
        out.append({
            "name": name,
            "category": category,
            "slots": json.loads(slots),
            "core": json.loads(core),
            "kcal": kcal,
            "steps": json.loads(steps),
            "avoid": [],
            "source": src[0]["source"] if src else "",
            "url": url,
        })
    return out


def stats(conn: sqlite3.Connection) -> dict:
    """返回原始层与主库计数"""
    raw = conn.execute("SELECT COUNT(*) FROM raw_pages").fetchone()[0]
    total = conn.execute("SELECT COUNT(*) FROM recipes").fetchone()[0]
    by_source = dict(conn.execute("SELECT source, COUNT(*) FROM raw_pages GROUP BY source").fetchall())
    return {"raw_pages": raw, "recipes": total, "raw_by_source": by_source}
