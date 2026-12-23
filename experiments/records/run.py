"""Build and check the standalone experiment. Run in a C++ developer shell."""
from pathlib import Path
import argparse
import os
import subprocess
import sys

root = Path(__file__).resolve().parent
suffix = ".exe" if os.name == "nt" else ""
release = root / "build/records"


def run(*args, **kw):
  subprocess.run(args, check=True, **kw)


def build():
  for stock in (True, False):
    out = "build/main" if stock else release
    run("cmake", "-S", ".", "-B", out, "-G", "Ninja", "-DCMAKE_BUILD_TYPE=Release",
        "-DRECORDS_STOCK=" + ("ON" if stock else "OFF"))
    targets = ["Luau.Repl.CLI", "Luau.Conformance"]
    if not stock:
      targets.extend(["Luau.Analyze.CLI", "record-bench"])
    run("cmake", "--build", out, "--target", *targets)


def check():
  tools = release / "_deps/luaua-build"
  cli = tools / ("luau" + suffix)
  analyzer = tools / ("luau-analyze" + suffix)
  for mode in ([], ["--codegen"]):
    run(tools / ("Luau.Conformance" + suffix), "-O2", "--test-case=RecordArrays", *mode)
  flag = "--fflags=DebugLuauRecords=true"
  off = root / "build/disabled.luau"
  off.write_text("assert(record == nil)\n")
  run(cli, off)
  for args in (["-O0", flag], ["-O2", flag], ["-O2", "--codegen-cold", flag],
               ["-O2", "--codegen-cold", flag + ",DebugLuauRecordHelpersOnly=true"]):
    run(cli, *args, "check.luau")
  run(analyzer, flag, "typed.luau")
  run(cli, flag, "--codegen-cold", "typed.luau")
  negative = root / "build/negative.luau"
  negative.write_text(Path("typed.luau").read_text() +
                      "\nrows[0].active = 7\nrows[0].typo = 4\nrows[0] = rows[1]\n")
  result = subprocess.run([analyzer, flag, negative], capture_output=True, text=True)
  output = result.stderr + result.stdout
  if not result.returncode or not all(s in output for s in ("boolean", "typo", "read-only")):
    raise RuntimeError("Missing type diagnostics\n" + output)
  print("Analyzer positive and negative checks passed")


if __name__ == "__main__":
  os.chdir(root)
  parser = argparse.ArgumentParser(description=__doc__)
  parser.add_argument("--measure", action="store_true", help="write fresh results to build/measurements")
  parser.add_argument("--no-build", action="store_true", help="use existing executables")
  args = parser.parse_args()
  if not args.no_build:
    build()
  check()
  if args.measure:
    measurements = root / "build/measurements"
    measurements.mkdir(exist_ok=True)

    def measure(name):
      with (measurements / name).open("wb") as output:
        run(release / ("record-bench" + suffix), stdout=output)

    measure("samples.csv")
    run(sys.executable, "compat.py")
    measure("repeat.csv")
    run(sys.executable, "report.py")
    print("Results written to", measurements / "RESULTS.md")
