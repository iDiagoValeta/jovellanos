#!/opt/uv/ine-mcp/bin/python -I
"""Starts the INE MCP server inside a Landlock sandbox (Linux 5.13+, no privileges needed).

The server runs as the same user as the Node process that spawns it, so without a sandbox it could
read that process's secrets: /proc/<parent>/environ, its memory, the model API key file. Landlock
restricts this process and everything it executes to the paths below; a sandboxed process also
cannot ptrace (and so cannot read /proc/<pid>/environ or /proc/<pid>/mem of) any process outside
its sandbox. Where the kernel supports it (Landlock ABI 4+), outgoing TCP is limited to port 443.

    sandbox.py [--mode=M] <program> [args...]   apply the sandbox, then exec the program
    sandbox.py --check [path...]     apply it and show that the parent's environment and the
                                     given files are out of reach (exit 0 when they all are)
    sandbox.py --status              say in one line whether this kernel can enforce it

--mode=required (the default) fails closed: if the kernel cannot enforce the sandbox, the server
does not start. --mode=auto runs the server without it in that case, after a warning on stderr:
Docker Desktop's virtual machine and some hosts lack Landlock, and on a machine of your own the
server only shares the container with your own key.
"""

import ctypes
import os
import sys

SYS_CREATE_RULESET, SYS_ADD_RULE, SYS_RESTRICT_SELF = 444, 445, 446  # same on x86_64 and arm64
CREATE_RULESET_VERSION = 1
RULE_PATH_BENEATH, RULE_NET_PORT = 1, 2
PR_SET_NO_NEW_PRIVS = 38

EXECUTE, WRITE_FILE, READ_FILE, READ_DIR = 1 << 0, 1 << 1, 1 << 2, 1 << 3
REMOVE_DIR, REMOVE_FILE, MAKE_CHAR, MAKE_DIR = 1 << 4, 1 << 5, 1 << 6, 1 << 7
MAKE_REG, MAKE_SOCK, MAKE_FIFO, MAKE_BLOCK, MAKE_SYM = 1 << 8, 1 << 9, 1 << 10, 1 << 11, 1 << 12
REFER, TRUNCATE, IOCTL_DEV = 1 << 13, 1 << 14, 1 << 15
NET_BIND_TCP, NET_CONNECT_TCP = 1 << 0, 1 << 1
SCOPE_ABSTRACT_UNIX_SOCKET, SCOPE_SIGNAL = 1 << 0, 1 << 1

READ = READ_FILE | READ_DIR
READ_EXEC = READ | EXECUTE
READ_WRITE = READ | WRITE_FILE | REMOVE_DIR | REMOVE_FILE | MAKE_DIR | MAKE_REG | MAKE_SYM | REFER | TRUNCATE
# What the server may touch. Everything else, /proc of other processes and /run/secrets included,
# is denied. /proc/self is resolved now, to this process, which keeps its pid across exec.
RULES = [
    ("/opt/uv", READ_EXEC),
    ("/usr", READ_EXEC),
    ("/lib", READ_EXEC),
    ("/lib64", READ_EXEC),
    ("/etc", READ),
    ("/dev", READ | WRITE_FILE | IOCTL_DEV),
    ("/tmp", READ_WRITE),
    ("/proc/self", READ),
]
ALLOWED_TCP_PORTS = [443]

libc = ctypes.CDLL(None, use_errno=True)
libc.syscall.restype = ctypes.c_long


class RulesetAttr(ctypes.Structure):
    _fields_ = [("fs", ctypes.c_uint64), ("net", ctypes.c_uint64), ("scoped", ctypes.c_uint64)]


class PathBeneathAttr(ctypes.Structure):
    _pack_ = 1
    _fields_ = [("allowed_access", ctypes.c_uint64), ("parent_fd", ctypes.c_int32)]


class NetPortAttr(ctypes.Structure):
    _fields_ = [("allowed_access", ctypes.c_uint64), ("port", ctypes.c_uint64)]


def fail(message):
    sys.stderr.write(f"ine-mcp sandbox: {message}\n")
    sys.exit(1)


