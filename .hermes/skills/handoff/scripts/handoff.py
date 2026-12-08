#!/usr/bin/env python3
"""handoff — STATE-first project handoff command.

Writes only project/.ai/STATE.md (cursor, 5-field schema) and
project/.ai/SESSION_LOG.md (journal, appended unconditionally).
Never calls finish-wave, never writes wiki handoffs, no network.
"""

import argparse
import datetime
import fcntl
import glob
import os
import shutil
import sys
import tempfile

TEMPLATE = os.path.expanduser("~/.ai/templates/STATE.md")
SESSION_TEMPLATE = os.path.expanduser("~/.ai/templates/SESSION_LOG.md")
WIKI_HANDOFFS = os.path.expanduser("~/wiki/operational/handoffs")


def fail(msg: str, code: int = 1) -> None:
    print(f"handoff: error: {msg}", file=sys.stderr)
    sys.exit(code)


def find_state_root(start: str | None = None) -> tuple[str | None, str | None]:
    """Walk upward from start until .ai/STATE.md is found."""
    cwd = os.path.abspath(start or os.getcwd())
    while True:
        state_path = os.path.join(cwd, ".ai", "STATE.md")
        if os.path.isfile(state_path):
            return cwd, state_path
        parent = os.path.dirname(cwd)
        if parent == cwd:
            return None, None
        cwd = parent


def read_file(path: str) -> str:
    with open(path, "r", encoding="utf-8") as f:
        return f.read()


def make_backup_path(path: str) -> str:
    """Return a collision-safe backup path for an existing file."""
    directory = os.path.dirname(path)
    base = os.path.basename(path)
    ts = datetime.datetime.now().strftime("%Y%m%d-%H%M%S-%f")
    candidate = os.path.join(directory, f"{base}.bak-{ts}")
    if not os.path.exists(candidate):
        return candidate

    # Extremely defensive fallback for unusual filesystems / clocks.
    counter = 1
    while True:
        numbered = os.path.join(directory, f"{base}.bak-{ts}-{counter}")
        if not os.path.exists(numbered):
            return numbered
        counter += 1


BAK_KEEP = 3


def atomic_write(path: str, content: str, backup: bool = True) -> None:
    """Write content atomically, backing up an existing file first.

    Backup rotation is capped at exactly BAK_KEEP per file.
    """
    path = os.path.abspath(path)
    directory = os.path.dirname(path)
    if backup and os.path.exists(path):
        bak = make_backup_path(path)
        shutil.copy2(path, bak)
        backups = sorted(
            glob.glob(os.path.join(directory, f"{os.path.basename(path)}.bak-*")),
            key=os.path.getmtime,
        )
        for old in backups[:-BAK_KEEP]:
            try:
                os.unlink(old)
            except OSError:
                pass
    fd, tmp = tempfile.mkstemp(
        dir=directory, prefix=f".{os.path.basename(path)}.tmp-"
    )
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(content)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
    except Exception:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def validate_canonical(state_text: str, action: str) -> None:
    """Fail closed if STATE.md does not look like the canonical schema."""
    if "# Project State" not in state_text:
        fail(
            f"{action}: STATE.md is missing '# Project State'. "
            "Only the canonical STATE.md format is supported."
        )
    if "## Next Recommended Action" not in state_text:
        fail(
            f"{action}: STATE.md is missing '## Next Recommended Action'. "
            "Only the canonical STATE.md format is supported."
        )


def replace_next_action(state_text: str, next_text: str) -> str:
    """Replace the content under ## Next Recommended Action."""
    lines = state_text.splitlines()
    out: list[str] = []
    i = 0
    n = len(lines)
    found = False
    while i < n:
        line = lines[i]
        if line.strip() == "## Next Recommended Action":
            found = True
            out.append(line)
            i += 1
            while i < n and not lines[i].startswith("## "):
                i += 1
            out.append(next_text)
            out.append("")
            continue
        out.append(line)
        i += 1
    if not found:
        fail("STATE.md section '## Next Recommended Action' disappeared during edit.")
    return "\n".join(out).rstrip() + "\n"


