"""Fictional showcase records for the Alex Rivera demo workspace."""
from __future__ import annotations

import json
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import continuous_learning
import daily_life
import directions
import fitness
import synthesis
import weekly_review


def seed(academic: Path, today: date | None = None) -> None:
    import db

    today = today or date.today()
    now = datetime.now(timezone.utc).isoformat()
    day = lambda offset: (today + timedelta(days=offset)).isoformat()
    with db.connect(academic) as c:
        c.execute("INSERT INTO course(name,status) VALUES('Introduction to Robotics (fictional)', 'completed')")
        course = c.execute("INSERT INTO course(name,status) VALUES('Applied State Estimation', 'current')").lastrowid
        modules = [
            {
                'name': 'Measurements and uncertainty',
                'guide': ('A measurement is an estimate of a quantity. Variance measures squared dispersion; '
                          'standard deviation is its square root. For independent errors, the variance of a sum '
                          'is the sum of the variances. Correlated errors require a covariance term. '
                          'Use consistent units and check the independence assumption.'),
                'example': ('New fictional example: independent errors have variances 1 and 4. '
                            'Apply the sum rule: 1 + 4 = 5 squared units. The standard deviation is √5 units.'),
                'formula': 'Var(X + Y) = Var(X) + Var(Y) for independent X and Y.',
                'drills': [
                    ('recall', 'What does variance measure?', 'Squared dispersion around the mean.'),
                    ('apply', 'An error has standard deviation 3. What is its variance?', '3² = 9 squared units.'),
                    ('derive', 'Independent errors have variances 2 and 3. Find the variance of their sum.', 'Independence gives 2 + 3 = 5.'),
                    ('apply', 'Two independent errors have variances 4 and 9. Find the sum variance.', '4 + 9 = 13 squared units.'),
                    ('debug', 'A learner says variances 2 and 3 yield a sum variance of 25. Correct this.', 'Add variances, not their sum squared: 2 + 3 = 5.'),
                ],
            },
            {
                'name': 'Scalar Bayesian updates',
                'guide': ('A scalar Gaussian update combines an independent prior and measurement. Let μ and P '
                          'denote prior mean and variance, z the measurement, and R its positive error variance. '
                          'The innovation z − μ measures disagreement. Gain K = P/(P + R) assigns more weight '
                          'to a precise measurement. The posterior mean is μ + K(z − μ), and variance is (1 − K)P.'),
                'example': ('New fictional example: μ = 0, P = 1, z = 2, R = 1. The innovation is 2; '
                            'K = 1/2, posterior mean is 0 + (1/2)2 = 1, and posterior variance is 1/2.'),
                'formula': 'K = P/(P + R); μ⁺ = μ + K(z − μ); P⁺ = (1 − K)P.',
                'drills': [
                    ('recall', 'What is the innovation for prior mean μ and observation z?', 'The innovation is z − μ.'),
                    ('apply', 'For P = 1 and R = 1, find the gain.', 'K = 1/(1 + 1) = 1/2.'),
                    ('derive', 'For μ = 10, P = 4, z = 12 and R = 4, calculate the posterior.', 'K = 1/2; mean = 11 and variance = 2.'),
                    ('apply', 'For μ = 0, P = 1, z = 3 and R = 2, find the posterior.', 'K = 1/3; mean = 1 and variance = 2/3.'),
                    ('debug', 'With positive P and R, a learner obtains K = 2. Explain the error.', 'P/(P + R) lies strictly between 0 and 1, so the calculation is invalid.'),
                ],
            },
        ]
        for pos, module in enumerate(modules, 1):
            name, guide, example, formula = (module[k] for k in ('name', 'guide', 'example', 'formula'))
            mid = c.execute('INSERT INTO module(course_id,name,position,due,notes) VALUES(?,?,?,?,?)', (course, name, pos, day(pos * 5), 'Synthetic demonstration; no external course sources were supplied.')).lastrowid
            sections = [
                ('01 Instructional guide', f'# {name}\n\n{guide}\n\n## Source coverage\n\nSynthetic teaching example; no external source was supplied.'),
                ('02 Worked problems', f'# Worked problem\n\n{example}\n\nCheck the conditions and units before applying the formula.'),
                ('03 Exam reference', f'# Exam reference\n\n{formula}\n\nRecognition: uncertain independent measurements.\n\nExample: {example}\n\nCommon trap: applying independence when errors are correlated.'),
            ]
            ids = [c.execute('INSERT INTO section(module_id,name,guide) VALUES(?,?,?)', (mid, title, content)).lastrowid for title, content in sections]
            concept = c.execute('INSERT INTO concept_node(course_id,module_id,slug,title,description,guide_section_id) VALUES(?,?,?,?,?,?)', (course, mid, f'demo-concept-{pos}', name, guide, ids[0])).lastrowid
            for n, (tier, statement, solution) in enumerate(module['drills']):
                stripped = n >= 3
                c.execute('INSERT INTO question(module_id,source,label,group_name,statement,solution,is_original,drill_tier,scaffolding,concept_id,answer_provenance) VALUES(?,?,?,?,?,?,?,?,?,?,?)', (mid, 'Fictional derived sparring drill' if stripped else 'Fictional sparring example', f'Drill {n+1}', name, statement, solution, 0, tier, 'stripped' if stripped else 'standard', concept, 'New fictional example'))
            c.execute('INSERT INTO exam_reference_card(module_id,concept_id,problem_type,cue,conditions,key_formula,worked_example,common_trap_check) VALUES(?,?,?,?,?,?,?,?)', (mid, concept, name, 'Estimating from uncertain measurements', 'Independent errors; positive variances', formula, example, 'Check units and independence.'))
        c.execute(
            "INSERT OR IGNORE INTO investing_profile(id,principles_json) VALUES(1,?)",
            (json.dumps(['Maintain steady fictional DCA cadence', 'Review thesis assumptions before sizing changes']),),
        )
        demo_instruments = [
            ('DEMO1', 'Demo Fictional Robotics ETF', 'etf', 'demo', 'high', 'WATCH ONLY', 'Fictional research example tracking simulated robotics suppliers.'),
            ('DEMO2', 'Demo Fictional Grid Power ETF', 'etf', 'demo', 'high', 'ACCUMULATE', 'Fictional research example tracking simulated electrical grid builders.'),
            ('DEMO3', 'Demo Fictional Treasury Index', 'fixed_income_etf', 'demo', 'medium', 'CORE HOLD', 'Fictional short-duration treasury reserve benchmark.'),
        ]
        inst_ids = {}
        for sym, name, asset_type, group, priority, state, thesis in demo_instruments:
            inst_ids[sym] = c.execute(
                'INSERT INTO investing_instruments(symbol,name,asset_type,universe_group,research_priority,research_state,thesis) VALUES(?,?,?,?,?,?,?)',
                (sym, name, asset_type, group, priority, state, thesis),
            ).lastrowid
        t_robotics = c.execute(
            "INSERT INTO investing_themes(slug,name,hypothesis,next_review_date) VALUES('demo-robotics','Demo robotics','Fictional research notes on autonomous simulation.',?)",
            (day(10),),
        ).lastrowid
        t_grid = c.execute(
            "INSERT INTO investing_themes(slug,name,hypothesis,next_review_date) VALUES('demo-grid','Demo grid infrastructure','Fictional research notes on grid modernization.',?)",
            (day(18),),
        ).lastrowid
        c.execute('INSERT INTO investing_instrument_themes(instrument_id,theme_id) VALUES(?,?)', (inst_ids['DEMO1'], t_robotics))
        c.execute('INSERT INTO investing_instrument_themes(instrument_id,theme_id) VALUES(?,?)', (inst_ids['DEMO2'], t_grid))
        c.execute(
            'INSERT INTO investing_regime_snapshots(snapshot_date,regime_score,regime_label,primary_trend,short_term_momentum,summary,source,confidence) VALUES(?,?,?,?,?,?,?,?)',
            (
                day(-2),
                1,
                'STABILIZING',
                'Broad fictional index holding above long-term trend',
                'Constructive rotation across fictional industrial themes',
                'Fictional demo market regime: maintain steady DCA and review position limits quarterly.',
                'Fictional demo note',
                'medium',
            ),
        )
        for d_date, d_type, d_title, d_summary, d_rationale, d_invalid, d_followup, d_syms in [
            (
                day(-10),
                'dca_adjustment',
                'Maintain monthly fictional DCA cadence',
                'Keep automated monthly contributions unchanged across core fictional funds.',
                'Avoid timing short-term swings while valuation spreads stay near historical averages.',
                'Pause if fictional thesis assumptions break.',
                day(20),
                ['DEMO1', 'DEMO2'],
            ),
            (
                day(-3),
                'rebalance',
                'Keep fictional treasury buffer near 25%',
                'Hold DEMO3 reserve for liquidity and opportunistic dry powder.',
                'Provides ballast during drawdowns without forcing sales of long-horizon positions.',
                'Revisit if cash goals or reserve targets shift.',
                day(30),
                ['DEMO3'],
            ),
        ]:
            c.execute(
                'INSERT INTO investing_decisions(decision_date,decision_type,title,summary,rationale,invalidation_criteria,follow_up_date,instruments_json,confidence,provenance,status) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
                (d_date, d_type, d_title, d_summary, d_rationale, d_invalid, d_followup, json.dumps(d_syms), 'medium', 'Fictional demo journal', 'active'),
            )
        for sym, acct, shares, basis, mval, er in [
            ('DEMO1', 'Fictional Brokerage', 120.0, 14400.0, 16200.0, 0.35),
            ('DEMO2', 'Fictional Brokerage', 95.0, 10450.0, 11800.0, 0.28),
            ('DEMO3', 'Fictional Reserve', 100.0, 9900.0, 10000.0, 0.07),
        ]:
            c.execute(
                'INSERT INTO investing_holdings(instrument_id,symbol,account_label,shares,cost_basis,market_value,expense_ratio,notes) VALUES(?,?,?,?,?,?,?,?)',
                (inst_ids[sym], sym, acct, shares, basis, mval, er, 'Fictional demo holding.'),
            )
    with continuous_learning.db() as c:
        pid = c.execute("INSERT INTO learning_path(title,goal,daily_minutes) VALUES('Robotics foundations','Build a fictional estimation study plan',30)").lastrowid
        previous = None
        for pos, title in enumerate(('Linear algebra refresher', 'Probability for estimation', 'Implement a scalar filter')):
            tid = c.execute('INSERT INTO task(path_id,title,url,kind,estimate,position) VALUES(?,?,?,?,?,?)', (pid, title, '', 'Article', 30, pos)).lastrowid
            if previous:
                c.execute('INSERT INTO dependency(task_id,requires_id) VALUES(?,?)', (tid, previous))
            previous = tid
    with daily_life.db() as c:
        books = []
        for title, author in [('The Fictional Robot Notebook', 'Alex Rivera'), ('Signals in a Toy World', 'Morgan Vale')]:
            books.append(c.execute('INSERT INTO studio_book(title,author,thesis,created_at,updated_at) VALUES(?,?,?,?,?)', (title, author, 'A fictional example about learning through experiments.', now, now)).lastrowid)
        for i, quote in enumerate(('Measure uncertainty before making a claim.', 'Small experiments make assumptions visible.', 'A model is useful when its errors are understood.', 'Document what would change your mind.')):
            c.execute('INSERT INTO studio_highlight(book_id,quote,note,page,theme,created_at,updated_at,locator_type,locator_value) VALUES(?,?,?,?,?,?,?,?,?)', (books[i % 2], quote, 'Fictional Spark for the demo.', str(10+i), 'Learning', now, now, 'pdf_page', str(10+i)))
        for title, url in [('Kalman filter overview','https://en.wikipedia.org/wiki/Kalman_filter'), ('Robotics resources','https://github.com/robotics'), ('Python documentation','https://docs.python.org/3/'), ('Linear algebra','https://en.wikipedia.org/wiki/Linear_algebra'), ('Probability theory','https://en.wikipedia.org/wiki/Probability_theory'), ('Control theory','https://en.wikipedia.org/wiki/Control_theory')]:
            c.execute('INSERT INTO resource_item(title,url,note,created_at,updated_at) VALUES(?,?,?,?,?)', (title, url, 'Demo resource', now, now))
        template = json.loads((Path(__file__).resolve().parents[1] / 'scripts/fictional-direction-template.json').read_text())
        template['direction']['lastReviewedAt'] = day(-7)
        template['direction']['nextReviewDate'] = day(14)
        template['exportedAt'] = now
        for index, milestone in enumerate(template['direction']['milestones']):
            milestone['date'] = day(30 * (index + 1))
        template['revisions'][0]['snapshot']['milestones'] = template['direction']['milestones']
        template['revisions'][0]['createdAt'] = now
        parsed, errors, _ = directions.validate_and_parse_import_bundle(directions.DirectionImportPayload(bundle=template))
        if errors or not parsed:
            raise ValueError('Invalid fictional direction template')
        direction_id, _ = directions.apply_import_bundle(c, parsed)
        c.execute("INSERT INTO direction_review(direction_id,review_uid,review_date,base_version,progress,outcome,proposal_status,created_at) VALUES(?,?,?,?,?,'continue','none',?)", (direction_id, 'demo-review', day(-7), 1, 'Fictional progress review.', now))
        for kind, title in [('decision','Choose a prototype sensor'), ('decision','Schedule a simulation review'), ('experiment','Compare two simulated filters')]:
            c.execute('INSERT INTO studio_lab_item(kind,title,summary,status,target_date,created_at,updated_at) VALUES(?,?,?,?,?,?,?)', (kind, title, 'Fictional demo record.', 'active', day(7), now, now))
        for i, name in enumerate(('Morgan Vale', 'Jordan Chen', 'Sam Bell', 'Taylor Reed')):
            contact = day(-45 if i == 0 else -i-1)
            pid = c.execute('INSERT INTO studio_person(name,role,cadence_days,last_contacted,birthday,created_at,updated_at) VALUES(?,?,?,?,?,?,?)', (name, 'Fictional collaborator', 30, contact, day(5) if i == 1 else '', now, now)).lastrowid
            c.execute('INSERT INTO studio_interaction(person_id,date,summary,follow_up,created_at) VALUES(?,?,?,?,?)', (pid, contact, 'Discussed a fictional project.', 'Share the next experiment.', now))
        house = c.execute("INSERT INTO admin_item(kind,title,fields) VALUES('House','Fictional home','{}')").lastrowid
        event = c.execute("INSERT INTO admin_item(kind,parent,title,fields) VALUES('Maintenance',?,'Service air filter',?)", (house, json.dumps({'Date': day(-4)}))).lastrowid
        for offset, note in [(-4, 'Checked filter.'), (-3, 'Ordered replacement.'), (-1, 'Installed replacement.')]:
            c.execute('INSERT INTO admin_activity(event,day,note) VALUES(?,?,?)', (event, day(offset), note))
        for i, title in enumerate(('Review home supplies', 'Schedule service', 'Organize documents', 'Test smoke detector')):
            c.execute("INSERT INTO admin_item(kind,parent,title,fields) VALUES('Task',?,?,?)", (house, title, json.dumps({'Due': day(i+1), 'Status': 'Open'})))
        for i in range(14):
            total_sleep = 25200 + (i % 6) * 600
            deep_sec = int(total_sleep * 0.20)
            rem_sec = int(total_sleep * 0.23)
            light_sec = total_sleep - deep_sec - rem_sec
            awake_sec = 720 + (i % 4) * 180
            bb_wake = 66 + (i % 12)
            bb_high = min(98, bb_wake + 10 + (i % 5))
            bb_low = max(18, bb_wake - 38 - (i % 6))
            bb_charged = 48 + (i % 14)
            bb_drained = 44 + (i % 12)
            rhr = 52 + (i % 5)
            hrv_ms = round(58.0 + (i % 7) * 2.5, 1)
            stress = 24 + (i % 9)
            sleep_start = f"{day(-i - 1)}T22:45:00"
            sleep_end = f"{day(-i)}T06:{15 + (i % 4) * 10:02d}:00"
            c.execute(
                'INSERT INTO garmin_daily_recovery('
                'day,sleep_seconds,sleep_score,sleep_deep_sec,sleep_light_sec,sleep_rem_sec,sleep_awake_sec,'
                'sleep_start_iso,sleep_end_iso,body_battery_wake,body_battery_high,body_battery_low,'
                'body_battery_charged,body_battery_drained,resting_hr,hrv_overnight_ms,hrv_status,stress_avg,source,synced_at'
                ") VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'manual',?)",
                (
                    day(-i), total_sleep, 72 + (i % 9), deep_sec, light_sec, rem_sec, awake_sec,
                    sleep_start, sleep_end, bb_wake, bb_high, bb_low,
                    bb_charged, bb_drained, rhr, hrv_ms, 'BALANCED', stress, now,
                ),
            )
        for i in range(5):
            c.execute("INSERT INTO meditation(day,seconds,technique,notes,tags,created) VALUES(?,600,'Breathing','Fictional session','[]',?)", (day(-i*2), now))
        monday = today - timedelta(days=today.weekday())
        priorities = [{'id': f'demo-{i}', 'text': title, 'pillar': pillar, 'done': False} for i, (title, pillar) in enumerate([('Practice estimation', 'Learn'), ('Review a Spark', 'Library'), ('Run a simulation', 'Strategy')])]
        for offset, status in [(-7, 'completed'), (0, 'draft')]:
            start = monday + timedelta(days=offset)
            c.execute('INSERT INTO weekly_reviews(id,week_start,week_end,status,wins,lessons,adjustments,top_priorities_json,snapshot_json,created_at,updated_at,completed_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)', (f'demo-{offset}', start.isoformat(), (start+timedelta(days=6)).isoformat(), status, 'Completed a fictional experiment.', 'Small steps help.', 'Continue practice.', json.dumps(priorities), '{}' if status == 'completed' else None, now, now, now if status == 'completed' else None))
        synthesis._history_table(c)
        for query, spark in zip(('Uncertainty in robotics', 'Learning through experiments'), c.execute('SELECT id,book_id,quote,locator_type,locator_value FROM studio_highlight ORDER BY id LIMIT 2').fetchall()):
            citation = {'source_id': 'S1', 'type': 'spark', 'id': spark['id'], 'title': spark['quote'], 'subtitle': 'Fictional Spark', 'snippet': spark['quote'], 'target': {'kind': 'spark', 'id': spark['id'], 'book_id': spark['book_id'], 'locator_type': spark['locator_type'], 'locator_value': spark['locator_value']}}
            book = c.execute('SELECT id,title,author FROM studio_book WHERE id=?', (spark['book_id'],)).fetchone()
            book_citation = {'source_id': 'S2', 'type': 'book', 'id': book['id'], 'title': book['title'], 'subtitle': book['author'], 'snippet': 'Fictional demo book.', 'target': {'kind': 'book', 'id': book['id']}}
            result = {'ok': True, 'mode': 'local_fallback', 'query': query, 'summary': 'This fictional Spark [S1] is saved with its demo book [S2].', 'key_takeaways': [{'text': spark['quote'], 'citation_ids': ['S1']}], 'tensions_or_gaps': [], 'suggested_connections': [], 'next_actions': [], 'citations': [citation, book_citation]}
            c.execute('INSERT INTO synthesis_history(query,result) VALUES(?,?)', (query, json.dumps(result)))
    for i in range(14):
        current = today - timedelta(days=i)
        sport = ('run', 'bike', 'walk', 'strength')[i % 4]
        workout = {'id': 'demo-session', 'sport': sport, 'title': 'Fictional ' + sport,
                   'duration_min': 30 + (i % 4) * 5, 'intensity': 'strength' if sport == 'strength' else 'unknown',
                   'zone_seconds': [240 + i * 3, 480 + i * 6, 240, 90, 30],
                   'notes': {'goal': ('Easy aerobic work', 'Steady ride', 'Active recovery', 'Strength practice')[i % 4],
                             'rpe': 3 + (i % 4), 'readiness': ('Ready', 'Rested', 'Steady')[i % 3],
                             'session_feedback': 'Comfortable effort', 'context': 'Fictional demo'}}
        if sport == 'strength':
            workout['strength_focus'] = ('upper', 'lower', 'both')[(i // 4) % 3]
        record = fitness.DayRecord.model_validate({'date': current, 'status': 'workouts', 'source': 'manual', 'source_ref': 'fictional demo', 'workouts': [workout]})
        target = fitness.path_for(fitness.data_root(), current)
        target.parent.mkdir(parents=True, exist_ok=True)
        with target.open('x', encoding='utf-8') as stream:
            stream.write(record.model_dump_json(indent=2) + '\n')
    previous_monday = today - timedelta(days=today.weekday() + 7)
    snapshot = weekly_review.pulse(previous_monday, today)
    with daily_life.db() as c:
        c.execute("UPDATE weekly_reviews SET snapshot_json=? WHERE week_start=?", (json.dumps(snapshot), previous_monday.isoformat()))
