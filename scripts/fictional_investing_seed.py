"""Synthetic public-export seed; inserted into investing.py by the exporter."""

from datetime import datetime, timezone
from investing import SECTORS, insert


def seed_defaults(c):
    c.executemany(
        "INSERT OR IGNORE INTO investing_sector_snapshots(sector_code,sector_name) VALUES(?,?)",
        SECTORS.items(),
    )
    if not c.execute('SELECT 1 FROM investing_profile').fetchone():
        insert(c, 'profile', id=1, baseline_dca_monthly=0, dca_reported_by_user=0,
               opportunistic_reserve_min=0, opportunistic_reserve_max=0,
               scheduled_reviews=[{'name': 'Demo research review', 'id': 'demo-review',
                                   'next': datetime.now(timezone.utc).date().isoformat()}])
    if not c.execute('SELECT 1 FROM investing_themes').fetchone():
        for name in ('Defense', 'Robotics', 'Infrastructure', 'Materials', 'Energy',
                     'AI and computing', 'Sensors', 'Health', 'Transport', 'Research'):
            insert(c, 'themes', name=name, slug=name.lower().replace(' ', '-'),
                   hypothesis='Demo only: a fictional research theme.',
                   bottlenecks='Demo only', risks='Demo only')
    if not c.execute('SELECT 1 FROM investing_instruments').fetchone():
        equities = ['NVDA'] + [f'DEMO{i:02d}' for i in range(1, 28)]
        bonds = ['IEF', 'UST-DIRECT'] + [f'BOND{i:02d}' for i in range(1, 8)]
        for symbol in equities + bonds:
            insert(c, 'instruments', symbol=symbol, name=('Demo: NVIDIA' if symbol == 'NVDA' else f'Demo: {symbol}'),
                   asset_type=('treasury' if symbol == 'UST-DIRECT' else
                               'fixed_income_etf' if symbol in bonds else 'equity'),
                   universe_group='fixed_income' if symbol in bonds else 'demo',
                   research_priority='medium')
        c.execute("INSERT OR IGNORE INTO investing_instrument_themes SELECT i.id, t.id FROM investing_instruments i, investing_themes t WHERE i.symbol='NVDA' AND t.slug IN ('robotics','ai-and-computing')")
    if not c.execute('SELECT 1 FROM investing_regime_snapshots').fetchone():
        insert(c, 'regime_snapshots', snapshot_date='2026-01-01', regime_score=0,
               regime_label='NEUTRAL', source='Demo only', evidence={})
    if not c.execute('SELECT 1 FROM investing_decisions').fetchone():
        insert(c, 'decisions', decision_date='2026-01-01', decision_type='no_action',
               title='Review fictional prototype alternatives', summary='Demo only.',
               instruments=['NVDA'], provenance='Synthetic demo')
