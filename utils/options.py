"""Read the selected Clang's advertised options without a curated flag list."""

import os
import re
import shutil
import subprocess


class ClangOptions:
    def __init__(self, compiler):
        self.compiler = shutil.which(compiler)
        if self.compiler is None:
            raise ValueError(f"compiler executable not found: {compiler}")
        self.compiler = os.path.abspath(self.compiler)

    def _query(self, arguments):
        command = [self.compiler, *arguments]
        result = subprocess.run(command, input="", text=True, encoding="utf-8",
                                capture_output=True, timeout=30, check=True)
        return {"command": command, "stdout": result.stdout, "stderr": result.stderr}

    @staticmethod
    def _parse(text, scope):
        options = []
        for line in text.splitlines():
            if re.match(r"^  -\S", line):
                spelling = line.strip().split()[0]
                options.append({"name": spelling.split("=", 1)[0].rstrip(","),
                                "scope": scope, "help": line.strip()})
            elif options and line.startswith("    "):
                options[-1]["help"] += "\n" + line.strip()
        return options

    def read(self):
        probes = {
            "driver": ["--help-hidden"],
            "frontend": ["-cc1", "--help"],
            "llvm": ["-x", "c", "-c", "-", "-o", os.devnull, "-mllvm", "--help-hidden"],
        }
        sources, options = {}, []
        for scope, arguments in probes.items():
            source = self._query(arguments)
            entries = self._parse(source["stdout"], scope)
            if not entries:
                raise ValueError(f"no {scope} options found in {self.compiler} help output")
            sources[scope] = source
            options.extend(entries)
        return {"compiler": self.compiler, "version": self._query(["--version"])["stdout"].strip(),
                "options": options, "sources": sources}
