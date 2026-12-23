"""Run unmodified Luaua integration suite and representative existing microbenchmarks."""
import csv
from pathlib import Path
import re
import subprocess
import sys

root = Path(__file__).resolve().parent
build = root / "build"
suffix = ".exe" if sys.platform == "win32" else ""
variants = {
  "stock": (build / "main", []),
  "off": (build / "records", []),
  "on": (build / "records", ["--fflags=DebugLuauRecords=true"]),
}
cases = [
  "AbsSum_math_abs", "Factorial", "LargeTableSum_loop_index", "MT_OOP_field_access",
  "TableFind_table_find", "TableInsertion_index_len", "TableIteration", "SqrtSum_math_sqrt",
]

def run(variant, native, suite):
  folder, flags = variants[variant]
  cwd = Path((folder / "source-dir.txt").read_text(encoding="utf-8"))
  folder = folder / "_deps/luaua-build"
  command = [folder / (("Luau.Conformance" if suite else "luau") + suffix), "-O2", *flags]
  if native:
    command.append("--codegen")
  if suite:
    # run.py exercises the branch-only case separately in both modes.
    command.extend(["--test-suite=Conformance", "--test-case-exclude=RecordArrays"])
  else:
    command.extend(f"bench/micro_tests/test_{name}.lua" for name in cases)
  return subprocess.run(command, cwd=cwd, text=True, capture_output=True, timeout=240)

if __name__ == "__main__":
  for native in (False, True):
    baseline = None
    for variant in variants:
      result = run(variant, native, True)
      (build / f"conformance-{variant}-{native}.log").write_text(result.stdout + result.stderr)
      failures = re.findall(r"ERROR: (.*)", result.stdout)
      summary = re.search(r"test cases:\s+(\d+) \|\s+(\d+) passed", result.stdout)
      if not summary or result.returncode not in (0, 1):
        raise RuntimeError("Conformance failed to finish")
      signature = (summary.groups(), failures)
      if baseline is None:
        baseline = signature
      elif baseline != signature:
        raise RuntimeError(f"Conformance mismatch for {variant}, native={native}")
      print(variant, native, summary.group(0), "failed assertions", len(failures), flush=True)
  measurements = build / "measurements"
  measurements.mkdir(exist_ok=True)
  with (measurements / "compat.csv").open("w", newline="") as file:
    writer = csv.writer(file, lineterminator="\n")
    writer.writerow(["mode", "variant", "pass", "case", "ms"])
    for rep in range(3):
      order = list(variants)
      for native in (False, True):
        for variant in order[rep:] + order[:rep]:
          result = run(variant, native, False)
          if result.returncode:
            raise RuntimeError(result.stderr)
          reports = re.findall(r"\|><\|(.*?)\|\|_\|\|", result.stdout)
          assert len(reports) == len(cases), result.stdout
          for name, report in zip(cases, reports):
            samples = report.split("|><|")[1:]
            assert samples
            for sample in samples:
              writer.writerow(["native" if native else "vm", variant, rep, name, float(sample)])
          file.flush()
