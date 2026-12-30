"""Inspect packaged bytes offline. Fail without printing the matching data."""
import re
from urllib.parse import unquote_to_bytes

SUSPICIOUS = [
    rb'(?i)(?:[a-z]:[\\/]+Users[\\/]+|/Users/|/home/|/root/|/var/folders/)[^/\\\r\n]{1,128}[\\/]',
    rb'(?i)\b[a-z0-9._+-]{1,64}@(?!(?:0ps\.ch|example\.(?:org|com|net|invalid|test))(?![a-z0-9.-]))[a-z0-9.-]+\.[a-z]{2,}\b',
    rb'-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----',
    rb'(?:gh[pousr]_[A-Za-z\d_]{30,}|github_pat_[A-Za-z0-9_]{40,}|npm_[a-zA-Z0-9]{28,}|AIza[\w-]{33,}|(?:ASIA|AKIA)[A-Z0-9]{16}\b|(?:sk|rk)_(?:test|live)_[A-Za-z0-9]{16,}|sk-(?:proj-)?[A-Za-z0-9_-]{32,}|xox[baprs]-[A-Za-z\d-]{12,}|eyJ[a-zA-Z0-9_-]{10,}\.[a-zA-Z0-9_-]{10,}\.[a-zA-Z0-9_-]{10,})',
    rb'(?i)(?:access[_-]?token|auth[_-]?token|password|passphrase|api[_-]?key|app[_-]?secret|client[_-]?secret|secret|device[_-]?token|_authToken)[\x22\x27]?\s*[:=]\s*[\x22\x27][a-zA-Z0-9_/.+=~-]{10,}[\x22\x27]|Bearer [a-zA-Z0-9_/.+=~-]{16,}',
    rb'(?i)(?:https?|postgres(?:ql)?|redis|mysql|mongodb(?:\+srv)?)://[a-z\d._-]+:[^/\s@]{2,}@',
]
RULES = [re.compile(p) for p in SUSPICIOUS]

def clean(body):
    """Catch escaped paths too. Never treat example domains as personal data."""
    for _ in range(5):
        if any(pattern.search(body) for pattern in RULES):
            return False
        normalized = unquote_to_bytes(body).replace(b"\\", b"/")
        if normalized == body:
            return True
        body = normalized
    return False
