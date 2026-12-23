import { createProcessor } from '../../macro.js';

const el = id => document.getElementById(id);
const ecs = new URLSearchParams(location.search).has('ecs');
const folder = ecs ? 'ecs' : 'macros';
const moduleName = ecs ? 'ecs' : 'sum';
const names = ecs ? ['standalone.wat', 'stores.wat', 'world.wat', 'kernels.watm', 'workload.wat'] : ['guards.watm', 'sum.watm'];
const jump = el('jump');
const wat = el('wat');

async function load(name) {
  const response = await fetch('../' + folder + '/' + name);
  if (!response.ok) throw new Error('Cannot load ' + name + '. Run make ' + folder + '.');
  return new Uint8Array(await response.arrayBuffer());
}

function compare(label, text, bytes) {
  const actual = new TextEncoder().encode(text);
  if (actual.length !== bytes.length || actual.some((b, i) => b !== bytes[i])) {
    throw new Error('Browser and CLI differ for ' + label);
  }
}

async function main() {
  el('sample').textContent = ecs ? 'ECS kernel' : 'sum example';
  const expand = await createProcessor();
  const files = await Promise.all(names.map(async name => ({
    name: 'examples/' + folder + '/' + name,
    text: new TextDecoder('utf-8', { fatal: true }).decode(await load(name))
  })));

  // Check a failed expansion and recovery in the same browser instance.
  let failure;
  try {
    expand([{ name: 'example', text: '%macro test\n@missing\n%end\n%use test' }]);
  } catch (e) {
    failure = e;
  }
  if (failure?.code !== 18 || failure.line !== 2 || failure.trace[1]?.line !== 4) {
    throw new Error('Incorrect macro diagnostic');
  }

  const result = expand(files);
  const map = result.lines.map((trace, i) =>
    [i + 1, ...trace.flatMap(loc => [loc.file, loc.line])].join('\t') + '\n').join('');
  compare('WAT', result.wat, await load(moduleName + '.expanded.wat'));
  compare('line map', map, await load(moduleName + '.map'));

  const sources = new Map(files.map(f => [f.name, f.text.split(/\r?\n/)]));
  const code = result.wat.split('\n');
  let selected;
  function select(i, center = false) {
    if (selected) {
      selected.setAttribute('aria-pressed', 'false');
      selected.tabIndex = -1;
    }
    selected = wat.children[i];
    selected.tabIndex = 0;
    selected.setAttribute('aria-pressed', 'true');
    if (center) wat.scrollTop = selected.offsetTop - wat.firstChild.offsetTop - wat.clientHeight / 2;
    el('line').textContent = 'Line ' + (i + 1) + ' / ' + result.lines.length;
    el('trace').replaceChildren(...result.lines[i].map(({ file, line }, j) => {
      const row = document.createElement('li');
      const role = document.createElement('small');
      role.textContent = j ? 'Expanded here' : 'Source line';
      const location = document.createElement('b');
      location.textContent = file + ':' + line;
      const source = document.createElement('code');
      source.textContent = sources.get(file)[line - 1].trim() || '␤';
      row.append(role, location, source);
      return row;
    }));
    for (const option of jump.options) {
      if (Number(option.value) <= i) jump.value = option.value;
    }
  }

  jump.add(new Option('Start of module', '0'));
  result.lines.forEach((trace, i) => {
    const row = document.createElement('button');
    row.dataset.number = i + 1;
    row.textContent = code[i] || ' ';
    row.setAttribute('aria-label', 'Line ' + (i + 1) + ' ' + code[i]);
    row.tabIndex = -1;
    if (trace.length > 1) row.className = 'expanded';
    row.onclick = () => select(i);
    row.onkeydown = event => {
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
      event.preventDefault();
      const next = i + (event.key === 'ArrowDown' ? 1 : -1);
      if (next >= 0 && next < result.lines.length) {
        select(next);
        selected.focus();
      }
    };
    wat.append(row);
    const fn = code[i].match(/^\s*\(func (\$[^\s)]+)/);
    if (fn) jump.add(new Option(fn[1], String(i)));
  });
  jump.onchange = () => select(Number(jump.value), true);
  jump.disabled = false;
  select(result.lines.findIndex(trace => trace.length > 2), true);
  el('status').textContent = 'Pass · WAT and line map match the CLI';
  document.body.dataset.status = 'pass';
}

main().catch(error => {
  document.body.dataset.status = 'fail';
  el('status').textContent = error.message;
});
