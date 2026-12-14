"""钻石奖励、连击计算、装扮兑换与家长配置。"""
import secrets
import sqlite3
import time
import unicodedata
import uuid
from datetime import datetime, timedelta
from typing import Literal

from fastapi import Depends, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field

from .db import connect

BASE_AVATARS = ('boy', 'girl', 'neutral')
COMBO_MILESTONES = (5, 10, 15)
SLOT_CATEGORIES = {
    'title_id': 'title',
    'study_theme_id': 'study_theme',
    'character_skin_id': 'character_skin',
}


class InputModel(BaseModel):
    model_config = ConfigDict(strict=True, extra='forbid')


class RedeemRequest(InputModel):
    item_id: str = Field(min_length=1, max_length=64)
    expected_price: int = Field(ge=0, le=100000)


class LoadoutPatch(InputModel):
    base_avatar: Literal['boy', 'girl', 'neutral'] | None = None
    title_id: str | None = Field(default=None, min_length=1, max_length=64)
    study_theme_id: str | None = Field(default=None, min_length=1, max_length=64)
    character_skin_id: str | None = Field(default=None, min_length=1, max_length=64)


class ConfigUpdate(InputModel):
    enabled: bool
    round1_points: int = Field(ge=0, le=100)
    round2_points: int = Field(ge=0, le=100)
    round3_points: int = Field(ge=0, le=100)
    combo5_bonus: int = Field(ge=0, le=100)
    combo10_bonus: int = Field(ge=0, le=100)
    combo15_bonus: int = Field(ge=0, le=100)
    daily_cap: int = Field(ge=0, le=10000)


class CustomTitleCreate(InputModel):
    name: str = Field(min_length=1, max_length=64)
    price: int = Field(ge=0, le=100000)
    enabled: bool = True


class CatalogPatch(InputModel):
    name: str | None = Field(default=None, min_length=1, max_length=64)
    price: int | None = Field(default=None, ge=0, le=100000)
    enabled: bool | None = None


def local_day_bounds(ts: float) -> tuple[str, float, float]:
    """Return (YYYY-MM-DD, day_start_utc_epoch, day_end_utc_epoch) in server local timezone."""
    local_dt = datetime.fromtimestamp(ts).astimezone()
    day = local_dt.date()
    next_day = day + timedelta(days=1)
    day_start = datetime(day.year, day.month, day.day).astimezone()
    day_end = datetime(next_day.year, next_day.month, next_day.day).astimezone()
    return day.isoformat(), day_start.timestamp(), day_end.timestamp()


def get_config(db: sqlite3.Connection) -> sqlite3.Row:
    row = db.execute('SELECT * FROM reward_config WHERE id=1').fetchone()
    if row is None:
        db.execute('INSERT OR IGNORE INTO reward_config(id) VALUES(1)')
        row = db.execute('SELECT * FROM reward_config WHERE id=1').fetchone()
    return row


def public_config(row: sqlite3.Row, include_admin: bool = False) -> dict:
    data = {
        'enabled': bool(row['enabled']),
        'round1_points': row['round1_points'],
        'round2_points': row['round2_points'],
        'round3_points': row['round3_points'],
        'combo5_bonus': row['combo5_bonus'],
        'combo10_bonus': row['combo10_bonus'],
        'combo15_bonus': row['combo15_bonus'],
        'daily_cap': row['daily_cap'],
    }
    if include_admin:
        data['generation'] = row['generation']
        data['updated_at'] = row['updated_at']
    return data


def new_session_reward_fields(db: sqlite3.Connection) -> tuple[str | None, int | None]:
    config = get_config(db)
    if not config['enabled']:
        return None, None
    return str(uuid.uuid4()), int(config['generation'])


