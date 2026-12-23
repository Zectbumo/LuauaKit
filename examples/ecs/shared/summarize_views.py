"""Summarize CSV downloads for a local SDL checkout or the view-only experiment."""
import argparse
import csv
from glob import glob
from statistics import mean, median


def read_run(filename, variant='view'):
  samples = {}
  with open(filename, newline='', encoding='utf-8-sig') as stream:
    for row in csv.DictReader(stream):
      key = row['path'], int(row['round'])
      if key in samples:
        raise ValueError(f'Duplicate sample in {filename}')
      # Rank integer nanoseconds at the same precision as profile.js.
      times = {k[:-3]: round(float(v) * 1000) for k, v in row.items() if k.endswith('_us')}
      times['acquisition'] = times['poll'] + times['prepare'] + times['surface']
      times['without_upload'] = times['render'] - times['upload']
      samples[key] = times
  expected = {(path + mode, i) for path in ('direct', 'sdl', variant)
              for mode in ('Wat', 'Script') for i in range(101)}
  if samples.keys() != expected:
    raise ValueError(f'Expected a complete ?compare={variant} download in {filename}')
  return samples


def paired(samples, mode, stage, variant='view'):
  def delta(i, field):
    return samples[variant + mode, i][field] - samples['sdl' + mode, i][field]

  rank = 'control_render' if stage == 'control_render' else 'render'
  kept = sorted(range(101), key=lambda i: delta(i, rank))[10:-10]
  stock = mean(samples['sdl' + mode, i][stage] for i in kept) / 1000
  saved = -mean(delta(i, stage) for i in kept) / 1000
  return stock, stock - saved, saved


def main():
  parser = argparse.ArgumentParser(description=__doc__)
  parser.add_argument('--local', action='store_true', help='Read ?compare=local downloads')
  parser.add_argument('files', nargs='+', help='CSV files or quoted glob patterns')
  args = parser.parse_args()
  files = set()
  for pattern in args.files:
    matches = glob(pattern)
    if not matches:
      parser.error(f'No files matched {pattern}')
    files.update(matches)
  variant = 'local' if args.local else 'view'
  runs = [read_run(name, variant) for name in sorted(files)]
  print(f'{len(runs)} loads, microseconds. Positive savings favor the {variant} build.')
  for mode in ('Wat', 'Script'):
    print(f'\n{mode:<17} {"Stock":>8} {variant.title():>8} {"Saved":>8} {"Min saved":>10} {"Max saved":>10} {"Wins":>5}')
    for stage in ('surface', 'poll', 'prepare', 'acquisition', 'fence', 'upload',
                  'without_upload', 'render', 'control_render'):
      stock, candidate, saved = zip(*(paired(run, mode, stage, variant) for run in runs))
      # Each control column is a separate median of the per-load results.
      summary = median if stage == 'control_render' else mean
      print(f'{stage:<17} {summary(stock):8.2f} {summary(candidate):8.2f} {summary(saved):8.2f}'
            f' {min(saved):10.2f} {max(saved):10.2f} {sum(x > 0 for x in saved):5d}')


if __name__ == '__main__':
  main()
