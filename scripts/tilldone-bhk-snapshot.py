#!/usr/bin/env python3
"""Re-observe with the selected BHK source's actual local snapshot contract.

The Node adapter pins this checkout's Python-source bytes before invoking the
delivery CLI and rechecks them before accepting completion. No remote collector
or caller-selected Python expression is available through this fixed helper.
"""
from pathlib import Path
import json
import subprocess
import sys


def main():
    if len(sys.argv) != 4:
        raise ValueError('expected BHK root, repository and captured declaration')
    root, repo, operator = (Path(value) for value in sys.argv[1:])
    sys.path.insert(0, str(root / 'v3.5' / 'scripts'))
    from bind_session_delivery import read_json
    from session_delivery import Collector, declaration

    collector = Collector(repo, network=False)
    snapshot = collector.snapshot(declaration(read_json(operator)))
    print(json.dumps({'version': 1, 'ok': True, 'snapshot': snapshot,
                      'receipts': collector.receipts}, sort_keys=True))


if __name__ == '__main__':
    try:
        main()
    except (ValueError, OSError, subprocess.SubprocessError, ImportError,
            RecursionError, TypeError, KeyError) as error:
        print(json.dumps({'version': 1, 'ok': False, 'errors': [str(error)]}))
        sys.exit(2)
