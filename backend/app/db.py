import os
import sqlite3
from contextlib import contextmanager
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DB_PATH = Path(os.environ.get('WORDS_DB', str(ROOT / 'data' / 'words.sqlite3')))

BASE_SCHEMA = '''
CREATE TABLE IF NOT EXISTS users (
 id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL,
 role TEXT NOT NULL CHECK(role IN ('parent','child')), is_active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS auth_sessions (
 token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id),
 csrf_token TEXT NOT NULL, expires_at REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS decks (
 id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id),
 name TEXT NOT NULL, created_at REAL NOT NULL, started_at REAL
);
CREATE TABLE IF NOT EXISTS words (
 id INTEGER PRIMARY KEY, deck_id INTEGER NOT NULL REFERENCES decks(id),
 word TEXT NOT NULL, meaning TEXT NOT NULL, example TEXT NOT NULL DEFAULT '',
 example_translation TEXT NOT NULL DEFAULT '', audio TEXT NOT NULL DEFAULT '',
 phonetic TEXT NOT NULL DEFAULT '', stage INTEGER NOT NULL DEFAULT -1, due_at REAL
);
CREATE INDEX IF NOT EXISTS words_due ON words(due_at);
CREATE TABLE IF NOT EXISTS study_sessions (
 id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), deck_id INTEGER REFERENCES decks(id),
 kind TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active', round_number INTEGER NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX IF NOT EXISTS active_study ON study_sessions(user_id) WHERE status='active';
CREATE TABLE IF NOT EXISTS study_items (
 id INTEGER PRIMARY KEY, session_id INTEGER NOT NULL REFERENCES study_sessions(id),
 word_id INTEGER NOT NULL REFERENCES words(id), round_number INTEGER NOT NULL,
 position INTEGER NOT NULL, hint_used INTEGER NOT NULL DEFAULT 0,
 UNIQUE(session_id,round_number,position)
);
CREATE TABLE IF NOT EXISTS attempts (
 id INTEGER PRIMARY KEY, item_id INTEGER NOT NULL UNIQUE REFERENCES study_items(id),
 answer TEXT NOT NULL, correct INTEGER NOT NULL, created_at REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS dictionary_cache (
 word TEXT PRIMARY KEY, payload TEXT NOT NULL, fetched_at REAL NOT NULL
);
PRAGMA user_version=1;
'''

SCHEMA_V2 = BASE_SCHEMA + '''
ALTER TABLE study_items ADD COLUMN practice_pending INTEGER NOT NULL DEFAULT 0;
PRAGMA user_version=2;
'''