def append_session_log(
    log_text: str | None,
    summary: str,
    next_text: str,
    gate: str | None,
    provenance: str | None,
    mode: str,
    knowledge: str | None = None,
) -> str:
    ts = datetime.datetime.now().strftime("%Y-%m-%d %H:%M")
    block = [
        "",
        f"## {ts} — handoff {mode}",
        "",
        f"- Summary: {summary}",
        f"- Next: {next_text}",
    ]
    if provenance is not None:
        block.append(f"- Provenance: {provenance}")
    if gate is not None:
        block.append(f"- Gate: {gate}")
    if knowledge is not None:
        block.append(f"- knowledge: {knowledge}")
    block.append("")
    if log_text is None:
        log_text = "# Session Log\n"
    return log_text.rstrip() + "\n" + "\n".join(block) + "\n"


def cmd_doctor(_args: argparse.Namespace) -> int:
    cwd = os.getcwd()
    root, state_path = find_state_root()
    print(f"cwd: {cwd}")
    if root:
        print(f"project root: {root}")
        print(f"STATE.md: {state_path}")
        session_exists = os.path.isfile(os.path.join(root, ".ai", "SESSION_LOG.md"))
        print(f"SESSION_LOG.md exists: {session_exists}")
        print(f"wiki handoffs path: {WIKI_HANDOFFS} (untouched)")
        return 0
    print("project root: not found (no .ai/STATE.md in current directory or ancestors)")
    print(f"wiki handoffs path: {WIKI_HANDOFFS} (untouched)")
    return 1


def cmd_status(_args: argparse.Namespace) -> int:
    root, state_path = find_state_root()
    if not root:
        fail("status: no .ai/STATE.md found in current directory or ancestors", code=1)
    print(read_file(state_path))
    return 0


CURSOR_FIELDS = (
    # Emit order: Mode & Gate and Next Recommended Action are hoisted first so
    # a prefix cut can never truncate them. Same contract as ~/.ai/bin/state-hook.
    "## Mode & Gate",
    "## Next Recommended Action",
    "## Purpose",
    "## Invariants",
    "## Truth Sources",
)


def _extract_section(lines: list[str], header: str) -> list[str]:
    out: list[str] = []
    capture = False
    for ln in lines:
        if ln == header:
            capture = True
            out.append(ln)
            continue
        if ln.startswith("## "):
            capture = False
        elif capture:
            out.append(ln)
    return out


def cmd_render(_args: argparse.Namespace) -> int:
    """Emit the 5-field cursor text for the nearest .ai/STATE.md.

    Called BY ~/.ai/bin/state-hook (bash->python direction only). Prints the
    joined field sections, or the whole file when no schema field matches
    (noncanonical fallback). Exits non-zero with no output when no STATE.md —
    the caller's bash path is the fallback.
    """
    root, state_path = find_state_root()
    if not root:
        return 1
    text = read_file(state_path)
    lines = text.splitlines()
    parts = []
    for h in CURSOR_FIELDS:
        sec = _extract_section(lines, h)
        # bash $(...) capture strips trailing blank lines per section — mirror it
        while sec and sec[-1] == "":
            sec.pop()
        if sec:
            parts.append("\n".join(sec))
    if parts:
        sys.stdout.write("\n".join(parts))
    else:
        sys.stdout.write(text)
    return 0


def cmd_init(args: argparse.Namespace) -> int:
    if not args.project:
        fail("init: --project is required")
    if not args.yes:
        fail("init: --yes is required to confirm")
    root = os.path.abspath(args.root) if args.root else os.getcwd()
    ai_dir = os.path.join(root, ".ai")
    state_path = os.path.join(ai_dir, "STATE.md")
    if os.path.exists(state_path):
        fail(f"init: STATE.md already exists at {state_path}; refusing to overwrite")
    if not os.path.isfile(TEMPLATE):
        fail(f"init: template not found: {TEMPLATE}")

    os.makedirs(ai_dir, exist_ok=True)
    template_text = read_file(TEMPLATE)
    placeholder = "[Short description of the project]"
    if placeholder in template_text:
        state_text = template_text.replace(placeholder, args.project, 1)
    else:
        state_text = template_text
    atomic_write(state_path, state_text, backup=False)
    print(f"initialized STATE.md at {state_path} for project '{args.project}'")
    return 0


def project_lock(root: str):
    """Acquire an exclusive flock on the project's .ai/ directory fd."""
    ai_dir = os.path.join(root, ".ai")
    fd = os.open(ai_dir, os.O_RDONLY)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX)
    except OSError as e:
        os.close(fd)
        fail(f"could not acquire lock on {ai_dir}: {e}")
    return fd


def release_lock(fd: int) -> None:
    try:
        fcntl.flock(fd, fcntl.LOCK_UN)
    finally:
        os.close(fd)


