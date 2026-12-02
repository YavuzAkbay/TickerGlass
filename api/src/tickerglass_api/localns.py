"""The namespace of imported symbols, `LOCAL:<NAME>` (docs/design/local-bars.md). Anything
with the prefix belongs to this instance and never reaches an upstream provider, whether or
not the rest of it is a valid name."""

import re

LOCAL_PREFIX = "LOCAL:"
MAX_LOCAL_SYMBOL_LEN = 32
#: A full imported symbol, upper case.
_LOCAL_SYMBOL = re.compile(r"LOCAL:[A-Z0-9]+(?:[._-][A-Z0-9]+)*")


def is_local(symbol: str) -> bool:
    """True for every symbol in the local namespace, in any case."""
    return symbol.strip().upper().startswith(LOCAL_PREFIX)


def is_local_symbol(symbol: str) -> bool:
    """True for a well-formed imported symbol (upper case)."""
    return len(symbol) <= MAX_LOCAL_SYMBOL_LEN and _LOCAL_SYMBOL.fullmatch(symbol) is not None