def syscall(*args):
    result = libc.syscall(*args)
    if result < 0:
        raise OSError(ctypes.get_errno(), os.strerror(ctypes.get_errno()))
    return result


def landlock_abi():
    """The kernel's Landlock ABI version, or the reason it has none."""
    try:
        return syscall(SYS_CREATE_RULESET, None, ctypes.c_size_t(0), ctypes.c_uint32(CREATE_RULESET_VERSION)), None
    except OSError as e:
        return None, e.strerror


def apply():
    abi, reason = landlock_abi()
    if abi is None:
        fail(f"Landlock is not available ({reason}); refusing to start unsandboxed")
    fs = (1 << 13) - 1  # ABI 1 rights
    if abi >= 2:
        fs |= REFER
    if abi >= 3:
        fs |= TRUNCATE
    if abi >= 5:
        fs |= IOCTL_DEV
    attr = RulesetAttr(fs=fs)
    size = 8
    if abi >= 4:
        attr.net = NET_BIND_TCP | NET_CONNECT_TCP
        size = 16
    if abi >= 6:
        attr.scoped = SCOPE_ABSTRACT_UNIX_SOCKET | SCOPE_SIGNAL
        size = 24
    ruleset = syscall(SYS_CREATE_RULESET, ctypes.byref(attr), ctypes.c_size_t(size), ctypes.c_uint32(0))
    for path, access in RULES:
        try:
            fd = os.open(path, os.O_PATH | os.O_CLOEXEC)
        except FileNotFoundError:
            continue
        try:
            rule = PathBeneathAttr(allowed_access=access & fs, parent_fd=fd)
            syscall(SYS_ADD_RULE, ruleset, RULE_PATH_BENEATH, ctypes.byref(rule), ctypes.c_uint32(0))
        finally:
            os.close(fd)
    if abi >= 4:
        for port in ALLOWED_TCP_PORTS:
            rule = NetPortAttr(allowed_access=NET_CONNECT_TCP, port=port)
            syscall(SYS_ADD_RULE, ruleset, RULE_NET_PORT, ctypes.byref(rule), ctypes.c_uint32(0))
    if libc.prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) != 0:
        fail("could not set no_new_privs")
    syscall(SYS_RESTRICT_SELF, ruleset, ctypes.c_uint32(0))
    os.close(ruleset)
    return abi


def check(paths):
    # Every other process of the container, listed before the sandbox hides /proc.
    others = sorted({int(p) for p in os.listdir("/proc") if p.isdigit()} - {os.getpid()})
    abi = apply()
    print(f"Landlock ABI {abi}: sandbox applied")
    targets = [f"/proc/{pid}/{entry}" for pid in others for entry in ("environ", "mem")] + paths
    exposed = 0
    for target in targets:
        try:
            with open(target, "rb") as f:
                f.read(1)
            print(f"READABLE  {target}")
            exposed += 1
        except OSError as e:
            print(f"denied    {target} ({e.strerror})")
    sys.exit(1 if exposed else 0)


def status():
    abi, reason = landlock_abi()
    if abi is None:
        print(f"ine-mcp sandbox: Landlock is not available here ({reason}); the INE MCP server runs "
              "unsandboxed with --mode=auto and does not start with --mode=required")
    else:
        print(f"ine-mcp sandbox: Landlock ABI {abi}; the INE MCP server runs sandboxed")
    sys.exit(0)


def main():
    args = sys.argv[1:]
    if args[:1] == ["--check"]:
        check(args[1:])
    if args[:1] == ["--status"]:
        status()
    mode = "required"
    if args and args[0].startswith("--mode="):
        mode = args.pop(0).removeprefix("--mode=")
        if mode not in ("required", "auto"):
            fail(f"unknown --mode={mode} (required or auto)")
    if not args:
        fail("usage: sandbox.py [--mode=required|auto] <program> [args...] | --check [path...] | --status")
    if mode == "auto" and landlock_abi()[0] is None:
        sys.stderr.write("ine-mcp sandbox: Landlock is not available; running the server without it\n")
    else:
        apply()
    os.execv(args[0], args)


if __name__ == "__main__":
    main()
