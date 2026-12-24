"""Time fixed clients on private, single-CPU server instances."""
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time


def execute(*argv):
    subprocess.run(argv, check=True, stdout=subprocess.DEVNULL)


def timed(*argv):
    start = time.perf_counter()
    execute(*argv)
    return time.perf_counter() - start


def redis(build, clients, command, cases):
    # Relative Unix socket names avoid the path limit in long session directories.
    server = subprocess.Popen(
        [build / "src/redis-server", "--port", "0", "--unixsocket", "r.sock",
         "--save", "", "--appendonly", "no"], stdout=subprocess.DEVNULL)
    try:
        for _ in range(500):
            if Path("r.sock").exists():
                break
            if server.poll() is not None:
                raise RuntimeError("Redis failed to start")
            time.sleep(0.01)
        elapsed = 0
        for case in cases:
            execute(clients / "redis-cli", "-s", "r.sock", "FLUSHALL", "SYNC")
            args = command.format(socket="r.sock", case=case).split()
            elapsed += timed(clients / args[0], *args[1:])
        return elapsed
    finally:
        server.terminate()
        server.wait()


def postgres(build, clients, command, cases):
    binaries = build / "dist/bin"
    data = Path.cwd() / "data"
    os.environ.update(PGDATA=str(data), PGDATABASE="postgres", PGHOST="/proc/self/cwd")
    execute(binaries / "initdb", "--no-locale", "-A", "trust", "--no-sync")
    # Postgres changes cwd to PGDATA. Clients use the same short socket directory.
    os.chdir(data)
    execute(binaries / "pg_ctl", "-o", "-c listen_addresses='' -k /proc/self/cwd -F",
            "-l", "server.log", "-w", "start")
    try:
        elapsed = 0
        for case in cases:
            script, scale = case.rsplit("-", 1)
            execute(clients / "pgbench", "-i", "-s", scale)
            args = command.format(transaction=script).split()
            elapsed += timed(clients / args[0], *args[1:])
        return elapsed
    finally:
        execute(binaries / "pg_ctl", "-m", "fast", "-w", "stop")


if __name__ == "__main__":
    name, build, clients, command, *cases = sys.argv[1:]
    run = {"postgres": postgres, "redis": redis}[name]
    with tempfile.TemporaryDirectory() as scratch:
        os.chdir(scratch)
        try:
            print(run(Path(build), Path(clients), command, cases))
        finally:
            os.chdir("/")