def round_combo_stats(db: sqlite3.Connection, session_id: int, round_number: int) -> tuple[int, int, int]:
    """Compute (current_combo, best_combo, correct_count) from persisted first attempts ordered by item position."""
    rows = db.execute(
        '''SELECT a.correct FROM study_items i
           JOIN attempts a ON a.item_id=i.id
           WHERE i.session_id=? AND i.round_number=?
           ORDER BY i.position''',
        (session_id, round_number),
    ).fetchall()
    combo = 0
    best = 0
    correct_count = 0
    for row in rows:
        if row['correct']:
            combo += 1
            correct_count += 1
            if combo > best:
                best = combo
        else:
            combo = 0
    return combo, best, correct_count


def rewards_eligible(db: sqlite3.Connection, session: sqlite3.Row) -> bool:
    if not session['reward_run_id'] or session['reward_generation'] is None:
        return False
    config = get_config(db)
    return bool(config['enabled']) and int(session['reward_generation']) == int(config['generation'])


def user_balance(db: sqlite3.Connection, user_id: int) -> int:
    return int(db.execute('SELECT coalesce(sum(delta),0) FROM reward_ledger WHERE user_id=?', (user_id,)).fetchone()[0])


def user_earned_today(db: sqlite3.Connection, user_id: int, now: float) -> tuple[str, int]:
    local_day, start_ts, end_ts = local_day_bounds(now)
    earned = int(db.execute(
        '''SELECT coalesce(sum(delta),0) FROM reward_ledger
           WHERE user_id=? AND kind='round_reward' AND created_at>=? AND created_at<?''',
        (user_id, start_ts, end_ts),
    ).fetchone()[0])
    return local_day, earned


def settle_round(db: sqlite3.Connection, session: sqlite3.Row, now: float) -> dict | None:
    """Idempotently settle round reward inside the caller's write transaction."""
    if not rewards_eligible(db, session):
        return None
    run_id = session['reward_run_id']
    round_number = int(session['round_number'])
    existing = db.execute(
        'SELECT * FROM reward_settlements WHERE reward_run_id=? AND round_number=?',
        (run_id, round_number),
    ).fetchone()
    if existing:
        return format_settlement(existing)

    config = get_config(db)
    _, best_combo, correct_count = round_combo_stats(db, int(session['id']), round_number)
    points_by_round = (config['round1_points'], config['round2_points'], config['round3_points'])
    unit_points = int(points_by_round[min(round_number, 3) - 1])
    base_points = correct_count * unit_points
    combo_bonus = 0
    if best_combo >= 5:
        combo_bonus += int(config['combo5_bonus'])
    if best_combo >= 10:
        combo_bonus += int(config['combo10_bonus'])
    if best_combo >= 15:
        combo_bonus += int(config['combo15_bonus'])
    raw_points = base_points + combo_bonus

    daily_cap = int(config['daily_cap'])
    local_day, earned_before = user_earned_today(db, int(session['user_id']), now)
    remaining_cap = max(0, daily_cap - earned_before)
    earned = min(raw_points, remaining_cap)
    capped = int(earned < raw_points)

    db.execute(
        '''INSERT INTO reward_settlements(
            user_id, reward_run_id, round_number, correct_count, best_combo,
            unit_points, base_points, combo_bonus, raw_points, daily_cap,
            earned_before, earned, capped, local_day, settled_at
           ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)''',
        (
            int(session['user_id']), run_id, round_number, correct_count, best_combo,
            unit_points, base_points, combo_bonus, raw_points, daily_cap,
            earned_before, earned, capped, local_day, now,
        ),
    )
    if earned > 0:
        db.execute(
            '''INSERT INTO reward_ledger(user_id, kind, delta, ref_id, note, created_at)
               VALUES(?,'round_reward',?,?,?,?)''',
            (int(session['user_id']), earned, f'{run_id}:{round_number}', f'第 {round_number} 轮学习奖励', now),
        )
    row = db.execute(
        'SELECT * FROM reward_settlements WHERE reward_run_id=? AND round_number=?',
        (run_id, round_number),
    ).fetchone()
    return format_settlement(row)