ACTIVE_INDEXES = '''
DROP INDEX active_study;
CREATE UNIQUE INDEX active_study ON study_sessions(user_id,deck_id) WHERE status='active' AND deck_id IS NOT NULL;
CREATE UNIQUE INDEX active_study_legacy ON study_sessions(user_id) WHERE status='active' AND deck_id IS NULL;
PRAGMA user_version=3;
'''
SCHEMA_V3 = SCHEMA_V2 + ACTIVE_INDEXES
TIME_SCHEDULING = '''
ALTER TABLE words ADD COLUMN memory_interval REAL NOT NULL DEFAULT 0 CHECK(memory_interval>=0);
ALTER TABLE words ADD COLUMN last_seen_at REAL;
ALTER TABLE words ADD COLUMN last_success_at REAL;
ALTER TABLE study_sessions ADD COLUMN scope_deck_ids TEXT NOT NULL DEFAULT '[]';
ALTER TABLE attempts ADD COLUMN effort TEXT NOT NULL DEFAULT 'normal' CHECK(effort IN ('normal','hard'));
ALTER TABLE attempts ADD COLUMN delayed_recall INTEGER NOT NULL DEFAULT 0 CHECK(delayed_recall IN (0,1));
ALTER TABLE attempts ADD COLUMN needs_retry INTEGER NOT NULL DEFAULT 0 CHECK(needs_retry IN (0,1));
UPDATE attempts SET needs_retry=1 WHERE correct=0;
UPDATE words SET last_seen_at=(SELECT max(a.created_at) FROM attempts a JOIN study_items i ON i.id=a.item_id WHERE i.word_id=words.id),
 last_success_at=(SELECT max(a.created_at) FROM attempts a JOIN study_items i ON i.id=a.item_id WHERE i.word_id=words.id AND a.correct=1);
UPDATE words SET memory_interval=CASE stage WHEN 0 THEN 600 WHEN 1 THEN 86400 WHEN 2 THEN 259200 WHEN 3 THEN 604800 WHEN 4 THEN 1209600 WHEN 5 THEN 2592000 ELSE 0 END;
UPDATE study_sessions SET scope_deck_ids=json_array(deck_id) WHERE deck_id IS NOT NULL;
UPDATE study_sessions SET scope_deck_ids=coalesce((SELECT json_group_array(deck_id) FROM
 (SELECT DISTINCT w.deck_id FROM study_items i JOIN words w ON w.id=i.word_id WHERE i.session_id=study_sessions.id)), '[]') WHERE deck_id IS NULL;
PRAGMA user_version=4;
'''
SCHEMA_V4 = SCHEMA_V3 + TIME_SCHEDULING
FSRS_SCHEDULING = '''
ALTER TABLE words ADD COLUMN fsrs_card TEXT;
PRAGMA user_version=5;
'''
SCHEMA_V5 = SCHEMA_V4 + FSRS_SCHEDULING
REWARDS_SCHEMA = '''
ALTER TABLE study_sessions ADD COLUMN reward_run_id TEXT;
ALTER TABLE study_sessions ADD COLUMN reward_generation INTEGER;
CREATE UNIQUE INDEX IF NOT EXISTS study_sessions_reward_run ON study_sessions(reward_run_id) WHERE reward_run_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS reward_config (
 id INTEGER PRIMARY KEY CHECK(id=1),
 enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
 generation INTEGER NOT NULL DEFAULT 0 CHECK(generation>=0),
 round1_points INTEGER NOT NULL DEFAULT 3 CHECK(round1_points BETWEEN 0 AND 100),
 round2_points INTEGER NOT NULL DEFAULT 2 CHECK(round2_points BETWEEN 0 AND 100),
 round3_points INTEGER NOT NULL DEFAULT 1 CHECK(round3_points BETWEEN 0 AND 100),
 combo5_bonus INTEGER NOT NULL DEFAULT 2 CHECK(combo5_bonus BETWEEN 0 AND 100),
 combo10_bonus INTEGER NOT NULL DEFAULT 4 CHECK(combo10_bonus BETWEEN 0 AND 100),
 combo15_bonus INTEGER NOT NULL DEFAULT 6 CHECK(combo15_bonus BETWEEN 0 AND 100),
 daily_cap INTEGER NOT NULL DEFAULT 120 CHECK(daily_cap BETWEEN 0 AND 10000),
 updated_at REAL NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO reward_config(id) VALUES(1);
CREATE TABLE IF NOT EXISTS reward_settlements (
 id INTEGER PRIMARY KEY,
 user_id INTEGER NOT NULL REFERENCES users(id),
 reward_run_id TEXT NOT NULL,
 round_number INTEGER NOT NULL CHECK(round_number>=1),
 correct_count INTEGER NOT NULL CHECK(correct_count>=0),
 best_combo INTEGER NOT NULL CHECK(best_combo>=0),
 unit_points INTEGER NOT NULL CHECK(unit_points>=0),
 base_points INTEGER NOT NULL CHECK(base_points>=0),
 combo_bonus INTEGER NOT NULL CHECK(combo_bonus>=0),
 raw_points INTEGER NOT NULL CHECK(raw_points>=0),
 daily_cap INTEGER NOT NULL CHECK(daily_cap>=0),
 earned_before INTEGER NOT NULL CHECK(earned_before>=0),
 earned INTEGER NOT NULL CHECK(earned>=0),
 capped INTEGER NOT NULL CHECK(capped IN (0,1)),
 local_day TEXT NOT NULL,
 settled_at REAL NOT NULL,
 UNIQUE(reward_run_id, round_number)
);
CREATE INDEX IF NOT EXISTS reward_settlements_user ON reward_settlements(user_id, settled_at);
CREATE TABLE IF NOT EXISTS reward_ledger (
 id INTEGER PRIMARY KEY,
 user_id INTEGER NOT NULL REFERENCES users(id),
 kind TEXT NOT NULL CHECK(kind IN ('round_reward', 'redeem')),
 delta INTEGER NOT NULL CHECK((kind='round_reward' AND delta>=0) OR (kind='redeem' AND delta<=0)),
 ref_id TEXT NOT NULL,
 note TEXT NOT NULL DEFAULT '',
 created_at REAL NOT NULL,
 UNIQUE(user_id, kind, ref_id)
);
CREATE INDEX IF NOT EXISTS reward_ledger_user_id ON reward_ledger(user_id, id DESC);
CREATE INDEX IF NOT EXISTS reward_ledger_user_kind_time ON reward_ledger(user_id, kind, created_at);
CREATE TABLE IF NOT EXISTS reward_catalog (
 id TEXT PRIMARY KEY,
 category TEXT NOT NULL CHECK(category IN ('title', 'study_theme', 'character_skin')),
 name TEXT NOT NULL,
 price INTEGER NOT NULL CHECK(price BETWEEN 0 AND 100000),
 enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)),
 is_custom INTEGER NOT NULL DEFAULT 0 CHECK(is_custom IN (0,1)),
 sort_order INTEGER NOT NULL DEFAULT 0,
 created_at REAL NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO reward_catalog(id,category,name,price,enabled,is_custom,sort_order,created_at) VALUES
 ('title-explorer','title','单词探险家',60,1,0,10,0),
 ('title-spelling-master','title','拼写大师',150,1,0,20,0),
 ('bow-tea-party','study_theme','蝴蝶结茶会',80,1,0,10,0),
 ('rainbow-meadow','study_theme','彩虹牧场',100,1,0,20,0),
 ('muddy-boots','study_theme','泥巴雨靴',100,1,0,30,0),
 ('pixel-arena','study_theme','像素训练场',120,1,0,40,0),
 ('island-ops','study_theme','海岛行动',120,1,0,50,0),
 ('star-scouts','study_theme','星际侦察队',150,1,0,60,0),
 ('rainy-postman','character_skin','雨天邮差',60,1,0,10,0),
 ('star-navigator','character_skin','星空领航员',100,1,0,20,0);
CREATE TABLE IF NOT EXISTS reward_ownership (
 id INTEGER PRIMARY KEY,
 user_id INTEGER NOT NULL REFERENCES users(id),
 item_id TEXT NOT NULL REFERENCES reward_catalog(id),
 paid_price INTEGER NOT NULL CHECK(paid_price>=0),
 acquired_at REAL NOT NULL,
 UNIQUE(user_id, item_id)
);
CREATE INDEX IF NOT EXISTS reward_ownership_user ON reward_ownership(user_id);
CREATE TABLE IF NOT EXISTS reward_loadout (
 user_id INTEGER PRIMARY KEY REFERENCES users(id),
 base_avatar TEXT NOT NULL DEFAULT 'neutral' CHECK(base_avatar IN ('boy', 'girl', 'neutral')),
 title_id TEXT REFERENCES reward_catalog(id),
 study_theme_id TEXT REFERENCES reward_catalog(id),
 character_skin_id TEXT REFERENCES reward_catalog(id),
 updated_at REAL NOT NULL DEFAULT 0
);
PRAGMA user_version=6;
'''
SCHEMA = SCHEMA_V5 + REWARDS_SCHEMA