def write_handoff(
    mode: str,
    summary: str,
    next_text: str,
    gate: str | None,
    provenance: str | None,
    knowledge: str | None = None,
) -> int:
    root, state_path = find_state_root()
    if not root:
        fail(f"{mode}: no .ai/STATE.md found in current directory or ancestors")

    lock_fd = project_lock(root)
    try:
        state_text = read_file(state_path)
        validate_canonical(state_text, mode)

        # update and close both reconcile the live cursor: STATE.md stays a
        # pure 5-field cursor (Next is rewritten in place, nothing appended);
        # SESSION_LOG.md is the journal and is appended unconditionally.
        # flock serializes concurrent writers. Last writer wins on Next —
        # that is the operational-cursor contract
        # (~/.ai/contracts/HANDOFF.md: close has the same write rules as update).
        if mode in ("update", "close"):
            state_text = replace_next_action(state_text, next_text)

        # Never exit non-zero on STATE size — warn only.
        line_count = len(state_text.splitlines())
        if line_count > 150:
            print(
                f"handoff: warn: STATE.md is {line_count} lines (>150); "
                "journal-class content belongs in SESSION_LOG.md",
                file=sys.stderr,
            )

        atomic_write(state_path, state_text)

        log_path = os.path.join(root, ".ai", "SESSION_LOG.md")
        log_text: str | None = None
        if os.path.exists(log_path):
            log_text = read_file(log_path)
        elif os.path.isfile(SESSION_TEMPLATE):
            log_text = read_file(SESSION_TEMPLATE)
        new_log = append_session_log(
            log_text, summary, next_text, gate, provenance, mode, knowledge
        )
        atomic_write(log_path, new_log)
    finally:
        release_lock(lock_fd)

    print(f"{mode}d STATE.md at {state_path}; appended SESSION_LOG.md")
    return 0


def _deprecation_note(args: argparse.Namespace) -> None:
    if getattr(args, "log", False):
        print(
            "handoff: note: --log is deprecated; SESSION_LOG.md is appended "
            "unconditionally (flag accepted as a no-op)",
            file=sys.stderr,
        )


def cmd_update(args: argparse.Namespace) -> int:
    _deprecation_note(args)
    return write_handoff(
        "update",
        args.summary,
        args.next,
        args.gate,
        args.provenance,
    )


def cmd_close(args: argparse.Namespace) -> int:
    _deprecation_note(args)
    return write_handoff(
        "close",
        args.summary,
        args.next,
        args.gate,
        args.provenance,
        knowledge=args.knowledge,
    )


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="handoff",
        description="STATE-first project handoff. Local filesystem only.",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    sub.add_parser("doctor", help="read-only project state health check")
    sub.add_parser("status", help="read-only display of nearest .ai/STATE.md")
    sub.add_parser("render", help="emit the 5-field cursor (used by state-hook)")

    init_p = sub.add_parser("init", help="create .ai/STATE.md from template")
    init_p.add_argument("--project", required=True, help="project display name")
    init_p.add_argument("--yes", action="store_true", required=True,
                        help="confirm intent to create STATE.md")
    init_p.add_argument("--root", default=None,
                        help="target root directory (default: $PWD)")

    update_p = sub.add_parser("update", help="update .ai/STATE.md")
    update_p.add_argument("--summary", required=True)
    update_p.add_argument("--next", required=True)
    update_p.add_argument("--gate", default=None)
    update_p.add_argument("--provenance", default=None)
    update_p.add_argument("--log", action="store_true",
                          help="deprecated no-op: SESSION_LOG.md is always appended")

    close_p = sub.add_parser("close", help="close current session in .ai/STATE.md")
    close_p.add_argument("--summary", required=True)
    close_p.add_argument("--next", required=True)
    close_p.add_argument("--gate", required=True)
    close_p.add_argument("--provenance", default=None)
    close_p.add_argument("--log", action="store_true",
                         help="deprecated no-op: SESSION_LOG.md is always appended")
    close_p.add_argument("--knowledge", default=None,
                         help="record knowledge promotion decision in the log "
                              "entry: none|<path>")

    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    dispatch = {
        "doctor": cmd_doctor,
        "status": cmd_status,
        "init": cmd_init,
        "update": cmd_update,
        "close": cmd_close,
        "render": cmd_render,
    }
    return dispatch[args.command](args)


if __name__ == "__main__":
    sys.exit(main())