def format_settlement(row: sqlite3.Row) -> dict:
    return {
        'settled': True,
        'correct_count': row['correct_count'],
        'best_combo': row['best_combo'],
        'unit_points': row['unit_points'],
        'base_points': row['base_points'],
        'combo_bonus': row['combo_bonus'],
        'raw_points': row['raw_points'],
        'daily_cap': row['daily_cap'],
        'earned_before': row['earned_before'],
        'earned': row['earned'],
        'capped': bool(row['capped']),
        'local_day': row['local_day'],
        'settled_at': row['settled_at'],
    }


def get_round_reward(db: sqlite3.Connection, session: sqlite3.Row, round_number: int) -> dict | None:
    if not session['reward_run_id']:
        return None
    row = db.execute(
        'SELECT * FROM reward_settlements WHERE reward_run_id=? AND round_number=?',
        (session['reward_run_id'], round_number),
    ).fetchone()
    return format_settlement(row) if row else None


def get_loadout(db: sqlite3.Connection, user_id: int) -> dict:
    row = db.execute('SELECT * FROM reward_loadout WHERE user_id=?', (user_id,)).fetchone()
    if not row:
        return {
            'base_avatar': 'neutral',
            'title_id': None,
            'study_theme_id': None,
            'character_skin_id': None,
        }
    return {
        'base_avatar': row['base_avatar'],
        'title_id': row['title_id'],
        'study_theme_id': row['study_theme_id'],
        'character_skin_id': row['character_skin_id'],
    }


def ledger_page(db: sqlite3.Connection, user_id: int, cursor: int | None, limit: int) -> tuple[list[dict], int | None]:
    if cursor is not None:
        rows = db.execute(
            '''SELECT id, kind, delta, ref_id, note, created_at FROM reward_ledger
               WHERE user_id=? AND id<? ORDER BY id DESC LIMIT ?''',
            (user_id, cursor, limit + 1),
        ).fetchall()
    else:
        rows = db.execute(
            '''SELECT id, kind, delta, ref_id, note, created_at FROM reward_ledger
               WHERE user_id=? ORDER BY id DESC LIMIT ?''',
            (user_id, limit + 1),
        ).fetchall()
    has_more = len(rows) > limit
    items = [dict(row) for row in rows[:limit]]
    next_cursor = items[-1]['id'] if has_more and items else None
    return items, next_cursor


def clean_title_name(raw: str) -> str:
    value = unicodedata.normalize('NFC', raw).strip()
    if any(ord(ch) < 32 or ord(ch) == 127 for ch in value):
        raise HTTPException(422, '称号不能包含换行或控制字符')
    if not 1 <= len(value) <= 24:
        raise HTTPException(422, '称号长度需为 1 到 24 个字符')
    return value


def format_admin_item(row: sqlite3.Row, owner_count: int) -> dict:
    return {
        'id': row['id'],
        'category': row['category'],
        'name': row['name'],
        'price': row['price'],
        'enabled': bool(row['enabled']),
        'is_custom': bool(row['is_custom']),
        'sort_order': row['sort_order'],
        'owner_count': owner_count,
    }


