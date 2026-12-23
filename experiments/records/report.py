"""Derive all tables from the raw runs. No external packages."""
import csv
from collections import defaultdict
from pathlib import Path
from statistics import median, quantiles

root = Path(__file__).resolve().parent / "build/measurements"
lines = []
emit = lines.append


def read(name):
  with (root / name).open(newline="") as file:
    return list(csv.DictReader(file))


def table(headers):
  emit("")
  emit("| " + " | ".join(headers) + " |")
  emit("| " + " | ".join(["---"] + ["---:"]*(len(headers)-1)) + " |")


def row(*cells):
  emit("| " + " | ".join(map(str, cells)) + " |")


def stats(values):
  lo, mid, hi = quantiles(values, n=4, method="inclusive")
  return mid, lo, hi


def change(a, b):
  return f"{100*(a/b-1):+.1f}%"


def interval(values):
  mid, lo, hi = stats(values)
  return f"{mid:.2f} ({lo:.2f}–{hi:.2f})"


raw = read("samples.csv")
groups = defaultdict(list)
for r in raw:
  groups[int(r["n"]), r["mode"], r["kind"]].append(r)
assert len(groups) == 36 and all(len(g) == 12 for g in groups.values())
metrics = list(raw[0])[4:]
summary = {}
with (root / "summary.csv").open("w", newline="") as file:
  writer = csv.writer(file, lineterminator="\n")
  writer.writerow(["count", "mode", "kind", "metric", "median", "q1", "q3"])
  for group, rows in sorted(groups.items()):
    summary[group] = {}
    for m in metrics:
      result = stats([float(r[m]) for r in rows])
      summary[group][m] = result[0]
      writer.writerow([*group, m, *[round(v, 5) for v in result]])

emit("# Native Luaua measurements")
emit("")
emit("Median wall time in µs per pass. Parentheses show the middle 50% of 12 rounds. "
     "Signed percentages give the change in cost, so negative means a saving. "
     "See [method](../../README.md#measurement-method), [all quartiles](summary.csv) and [raw samples](samples.csv).")
emit("")
emit("The VM uses interpretation. Native runs use x64 code generation. Helpers use native code with inline "
     "record guards disabled. Tick excludes export. Combined runs both operations together.")
for n in (1000, 10000, 100000):
  emit(f"\n## {n:,} rows")
  table(["Execution", "Init", "Seq.", "Random", "Vector", "Conditional", "Mixed", "Tick", "Export", "Combined"])
  for mode in ("vm", "native", "helpers", "cpp"):
    for kind in ("tables", "classes", "buffer", "userdata", "records", "cpp"):
      key = n, mode, kind
      if key not in groups:
        continue
      title = mode + " " + kind if mode != "cpp" else "C++"
      row(title, *[interval([float(v[m]) for v in groups[key]]) if m == "tick_us"
                   else f"{summary[key][m]:.2f}" for m in metrics[6:]])
  emit("\n### Memory and collection")
  table(["Execution", "Live bytes", "Before GC, bytes", "First collection, µs", "Release GC, µs", "Native code, bytes"])
  for key in sorted(groups):
    if key[0] != n:
      continue
    d = summary[key]
    row(" ".join(key[1:]) if key[1] != "cpp" else "C++",
        *[f"{d[m]:,.2f}" if m.endswith("_us") else f"{d[m]:,.0f}" for m in metrics[:5]])
  emit("\n### Record cost relative to each baseline")
  table(["Baseline", "Live bytes", "Init", "Seq.", "Random", "Vector", "Conditional", "Mixed", "Tick", "Combined"])
  for key in sorted(groups):
    if key[0] != n or (key[1] != "helpers" and key[2] == "records"):
      continue
    rec = summary[n, "vm" if key[1] == "vm" else "native", "records"]
    row(" ".join(key[1:]) if key[1] != "cpp" else "C++",
        *[change(rec[m], summary[key][m]) for m in ["live_bytes", *metrics[6:13], "tick_export_us"]])

emit("\n## Separate validation run")
emit("\nIndependent 12-round process, identical workload. See [all repeat samples](repeat.csv). "
     "The primary tables above exclude this repeat to keep process variation visible.")
repeat = defaultdict(list)
for r in read("repeat.csv"):
  repeat[int(r["n"]), r["mode"], r["kind"]].append(float(r["tick_us"]))
assert repeat.keys() == groups.keys() and all(len(v) == 12 for v in repeat.values())
counts = (1000, 10000, 100000)
table(["Execution", *[f"{n:,} rows, tick µs" for n in counts]])
for mode, kind in sorted(set(k[1:] for k in repeat)):
  row(mode + " " + kind if mode != "cpp" else "C++", *[interval(repeat[n, mode, kind]) for n in counts])

emit("\n## Existing programs")
emit("\nUnmodified microbenchmarks in ms. Each cell pools the results reported by three processes. "
     "The percentages compare each feature branch median to stock. See [raw times](compat.csv).")
comp = defaultdict(list)
for r in read("compat.csv"):
  comp[r["mode"], r["case"], r["variant"]].append(float(r["ms"]))
assert len(comp) == 48 and all(len(v) == 69 for v in comp.values())
table(["Mode and case", "Stock", "Off", "Off Δ", "On", "On Δ"])
for mode, case in sorted(set(k[:2] for k in comp)):
  base, off, on = (comp[mode, case, v] for v in ("stock", "off", "on"))
  row(mode + " " + case, interval(base), interval(off), change(median(off), median(base)),
      interval(on), change(median(on), median(base)))
(root / "RESULTS.md").write_text("\n".join(lines) + "\n", encoding="utf-8", newline="\n")