def migrate(db: sqlite3.Connection) -> None:
    if db.execute('PRAGMA user_version').fetchone()[0] == 1:
        db.execute('ALTER TABLE study_items ADD COLUMN practice_pending INTEGER NOT NULL DEFAULT 0')
        db.execute('PRAGMA user_version=2')
    if db.execute('PRAGMA user_version').fetchone()[0] == 2:
        for statement in ACTIVE_INDEXES.split(';'):
            if statement.strip():
                db.execute(statement)
    if db.execute('PRAGMA user_version').fetchone()[0] == 3:
        for statement in TIME_SCHEDULING.split(';'):
            if statement.strip():
                db.execute(statement)
    if db.execute('PRAGMA user_version').fetchone()[0] == 4:
        for statement in FSRS_SCHEDULING.split(';'):
            if statement.strip():
                db.execute(statement)
    if db.execute('PRAGMA user_version').fetchone()[0] == 5:
        for statement in REWARDS_SCHEMA.split(';'):
            if statement.strip():
                db.execute(statement)


@contextmanager
def connect():
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(DB_PATH, timeout=10)
    db.row_factory = sqlite3.Row
    db.execute('PRAGMA foreign_keys=ON')
    try:
        yield db
        db.commit()
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()


def initialize():
    with connect() as db:
        db.execute('PRAGMA journal_mode=WAL')
        version = db.execute('PRAGMA user_version').fetchone()[0]
        if version == 0:
            db.executescript(SCHEMA)
        elif version in (1, 2, 3, 4, 5):
            db.execute('BEGIN IMMEDIATE')
            migrate(db)
        elif version != 6:
            raise ValueError('不支持的数据库版本')