def redeem_item(db: sqlite3.Connection, user_id: int, item_id: str, expected_price: int, now: float) -> dict:
    config = get_config(db)
    if not config['enabled']:
        raise HTTPException(409, '奖励功能已关闭，暂不能兑换新装扮')
    item = db.execute('SELECT * FROM reward_catalog WHERE id=?', (item_id,)).fetchone()
    if not item:
        raise HTTPException(404, '商品不存在')
    owned = db.execute(
        'SELECT 1 FROM reward_ownership WHERE user_id=? AND item_id=?',
        (user_id, item_id),
    ).fetchone()
    if owned:
        return {
            'ok': True,
            'already_owned': True,
            'charged': 0,
            'balance': user_balance(db, user_id),
            'item_id': item_id,
        }
    if not item['enabled']:
        raise HTTPException(409, '该商品已下架，暂不可兑换')
    current_price = int(item['price'])
    if current_price != expected_price:
        raise HTTPException(
            409,
            {
                'code': 'price_changed',
                'msg': f'商品价格已更新为 {current_price} 钻，请重新确认',
                'current_price': current_price,
            },
        )
    balance = user_balance(db, user_id)
    if balance < current_price:
        raise HTTPException(409, '钻石余额不足')
    db.execute(
        'INSERT INTO reward_ownership(user_id, item_id, paid_price, acquired_at) VALUES(?,?,?,?)',
        (user_id, item_id, current_price, now),
    )
    db.execute(
        '''INSERT INTO reward_ledger(user_id, kind, delta, ref_id, note, created_at)
           VALUES(?,'redeem',?,?,?,?)''',
        (user_id, -current_price, item_id, f'兑换：{item["name"]}', now),
    )
    return {
        'ok': True,
        'already_owned': False,
        'charged': current_price,
        'balance': balance - current_price,
        'item_id': item_id,
    }


