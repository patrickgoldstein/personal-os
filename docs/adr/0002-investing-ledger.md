# ADR 0002 — Local investment research history

Implemented for the requested P0 and P1 scope on the feature branch.

Use the existing SQLite startup lifecycle for a research ledger. Keep confirmed holdings separate from instruments. Only explicit local portfolio writes can assert ownership. Research imports cannot target holdings.

Treat the local Git checkout as an optional source of curated research events. Stage validated events by unique ID. Recheck the diff under a write lock before applying it and recording approval in the same transaction. Preserve historical snapshots with SQLite triggers. A correction adds a new snapshot. This design requires private local backups and deliberate review before any file enters Git.

## P2 and P3 extension

The requested portfolio import uses a separate local preview and append path. Watchlist links inform analytics only. An authenticated restore is the sole exception to ordinary snapshot deletion protection. Startup installs triggers that consult a connection-local function. Only the dedicated restore transaction enables deletion after verification, then closes its connection. Inserts follow foreign-key order and any failure rolls back the replacement. The [domain notes](../../domains/investing/README.md) describe archive version 1 and its limits.
