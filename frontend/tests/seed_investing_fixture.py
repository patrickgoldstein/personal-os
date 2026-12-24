"""Populate the isolated browser test database with fictional investing data."""
import sys
from pathlib import Path

root = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(root / 'backend'))
sys.path.insert(0, str(root / 'scripts'))
import db
import fictional_investing_seed

with db.connect(Path(sys.argv[1])) as connection:
    fictional_investing_seed.seed_defaults(connection)