def register(app, user, parent):
    @app.get('/api/rewards')
    def rewards_overview(account=Depends(user)):
        now = time.time()
        with connect() as db:
            config = get_config(db)
            balance = user_balance(db, account['id'])
            local_day, earned_today = user_earned_today(db, account['id'], now)
            owned_ids = [
                row[0] for row in db.execute(
                    'SELECT item_id FROM reward_ownership WHERE user_id=? ORDER BY acquired_at, item_id',
                    (account['id'],),
                )
            ]
            owned_set = set(owned_ids)
            catalog = []
            for row in db.execute('SELECT * FROM reward_catalog ORDER BY category, sort_order, id'):
                is_owned = row['id'] in owned_set
                if row['enabled'] or is_owned:
                    catalog.append({
                        'id': row['id'],
                        'category': row['category'],
                        'name': row['name'],
                        'price': row['price'],
                        'enabled': bool(row['enabled']),
                        'is_custom': bool(row['is_custom']),
                        'sort_order': row['sort_order'],
                        'owned': is_owned,
                    })
            loadout = get_loadout(db, account['id'])
        return {
            'enabled': bool(config['enabled']),
            'balance': balance,
            'earned_today': earned_today,
            'daily_cap': int(config['daily_cap']),
            'local_day': local_day,
            'base_avatars': list(BASE_AVATARS),
            'config': public_config(config),
            'catalog': catalog,
            'owned_ids': owned_ids,
            'loadout': loadout,
        }

    @app.get('/api/rewards/ledger')
    def rewards_ledger(
        cursor: int | None = Query(default=None, gt=0),
        limit: int = Query(default=20, ge=1, le=100),
        account=Depends(user),
    ):
        with connect() as db:
            balance = user_balance(db, account['id'])
            items, next_cursor = ledger_page(db, account['id'], cursor, limit)
        return {'balance': balance, 'items': items, 'next_cursor': next_cursor}

    @app.post('/api/rewards/redeem')
    def rewards_redeem(data: RedeemRequest, account=Depends(user)):
        now = time.time()
        with connect() as db:
            db.execute('BEGIN IMMEDIATE')
            return redeem_item(db, account['id'], data.item_id, data.expected_price, now)

    @app.patch('/api/rewards/loadout')
    def rewards_loadout(data: LoadoutPatch, account=Depends(user)):
        fields = data.model_dump(exclude_unset=True)
        if not fields:
            raise HTTPException(422, '请提供要更新的装扮字段')
        if 'base_avatar' in fields and fields['base_avatar'] is None:
            raise HTTPException(422, '基础形象不能为空')
        now = time.time()
        with connect() as db:
            db.execute('BEGIN IMMEDIATE')
            current = get_loadout(db, account['id'])
            for slot, expected_category in SLOT_CATEGORIES.items():
                if slot not in fields:
                    continue
                item_id = fields[slot]
                if item_id is None:
                    current[slot] = None
                    continue
                item = db.execute('SELECT id, category FROM reward_catalog WHERE id=?', (item_id,)).fetchone()
                if not item:
                    raise HTTPException(404, '装扮不存在')
                if item['category'] != expected_category:
                    raise HTTPException(422, '装扮类型与槽位不匹配')
                owned = db.execute(
                    'SELECT 1 FROM reward_ownership WHERE user_id=? AND item_id=?',
                    (account['id'], item_id),
                ).fetchone()
                if not owned:
                    raise HTTPException(403, '尚未拥有该装扮，无法穿戴')
                current[slot] = item_id
            if 'base_avatar' in fields:
                current['base_avatar'] = fields['base_avatar']
            db.execute(
                '''INSERT INTO reward_loadout(user_id, base_avatar, title_id, study_theme_id, character_skin_id, updated_at)
                   VALUES(?,?,?,?,?,?)
                   ON CONFLICT(user_id) DO UPDATE SET
                     base_avatar=excluded.base_avatar,
                     title_id=excluded.title_id,
                     study_theme_id=excluded.study_theme_id,
                     character_skin_id=excluded.character_skin_id,
                     updated_at=excluded.updated_at''',
                (
                    account['id'],
                    current['base_avatar'],
                    current['title_id'],
                    current['study_theme_id'],
                    current['character_skin_id'],
                    now,
                ),
            )
            return current

    @app.get('/api/admin/rewards')
    def admin_rewards_overview(account=Depends(parent)):
        now = time.time()
        local_day, start_ts, end_ts = local_day_bounds(now)
        with connect() as db:
            config = get_config(db)
            owner_counts = {
                row['item_id']: row['cnt']
                for row in db.execute('SELECT item_id, count(*) cnt FROM reward_ownership GROUP BY item_id')
            }
            catalog = [
                format_admin_item(row, owner_counts.get(row['id'], 0))
                for row in db.execute('SELECT * FROM reward_catalog ORDER BY category, sort_order, id')
            ]
            balances = {
                row['user_id']: int(row['bal'])
                for row in db.execute('SELECT user_id, coalesce(sum(delta),0) bal FROM reward_ledger GROUP BY user_id')
            }
            today_earned = {
                row['user_id']: int(row['earned'])
                for row in db.execute(
                    '''SELECT user_id, coalesce(sum(delta),0) earned FROM reward_ledger
                       WHERE kind='round_reward' AND created_at>=? AND created_at<? GROUP BY user_id''',
                    (start_ts, end_ts),
                )
            }
            owned_counts = {
                row['user_id']: int(row['cnt'])
                for row in db.execute('SELECT user_id, count(*) cnt FROM reward_ownership GROUP BY user_id')
            }
            children = []
            for child in db.execute("SELECT id, username, is_active FROM users WHERE role='child' ORDER BY id"):
                cid = child['id']
                children.append({
                    'id': cid,
                    'username': child['username'],
                    'is_active': bool(child['is_active']),
                    'balance': balances.get(cid, 0),
                    'earned_today': today_earned.get(cid, 0),
                    'owned_count': owned_counts.get(cid, 0),
                    'loadout': get_loadout(db, cid),
                })
        return {
            'config': public_config(config, include_admin=True),
            'catalog': catalog,
            'children': children,
            'local_day': local_day,
        }

    @app.put('/api/admin/rewards/config')
    def admin_rewards_config(data: ConfigUpdate, account=Depends(parent)):
        now = time.time()
        with connect() as db:
            db.execute('BEGIN IMMEDIATE')
            current = get_config(db)
            generation = int(current['generation'])
            if not current['enabled'] and data.enabled:
                generation += 1
            db.execute(
                '''UPDATE reward_config SET
                    enabled=?, generation=?,
                    round1_points=?, round2_points=?, round3_points=?,
                    combo5_bonus=?, combo10_bonus=?, combo15_bonus=?,
                    daily_cap=?, updated_at=?
                   WHERE id=1''',
                (
                    int(data.enabled), generation,
                    data.round1_points, data.round2_points, data.round3_points,
                    data.combo5_bonus, data.combo10_bonus, data.combo15_bonus,
                    data.daily_cap, now,
                ),
            )
            updated = get_config(db)
            return public_config(updated, include_admin=True)

    @app.post('/api/admin/rewards/titles')
    def admin_create_title(data: CustomTitleCreate, account=Depends(parent)):
        name = clean_title_name(data.name)
        now = time.time()
        with connect() as db:
            db.execute('BEGIN IMMEDIATE')
            item_id = f'custom-title-{secrets.token_hex(6)}'
            max_order = db.execute(
                "SELECT coalesce(max(sort_order), 90) FROM reward_catalog WHERE category='title'"
            ).fetchone()[0]
            sort_order = max(100, int(max_order) + 10)
            db.execute(
                '''INSERT INTO reward_catalog(id, category, name, price, enabled, is_custom, sort_order, created_at)
                   VALUES(?,'title',?,?,?,1,?,?)''',
                (item_id, name, data.price, int(data.enabled), sort_order, now),
            )
            row = db.execute('SELECT * FROM reward_catalog WHERE id=?', (item_id,)).fetchone()
            return format_admin_item(row, 0)

    @app.patch('/api/admin/rewards/catalog/{item_id}')
    def admin_patch_catalog(item_id: str, data: CatalogPatch, account=Depends(parent)):
        fields = data.model_dump(exclude_unset=True)
        if not fields or any(value is None for value in fields.values()):
            raise HTTPException(422, '请提供要修改的字段，不允许 null')
        with connect() as db:
            db.execute('BEGIN IMMEDIATE')
            item = db.execute('SELECT * FROM reward_catalog WHERE id=?', (item_id,)).fetchone()
            if not item:
                raise HTTPException(404, '商品不存在')
            updates = {}
            if 'name' in fields:
                if item['category'] != 'title':
                    raise HTTPException(422, '仅称号支持修改名称')
                updates['name'] = clean_title_name(fields['name'])
            if 'price' in fields:
                updates['price'] = fields['price']
            if 'enabled' in fields:
                updates['enabled'] = int(fields['enabled'])
            db.execute(
                'UPDATE reward_catalog SET ' + ','.join(f'{k}=?' for k in updates) + ' WHERE id=?',
                (*updates.values(), item_id),
            )
            updated = db.execute('SELECT * FROM reward_catalog WHERE id=?', (item_id,)).fetchone()
            owner_count = int(db.execute(
                'SELECT count(*) FROM reward_ownership WHERE item_id=?', (item_id,)
            ).fetchone()[0])
            return format_admin_item(updated, owner_count)

    @app.get('/api/admin/rewards/users/{uid}/ledger')
    def admin_user_ledger(
        uid: int,
        cursor: int | None = Query(default=None, gt=0),
        limit: int = Query(default=20, ge=1, le=100),
        account=Depends(parent),
    ):
        now = time.time()
        with connect() as db:
            child = db.execute(
                "SELECT id, username, is_active FROM users WHERE id=? AND role='child'",
                (uid,),
            ).fetchone()
            if not child:
                raise HTTPException(404, '孩子账户不存在')
            balance = user_balance(db, uid)
            _, earned_today = user_earned_today(db, uid, now)
            items, next_cursor = ledger_page(db, uid, cursor, limit)
        return {
            'user': {
                'id': child['id'],
                'username': child['username'],
                'is_active': bool(child['is_active']),
            },
            'balance': balance,
            'earned_today': earned_today,
            'items': items,
            'next_cursor': next_cursor,
        }
