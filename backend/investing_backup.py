"""Version 1 local investing archive. Authenticate all public metadata and ciphertext."""

import base64, hashlib, hmac, json, os, sqlite3
from datetime import datetime, timezone
from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field

TABLES = [
    "investing_" + t
    for t in "profile instruments themes instrument_themes research_snapshots regime_snapshots sector_snapshots reports decisions holdings events".split()
]
ITERATIONS = 600000
FORMAT = dict(
    format="personal-os-investing-backup",
    version=1,
    kdf=f"PBKDF2-HMAC-SHA256/{ITERATIONS}",
    cipher="SHA256-CTR+HMAC-SHA256",
)


class Export(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    passphrase: str = Field(min_length=8)


class Restore(Export):
    backup: dict
    dry_run: bool = True


def validate_request(model, body):
    # Never include passphrases or backup contents in validation responses.
    try:
        return model.model_validate(body)
    except ValueError:
        if model is Restore:
            raise HTTPException(400, "Invalid restore request or passphrase") from None
        raise HTTPException(
            422, "Provide a passphrase of at least eight characters"
        ) from None


def encode(data):
    return base64.b64encode(data).decode()


def canonical(obj):
    return json.dumps(
        obj, sort_keys=True, separators=(",", ":"), allow_nan=False
    ).encode()


def keys(password, header):
    salt, nonce = [
        base64.b64decode(header[k], validate=True) for k in ("salt_b64", "nonce_b64")
    ]
    if len(salt) != 16 or len(nonce) != 16:
        raise ValueError
    key = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, ITERATIONS, 64)
    return key[:32], key[32:], nonce


def transform(data, key, nonce):
    result = bytearray()
    for offset in range(0, len(data), 32):
        block = hashlib.sha256(key + nonce + (offset // 32).to_bytes(8, "big")).digest()
        result.extend(a ^ b for a, b in zip(data[offset : offset + 32], block))
    return bytes(result)


def counts(payload):
    return {t: len(payload[t]) for t in TABLES}


def export_backup(c, password):
    c.execute("BEGIN")
    payload = {t: [dict(r) for r in c.execute(f"select * from {t}")] for t in TABLES}
    header = dict(
        **FORMAT,
        salt_b64=encode(os.urandom(16)),
        nonce_b64=encode(os.urandom(16)),
        created_at=datetime.now(timezone.utc).isoformat(),
        record_counts=counts(payload),
    )
    key, mac, nonce = keys(password, header)
    header["ciphertext_b64"] = encode(
        transform(canonical(dict(version=1, tables=payload)), key, nonce)
    )
    return dict(header, mac_b64=encode(hmac.digest(mac, canonical(header), "sha256")))


def restore_backup(c, request):
    try:
        header = request.backup.copy()
        tag = header.pop("mac_b64")
        if any(header[k] != v for k, v in FORMAT.items()):
            raise ValueError
        key, mac, nonce = keys(request.passphrase, header)
        if not hmac.compare_digest(
            tag, encode(hmac.digest(mac, canonical(header), "sha256"))
        ):
            raise ValueError
        obj = json.loads(
            transform(
                base64.b64decode(header["ciphertext_b64"], validate=True), key, nonce
            )
        )
        payload = obj["tables"]
        if (
            obj["version"] != 1
            or set(payload) != set(TABLES)
            or counts(payload) != header["record_counts"]
        ):
            raise ValueError
        if not request.dry_run:
            c.execute("BEGIN IMMEDIATE")
            c.create_function("investing_restore", 0, lambda: 1)
            for t in reversed(TABLES):
                c.execute(f"delete from {t}")
            for t in TABLES:
                cols = [row[1] for row in c.execute(f"pragma table_info({t})")]
                c.executemany(
                    f"insert into {t} values ({','.join('?' for _ in cols)})",
                    ([r[k] for k in cols] for r in payload[t]),
                )
        return dict(
            verified=True,
            dry_run=request.dry_run,
            record_counts=counts(payload),
            exported_at=header["created_at"],
        )
    except (
        KeyError,
        TypeError,
        ValueError,
        OverflowError,
        sqlite3.Error,
        RecursionError,
    ):
        raise HTTPException(
            400, "Incorrect passphrase, damaged or incompatible backup"
        ) from None
