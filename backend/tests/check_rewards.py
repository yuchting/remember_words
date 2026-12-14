"""钻石奖励、连击、兑换、穿戴与家长后台测试；仅使用临时库。"""
import os
import sqlite3
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from unittest.mock import patch

from fastapi import HTTPException

from backend.tests import check_core as core
from backend.app import db as database
from backend.app.rewards import redeem_item, settle_round


class RewardsChecks(unittest.TestCase):
    setUp = core.CoreChecks.setUp
    login = core.CoreChecks.login
    post = core.CoreChecks.post

    def put(self, path, data):
        return self.client.put(path, json=data, headers=self.headers)

    def patch_req(self, path, data):
        return self.client.patch(path, json=data, headers=self.headers)

    def enable_rewards(self, **overrides):
        self.login('parent')
        payload = {
            'enabled': True,
            'round1_points': 3,
            'round2_points': 2,
            'round3_points': 1,
            'combo5_bonus': 2,
            'combo10_bonus': 4,
            'combo15_bonus': 6,
            'daily_cap': 120,
            **overrides,
        }
        res = self.put('/api/admin/rewards/config', payload)
        self.assertEqual(res.status_code, 200, res.text)
        return res.json()

    def make_words_deck(self, count: int):
        items = [{'word': f'word{i:02d}', 'meaning': f'释义{i:02d}'} for i in range(count)]
        res = self.post('/api/decks/import', {'items': items})
        self.assertEqual(res.status_code, 200, res.text)
        return res.json()['id']

    def word_for_item(self, item_id: int) -> str:
        with database.connect() as db:
            return db.execute(
                'SELECT w.word FROM words w JOIN study_items i ON i.word_id=w.id WHERE i.id=?',
                (item_id,),
            ).fetchone()[0]

    def answer_next(self, sid: int, correct: bool = True, now: float | None = None, **extra):
        item = self.client.get(f'/api/study/{sid}/next').json()['item']
        word = self.word_for_item(item['id'])
        payload = {'answer': word if correct else 'wrong-answer', **extra}
        if now is not None:
            with patch('backend.app.main.time.time', return_value=now):
                res = self.post(f'/api/study/{sid}/items/{item["id"]}/answer', payload)
        else:
            res = self.post(f'/api/study/{sid}/items/{item["id"]}/answer', payload)
        self.assertEqual(res.status_code, 200, res.text)
        return item, word, res.json()

    def test_default_disabled_generations_and_session_eligibility(self):
        overview = self.client.get('/api/rewards').json()
        self.assertFalse(overview['enabled'])
        self.assertEqual(overview['balance'], 0)
        self.assertEqual(len(overview['catalog']), 10)
        self.assertEqual(overview['loadout'], {
            'base_avatar': 'neutral', 'title_id': None, 'study_theme_id': None, 'character_skin_id': None,
        })

        # Session started before enabling gets reward_run_id=NULL and never earns even after enabling.
        deck = self.make_words_deck(2)
        old_sid = self.post(f'/api/decks/{deck}/study').json()['id']
        cfg1 = self.enable_rewards()
        self.assertEqual(cfg1['generation'], 1)
        # Updating while still enabled does NOT bump generation.
        cfg1b = self.enable_rewards(round1_points=4)
        self.assertEqual(cfg1b['generation'], 1)

        self.login('alice')
        for _ in range(2):
            self.answer_next(old_sid, correct=True)
        report = self.client.get(f'/api/study/{old_sid}/rounds/1').json()
        self.assertIsNone(report['reward'])
        self.assertEqual(self.client.get('/api/rewards').json()['balance'], 0)

        # New session under generation 1; parent toggles off -> on -> generation becomes 2.
        deck2 = self.make_words_deck(2)
        gen1_sid = self.post(f'/api/decks/{deck2}/study').json()['id']
        self.enable_rewards(enabled=False)
        cfg2 = self.enable_rewards(enabled=True, round1_points=3)
        self.assertEqual(cfg2['generation'], 2)
        self.login('alice')
        for _ in range(2):
            self.answer_next(gen1_sid, correct=True)
        self.assertIsNone(self.client.get(f'/api/study/{gen1_sid}/rounds/1').json()['reward'])
        self.assertEqual(self.client.get('/api/rewards').json()['balance'], 0)

        # In-flight gen-2 session blocked immediately when parent disables before round finishes.
        deck3 = self.make_words_deck(2)
        gen2_sid = self.post(f'/api/decks/{deck3}/study').json()['id']
        self.answer_next(gen2_sid, correct=True)
        self.enable_rewards(enabled=False)
        self.login('alice')
        self.answer_next(gen2_sid, correct=True)
        self.assertIsNone(self.client.get(f'/api/study/{gen2_sid}/rounds/1').json()['reward'])
        self.assertEqual(self.client.get('/api/rewards').json()['balance'], 0)

    def test_combo_milestones_replay_break_practice_hard_and_round_decay(self):
        self.enable_rewards()
        self.login('alice')
        deck = self.make_words_deck(16)
        sid = self.post(f'/api/decks/{deck}/study').json()['id']

        milestones = []
        last_item = None
        last_word = None
        for idx in range(16):
            # Verify /next returns current persisted combo before answering.
            next_item = self.client.get(f'/api/study/{sid}/next').json()['item']
            self.assertEqual(next_item['combo'], idx)
            # Mark one item as hard effort; still counts as independent correct!
            extra = {'effort': 'hard'} if idx == 7 else {}
            item, word, ans = self.answer_next(sid, correct=True, **extra)
            self.assertEqual(ans['combo'], idx + 1)
            if ans['combo_milestone'] is not None:
                milestones.append((idx + 1, ans['combo_milestone']))
            if idx == 4:
                # Replaying the 5-combo item must NOT re-trigger combo_milestone.
                replay = self.post(f'/api/study/{sid}/items/{item["id"]}/answer', {'answer': word}).json()
                self.assertEqual(replay['combo'], 5)
                self.assertIsNone(replay['combo_milestone'])
            last_item, last_word = item, word

        self.assertEqual(milestones, [(5, 5), (10, 10), (15, 15)])
        # Replaying last item after round finished must not replay milestone or double settle.
        replay_last = self.post(f'/api/study/{sid}/items/{last_item["id"]}/answer', {'answer': last_word}).json()
        self.assertIsNone(replay_last['combo_milestone'])

        r1 = self.client.get(f'/api/study/{sid}/rounds/1').json()['reward']
        self.assertEqual(r1['correct_count'], 16)
        self.assertEqual(r1['best_combo'], 16)
        self.assertEqual(r1['unit_points'], 3)
        self.assertEqual(r1['base_points'], 48)
        self.assertEqual(r1['combo_bonus'], 12)  # 2 + 4 + 6
        self.assertEqual(r1['earned'], 60)
        self.assertFalse(r1['capped'])

        # Round 2 has the 1 'hard' retry word; combo starts at 0, unit_points = 2.
        r2_next = self.client.get(f'/api/study/{sid}/next').json()['item']
        self.assertEqual((r2_next['round_number'], r2_next['combo']), (2, 0))
        self.answer_next(sid, correct=True)
        r2 = self.client.get(f'/api/study/{sid}/rounds/2').json()['reward']
        self.assertEqual((r2['unit_points'], r2['base_points'], r2['combo_bonus'], r2['earned']), (2, 2, 0, 2))
        self.assertEqual(self.client.get('/api/rewards').json()['balance'], 62)

        # Second deck: test break after 5, practice on last item, second 5-combo feedback without double bonus,
        # and rounds 3 & 4 decay to 1 point each.
        deck2 = self.make_words_deck(12)
        sid2 = self.post(f'/api/decks/{deck2}/study').json()['id']
        for i in range(5):
            _, _, ans = self.answer_next(sid2, correct=True)
            self.assertEqual(ans['combo_milestone'], 5 if i == 4 else None)
        # 6th item: reveal + correct spelling -> NOT independent correct -> breaks combo!
        hint_item = self.client.get(f'/api/study/{sid2}/next').json()['item']
        shown = self.post(f'/api/study/{sid2}/items/{hint_item["id"]}/reveal').json()
        bad = self.post(f'/api/study/{sid2}/items/{hint_item["id"]}/answer', {'answer': shown['word']}).json()
        self.assertFalse(bad['correct'])
        self.assertEqual((bad['combo'], bad['combo_milestone']), (0, None))
        # Practice submit does not increment combo or trigger milestone.
        prac = self.post(f'/api/study/{sid2}/items/{hint_item["id"]}/answer', {'answer': shown['word'], 'practice': True}).json()
        self.assertEqual((prac['combo'], prac['combo_milestone']), (0, None))
        # Next 5 correct -> reaches 5 again -> milestone 5 fires again!
        for i in range(5):
            _, _, ans = self.answer_next(sid2, correct=True)
            self.assertEqual(ans['combo_milestone'], 5 if i == 4 else None)
        # Last (12th) item wrong -> round must NOT settle until practice finishes!
        last12, word12, ans12 = self.answer_next(sid2, correct=False)
        self.assertTrue(ans12['practice_pending'])
        self.assertFalse(ans12['round_finished'])
        self.assertEqual(self.client.get(f'/api/study/{sid2}/rounds/1').status_code, 409)
        self.assertEqual(self.client.get('/api/rewards').json()['balance'], 62)
        # Finish practice on 12th item -> now round 1 settles!
        done12 = self.post(f'/api/study/{sid2}/items/{last12["id"]}/answer', {'answer': word12, 'practice': True}).json()
        self.assertTrue(done12['round_finished'])
        self.assertEqual((done12['combo'], done12['combo_milestone']), (0, None))
        rep = self.client.get(f'/api/study/{sid2}/rounds/1').json()['reward']
        # 10 independent correct, best_combo=5 (reached twice, bonus only counted ONCE = +2).
        self.assertEqual((rep['correct_count'], rep['best_combo'], rep['base_points'], rep['combo_bonus'], rep['earned']),
                         (10, 5, 30, 2, 32))

        # Round 2: fail both so we reach Round 3, then fail 1 so we reach Round 4.
        for _ in range(2):
            it, w, _ = self.answer_next(sid2, correct=False)
            self.post(f'/api/study/{sid2}/items/{it["id"]}/answer', {'answer': w, 'practice': True})
        rep2 = self.client.get(f'/api/study/{sid2}/rounds/2').json()['reward']
        self.assertEqual((rep2['unit_points'], rep2['earned'], rep2['capped']), (2, 0, False))
        # Round 3: 1 right, 1 wrong -> unit_points=1, earned=1.
        self.answer_next(sid2, correct=True)
        it, w, _ = self.answer_next(sid2, correct=False)
        self.post(f'/api/study/{sid2}/items/{it["id"]}/answer', {'answer': w, 'practice': True})
        rep3 = self.client.get(f'/api/study/{sid2}/rounds/3').json()['reward']
        self.assertEqual((rep3['unit_points'], rep3['earned']), (1, 1))
        # Round 4: 1 right -> unit_points=1, earned=1.
        self.answer_next(sid2, correct=True)
        rep4 = self.client.get(f'/api/study/{sid2}/rounds/4').json()['reward']
        self.assertEqual((rep4['unit_points'], rep4['earned']), (1, 1))

    def test_local_timezone_daily_cap_immutability_and_spend_does_not_refill_cap(self):
        old_tz = os.environ.get('TZ')
        os.environ['TZ'] = 'Asia/Shanghai'
        time.tzset()
        def restore_tz():
            if old_tz is None:
                os.environ.pop('TZ', None)
            else:
                os.environ['TZ'] = old_tz
            time.tzset()
        self.addCleanup(restore_tz)

        self.enable_rewards()
        self.login('alice')
        with database.connect() as db:
            uid = db.execute("SELECT id FROM users WHERE username='alice'").fetchone()[0]
            # 2026-06-01 15:00:00 UTC == 2026-06-01 23:00:00 +08:00 (same local day)
            t_prior = datetime(2026, 6, 1, 15, 0, 0, tzinfo=timezone.utc).timestamp()
            db.execute("INSERT INTO reward_ledger(user_id,kind,delta,ref_id,note,created_at) VALUES(?,'round_reward',100,'pre:1','prior',?)",
                       (uid, t_prior))

        # 12 correct with best_combo=10 (break at 11th would be 11; let's do 10 correct, 1 wrong, 2 correct = 12 correct, best_combo=10)
        deck = self.make_words_deck(13)
        sid = self.post(f'/api/decks/{deck}/study').json()['id']
        t_2359 = datetime(2026, 6, 1, 15, 59, 0, tzinfo=timezone.utc).timestamp()
        for i in range(13):
            if i == 10:
                it, w, _ = self.answer_next(sid, correct=False, now=t_2359)
                with patch('backend.app.main.time.time', return_value=t_2359):
                    self.post(f'/api/study/{sid}/items/{it["id"]}/answer', {'answer': w, 'practice': True})
            else:
                self.answer_next(sid, correct=True, now=t_2359)

        rep = self.client.get(f'/api/study/{sid}/rounds/1').json()['reward']
        self.assertEqual(rep['local_day'], '2026-06-01')
        self.assertEqual((rep['correct_count'], rep['best_combo'], rep['base_points'], rep['combo_bonus'], rep['raw_points']),
                         (12, 10, 36, 6, 42))
        self.assertEqual((rep['daily_cap'], rep['earned_before'], rep['earned'], rep['capped']), (120, 100, 20, True))

        # Spending 60 diamonds on the same day must NOT restore daily cap!
        redeem = self.post('/api/rewards/redeem', {'item_id': 'title-explorer', 'expected_price': 60})
        self.assertEqual(redeem.status_code, 200, redeem.text)
        self.assertEqual(redeem.json()['balance'], 60)

        # Round 2 finishes at 23:59:30 local -> still capped (0 earned), settlement still recorded!
        t_235930 = datetime(2026, 6, 1, 15, 59, 30, tzinfo=timezone.utc).timestamp()
        self.answer_next(sid, correct=True, now=t_235930)
        rep2 = self.client.get(f'/api/study/{sid}/rounds/2').json()['reward']
        self.assertEqual((rep2['local_day'], rep2['raw_points'], rep2['earned'], rep2['capped']), ('2026-06-01', 2, 0, True))
        self.assertEqual(self.client.get('/api/rewards').json()['balance'], 60)

        # Parent changes round1_points to 99 -> round 1 report must NOT recalculate!
        self.enable_rewards(round1_points=99)
        self.login('alice')
        rep_again = self.client.get(f'/api/study/{sid}/rounds/1').json()['reward']
        self.assertEqual((rep_again['unit_points'], rep_again['base_points'], rep_again['earned']), (3, 36, 20))

        # Next local day: 2026-06-01 16:00:05 UTC == 2026-06-02 00:00:05 +08:00 -> fresh daily cap!
        self.enable_rewards(round1_points=3)
        self.login('alice')
        deck2 = self.make_words_deck(2)
        sid2 = self.post(f'/api/decks/{deck2}/study').json()['id']
        t_next_day = datetime(2026, 6, 1, 16, 0, 5, tzinfo=timezone.utc).timestamp()
        for _ in range(2):
            self.answer_next(sid2, correct=True, now=t_next_day)
        rep_next = self.client.get(f'/api/study/{sid2}/rounds/1').json()['reward']
        self.assertEqual((rep_next['local_day'], rep_next['earned_before'], rep_next['earned'], rep_next['capped']),
                         ('2026-06-02', 0, 6, False))

    def test_mid_round_config_no_clawback_and_settlement_idempotency(self):
        self.enable_rewards(round1_points=3)
        self.login('alice')
        deck = self.make_words_deck(2)
        sid = self.post(f'/api/decks/{deck}/study').json()['id']
        self.answer_next(sid, correct=True)
        # Parent updates round1_points mid-round -> settled with new value (5).
        self.enable_rewards(round1_points=5)
        self.login('alice')
        self.answer_next(sid, correct=True)
        rep = self.client.get(f'/api/study/{sid}/rounds/1').json()['reward']
        self.assertEqual((rep['unit_points'], rep['earned']), (5, 10))

        # Calling settle_round directly again is strictly idempotent.
        with database.connect() as db:
            session = db.execute('SELECT * FROM study_sessions WHERE id=?', (sid,)).fetchone()
            settle_round(db, session, time.time())
            self.assertEqual(db.execute('SELECT count(*) FROM reward_settlements').fetchone()[0], 1)
            self.assertEqual(db.execute('SELECT count(*) FROM reward_ledger').fetchone()[0], 1)

        # Resetting words and deleting the deck must NOT delete ledger or claw back balance.
        words = self.client.get(f'/api/decks/{deck}').json()['words']
        self.assertEqual(self.post(f'/api/words/{words[0]["id"]}/reset').status_code, 200)
        self.assertEqual(self.client.delete(f'/api/decks/{deck}', headers=self.headers).status_code, 200)
        self.assertEqual(self.client.get('/api/rewards').json()['balance'], 10)
        with database.connect() as db:
            self.assertEqual(db.execute('PRAGMA foreign_key_check').fetchall(), [])

    def test_ledger_pagination_and_isolation(self):
        self.enable_rewards()
        with database.connect() as db:
            alice = db.execute("SELECT id FROM users WHERE username='alice'").fetchone()[0]
            bob = db.execute("SELECT id FROM users WHERE username='bob'").fetchone()[0]
            for i in range(5):
                db.execute("INSERT INTO reward_ledger(user_id,kind,delta,ref_id,note,created_at) VALUES(?,'round_reward',10,?,?,?)",
                           (alice, f'a:{i}', f'entry {i}', 1000 + i))
            db.execute("INSERT INTO reward_ledger(user_id,kind,delta,ref_id,note,created_at) VALUES(?,'round_reward',7,'b:1','bob',1000)",
                       (bob,))
        self.login('alice')
        seen = []
        cursor = None
        while True:
            q = f'?limit=2' + (f'&cursor={cursor}' if cursor else '')
            page = self.client.get('/api/rewards/ledger' + q).json()
            self.assertEqual(page['balance'], 50)
            seen.extend(row['id'] for row in page['items'])
            cursor = page['next_cursor']
            if cursor is None:
                break
        self.assertEqual(len(seen), 5)
        self.assertEqual(seen, sorted(seen, reverse=True))
        self.assertEqual(self.client.get('/api/rewards/ledger?cursor=0').status_code, 422)
        self.assertEqual(self.client.get('/api/rewards/ledger?limit=101').status_code, 422)
        # Bob only sees his own ledger.
        self.login('bob')
        bob_page = self.client.get('/api/rewards/ledger').json()
        self.assertEqual((bob_page['balance'], len(bob_page['items'])), (7, 1))

    def test_redeem_edge_cases_and_concurrency(self):
        self.enable_rewards()
        with database.connect() as db:
            alice = db.execute("SELECT id FROM users WHERE username='alice'").fetchone()[0]
            db.execute("INSERT INTO reward_ledger(user_id,kind,delta,ref_id,note,created_at) VALUES(?,'round_reward',100,'seed:1','seed',1000)",
                       (alice,))
        self.login('alice')
        # Unknown item -> 404.
        self.assertEqual(self.post('/api/rewards/redeem', {'item_id': 'no-such', 'expected_price': 10}).status_code, 404)
        # Insufficient balance -> 409.
        self.assertEqual(self.post('/api/rewards/redeem', {'item_id': 'title-spelling-master', 'expected_price': 150}).status_code, 409)
        # Stale price -> 409 with current_price!
        stale = self.post('/api/rewards/redeem', {'item_id': 'title-explorer', 'expected_price': 50})
        self.assertEqual(stale.status_code, 409)
        self.assertEqual(stale.json()['detail']['code'], 'price_changed')
        self.assertEqual(stale.json()['detail']['current_price'], 60)
        self.assertEqual(self.client.get('/api/rewards').json()['balance'], 100)

        # Valid redeem -> 200, charged 60, balance 40.
        ok = self.post('/api/rewards/redeem', {'item_id': 'title-explorer', 'expected_price': 60}).json()
        self.assertEqual(ok, {'ok': True, 'already_owned': False, 'charged': 60, 'balance': 40, 'item_id': 'title-explorer'})
        # Repeat redeem -> idempotent, no double charge.
        again = self.post('/api/rewards/redeem', {'item_id': 'title-explorer', 'expected_price': 60}).json()
        self.assertEqual(again, {'ok': True, 'already_owned': True, 'charged': 0, 'balance': 40, 'item_id': 'title-explorer'})

        # 0-price item requires confirmation and records ownership.
        self.login('parent')
        self.assertEqual(self.patch_req('/api/admin/rewards/catalog/rainy-postman', {'price': 0}).status_code, 200)
        self.login('alice')
        self.assertEqual(self.post('/api/rewards/redeem', {'item_id': 'rainy-postman', 'expected_price': 60}).status_code, 409)
        free = self.post('/api/rewards/redeem', {'item_id': 'rainy-postman', 'expected_price': 0}).json()
        self.assertEqual(free, {'ok': True, 'already_owned': False, 'charged': 0, 'balance': 40, 'item_id': 'rainy-postman'})
        self.assertIn('rainy-postman', self.client.get('/api/rewards').json()['owned_ids'])

        # Delisted item: unowned rejected (409), owned still visible & equippable.
        self.login('parent')
        self.assertEqual(self.patch_req('/api/admin/rewards/catalog/title-explorer', {'enabled': False}).status_code, 200)
        self.assertEqual(self.patch_req('/api/admin/rewards/catalog/bow-tea-party', {'enabled': False}).status_code, 200)
        self.login('alice')
        self.assertEqual(self.post('/api/rewards/redeem', {'item_id': 'bow-tea-party', 'expected_price': 80}).status_code, 409)
        cat_ids = {c['id'] for c in self.client.get('/api/rewards').json()['catalog']}
        self.assertIn('title-explorer', cat_ids)
        self.assertNotIn('bow-tea-party', cat_ids)
        self.assertEqual(self.patch_req('/api/rewards/loadout', {'title_id': 'title-explorer'}).status_code, 200)

        # Disabled rewards blocks redeem, keeps loadout usable!
        self.enable_rewards(enabled=False)
        self.login('alice')
        self.assertEqual(self.post('/api/rewards/redeem', {'item_id': 'star-navigator', 'expected_price': 100}).status_code, 409)
        self.assertEqual(self.patch_req('/api/rewards/loadout', {'character_skin_id': 'rainy-postman', 'base_avatar': 'girl'}).status_code, 200)

        # Concurrent redeem of two items when balance only covers one -> only one succeeds, never negative!
        self.enable_rewards(enabled=True)
        with database.connect() as db:
            alice = db.execute("SELECT id FROM users WHERE username='alice'").fetchone()[0]
            # Balance is currently 40; add 60 -> 100 total. Two 100-price items: rainbow-meadow & muddy-boots.
            db.execute("INSERT INTO reward_ledger(user_id,kind,delta,ref_id,note,created_at) VALUES(?,'round_reward',60,'seed:2','seed2',1001)",
                       (alice,))

        def attempt_redeem(item_id: str):
            try:
                with database.connect() as db:
                    db.execute('BEGIN IMMEDIATE')
                    return redeem_item(db, alice, item_id, 100, 1002.0)
            except HTTPException as exc:
                return exc.status_code

        with ThreadPoolExecutor(max_workers=4) as pool:
            results = list(pool.map(attempt_redeem, ['rainbow-meadow', 'muddy-boots', 'rainbow-meadow', 'muddy-boots']))
        bought = [r for r in results if isinstance(r, dict) and not r['already_owned']]
        self.assertEqual(len(bought), 1)
        self.login('alice')
        self.assertEqual(self.client.get('/api/rewards').json()['balance'], 0)

    def test_loadout_validation_and_slots(self):
        self.enable_rewards()
        with database.connect() as db:
            alice = db.execute("SELECT id FROM users WHERE username='alice'").fetchone()[0]
            db.execute("INSERT INTO reward_ledger(user_id,kind,delta,ref_id,note,created_at) VALUES(?,'round_reward',500,'seed:1','seed',1000)",
                       (alice,))
        self.login('alice')
        self.assertEqual(self.patch_req('/api/rewards/loadout', {}).status_code, 422)
        self.assertEqual(self.patch_req('/api/rewards/loadout', {'base_avatar': 'robot'}).status_code, 422)
        self.assertEqual(self.patch_req('/api/rewards/loadout', {'base_avatar': None}).status_code, 422)
        self.assertEqual(self.patch_req('/api/rewards/loadout', {'title_id': 'no-such'}).status_code, 404)
        self.assertEqual(self.patch_req('/api/rewards/loadout', {'title_id': 'title-explorer'}).status_code, 403)
        self.assertEqual(self.patch_req('/api/rewards/loadout', {'title_id': 'bow-tea-party'}).status_code, 422)

        for item_id, price in [('title-explorer', 60), ('bow-tea-party', 80), ('rainy-postman', 60)]:
            self.assertEqual(self.post('/api/rewards/redeem', {'item_id': item_id, 'expected_price': price}).status_code, 200)
        res = self.patch_req('/api/rewards/loadout', {
            'base_avatar': 'boy', 'title_id': 'title-explorer',
            'study_theme_id': 'bow-tea-party', 'character_skin_id': 'rainy-postman',
        })
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(res.json(), {
            'base_avatar': 'boy', 'title_id': 'title-explorer',
            'study_theme_id': 'bow-tea-party', 'character_skin_id': 'rainy-postman',
        })
        # Reset single slot with null preserves other slots.
        cleared = self.patch_req('/api/rewards/loadout', {'study_theme_id': None}).json()
        self.assertEqual(cleared, {
            'base_avatar': 'boy', 'title_id': 'title-explorer',
            'study_theme_id': None, 'character_skin_id': 'rainy-postman',
        })
        # Bob cannot equip Alice's owned items.
        self.login('bob')
        self.assertEqual(self.patch_req('/api/rewards/loadout', {'title_id': 'title-explorer'}).status_code, 403)

    def test_parent_admin_auth_bounds_custom_titles_and_child_ledger(self):
        # Child rejected from all admin endpoints.
        self.assertEqual(self.client.get('/api/admin/rewards').status_code, 403)
        self.assertEqual(self.put('/api/admin/rewards/config', {
            'enabled': True, 'round1_points': 3, 'round2_points': 2, 'round3_points': 1,
            'combo5_bonus': 2, 'combo10_bonus': 4, 'combo15_bonus': 6, 'daily_cap': 120,
        }).status_code, 403)
        self.assertEqual(self.post('/api/admin/rewards/titles', {'name': '测试', 'price': 10}).status_code, 403)
        self.assertEqual(self.patch_req('/api/admin/rewards/catalog/title-explorer', {'price': 10}).status_code, 403)
        self.assertEqual(self.client.get('/api/admin/rewards/users/2/ledger').status_code, 403)

        self.login('parent')
        # Config validation boundaries.
        base_cfg = {
            'enabled': True, 'round1_points': 3, 'round2_points': 2, 'round3_points': 1,
            'combo5_bonus': 2, 'combo10_bonus': 4, 'combo15_bonus': 6, 'daily_cap': 120,
        }
        for bad_patch in (
            {'round1_points': -1}, {'round1_points': 101}, {'round1_points': True},
            {'combo15_bonus': -5}, {'combo15_bonus': 101},
            {'daily_cap': -1}, {'daily_cap': 10001}, {'extra': 1},
        ):
            self.assertEqual(self.put('/api/admin/rewards/config', base_cfg | bad_patch).status_code, 422, bad_patch)

        # Custom title creation, trimming, bounds, plain text storage, rename, toggle.
        for bad_title in (
            {'name': '   ', 'price': 10},
            {'name': 'a' * 25, 'price': 10},
            {'name': 'bad\nline', 'price': 10},
            {'name': 'ok', 'price': -1},
            {'name': 'ok', 'price': 100001},
            {'name': 'ok', 'price': True},
        ):
            self.assertEqual(self.post('/api/admin/rewards/titles', bad_title).status_code, 422, bad_title)

        created = self.post('/api/admin/rewards/titles', {'name': '  <b>小勇士</b>  ', 'price': 55}).json()
        self.assertEqual(created['name'], '<b>小勇士</b>')
        self.assertEqual((created['category'], created['price'], created['is_custom'], created['enabled']),
                         ('title', 55, True, True))
        self.assertTrue(created['id'].startswith('custom-title-'))

        # Rename custom title & built-in title; reject renaming study_theme or character_skin.
        renamed = self.patch_req(f'/api/admin/rewards/catalog/{created["id"]}', {'name': ' 词汇之星 ', 'price': 70, 'enabled': False})
        self.assertEqual(renamed.status_code, 200, renamed.text)
        self.assertEqual((renamed.json()['name'], renamed.json()['price'], renamed.json()['enabled']), ('词汇之星', 70, False))
        self.assertEqual(self.patch_req('/api/admin/rewards/catalog/bow-tea-party', {'name': '改名'}).status_code, 422)
        self.assertEqual(self.patch_req('/api/admin/rewards/catalog/rainy-postman', {'name': '改名'}).status_code, 422)
        self.assertEqual(self.patch_req('/api/admin/rewards/catalog/missing', {'price': 10}).status_code, 404)
        self.assertEqual(self.patch_req('/api/admin/rewards/catalog/title-explorer', {}).status_code, 422)

        # Parent views all children's balances & ledgers; parent ID itself returns 404 on child ledger endpoint.
        admin_data = self.client.get('/api/admin/rewards').json()
        self.assertEqual([c['username'] for c in admin_data['children']], ['alice', 'bob'])
        alice_id = admin_data['children'][0]['id']
        parent_id = self.client.get('/api/auth/me').json()['id']
        self.assertEqual(self.client.get(f'/api/admin/rewards/users/{alice_id}/ledger').status_code, 200)
        self.assertEqual(self.client.get(f'/api/admin/rewards/users/{parent_id}/ledger').status_code, 404)
        self.assertEqual(self.client.get('/api/admin/rewards/users/99999/ledger').status_code, 404)


if __name__ == '__main__':
    unittest.main()
