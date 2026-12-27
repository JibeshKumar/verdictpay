"""Test setup shared by all suites.

1. Pins the GenVM bundle used by genlayer-test direct mode to v0.2.16, the
   newest genlayerlabs/genvm release that ships ``genvm-universal.tar.xz`` and
   contains the ``py-genlayer:1jb45aa8...`` runner this contract declares.
   Without the pin, a clean machine resolves the "latest" release (v0.3.0-rcN),
   which has no universal bundle, and every test fails with HTTP 404.
   Override with GENVM_VERSION=<tag> if needed.

2. Windows compatibility shim for genlayer-test direct mode: the loader injects the
message context by pointing stdin at a temporary file and then deletes that
file while it is still open, which Windows refuses (WinError 32). On Windows we
defer the deletion to interpreter exit instead. Nothing changes elsewhere.
"""

import atexit
import os
import sys

from gltest.direct import sdk_loader as _sdk_loader

_PINNED_GENVM = os.environ.get("GENVM_VERSION", "v0.2.16")
_sdk_loader.get_latest_version = lambda: _PINNED_GENVM

if sys.platform == "win32":
    from gltest.direct import loader as _loader

    _pending: list[str] = []
    _orig_inject = _loader._inject_message_to_fd0

    def _inject_windows_safe(vm):
        real_unlink = os.unlink

        def lenient_unlink(path, *a, **kw):
            try:
                real_unlink(path, *a, **kw)
            except PermissionError:
                _pending.append(path)

        os.unlink = lenient_unlink
        try:
            return _orig_inject(vm)
        finally:
            os.unlink = real_unlink

    def _cleanup():
        for p in _pending:
            try:
                os.unlink(p)
            except OSError:
                pass

    atexit.register(_cleanup)
    _loader._inject_message_to_fd0 = _inject_windows_safe
