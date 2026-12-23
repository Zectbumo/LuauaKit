import { check } from '../check.js';
import { samples } from '../bench.js';

const phases = {
  map: 'Map and unmap',
  encoder: 'Acquire command encoder',
  poll: 'Poll completion fences',
  prepare: 'Other pre-acquire work',
  surface: 'Acquire texture and view',
  upload: 'Upload records',
  begin: 'Begin render pass',
  bind: 'Bind pipeline and storage',
  draw: 'Encode draw',
  end: 'End render pass',
  submit: 'Finish and queue submit',
  fence: 'Register completion fence',
  cleanup: 'Post-submit cleanup',
  host: 'Host calls and return'
};

// SDL acquires its command buffer and surface before the copy pass.
// Direct WebGPU uploads first. Both arrays contain consecutive boundaries
// in milliseconds from the same performance clock. No GPU waits are added.
export function recordProfile(path, sdl, start, end, first) {
  const t = path.marks;
  const span = i => (t[i + 1] - t[i]) * 1000;
  const render = (end - start) * 1000 - path.lastTick;
  const stages = {
    map: sdl ? (t[9] - start) * 1000 - path.lastTick : 0,
    encoder: span(sdl ? 0 : 1),
    poll: sdl ? t[14] * 1000 : 0,
    prepare: sdl ? (t[10] - t[1] - t[14]) * 1000 : 0,
    surface: sdl ? (t[2] - t[10]) * 1000 : span(2),
    upload: span(sdl ? 2 : 0),
    begin: span(3),
    // SDL defers binding until SDL_DrawGPUPrimitives. Attribute that work
    // to binding until the backend actually calls wgpuRenderPassEncoderDraw.
    bind: sdl ? (t[11] - t[4]) * 1000 : span(4),
    draw: sdl ? (t[6] - t[11]) * 1000 : span(5),
    end: span(6),
    submit: sdl ? (t[12] - t[7]) * 1000 : span(7),
    fence: sdl ? span(12) : 0,
    cleanup: sdl ? (t[8] - t[13]) * 1000 : 0,
    host: (end - t[8]) * 1000 + (sdl ? (t[0] - t[9]) * 1000 : (t[0] - start) * 1000 - path.lastTick)
  };
  const values = Object.values(stages);
  check(values.every(v => v >= -0.001), 'Non-monotonic stage clock');
  check(Math.abs(values.reduce((a, b) => a + b) - render) < 0.001, 'Incomplete profile');
  path.profiles.push({ first, tick: path.lastTick, ...stages, render });
}

// Trim by the paired total, never by each stage. This keeps the breakdown
// additive and prevents a single scheduling stall from dominating the mean.
function summarize([direct, sdl], field) {
  // Rank at CSV precision. Equal readings retain sample order even if
  // subtracting floating-point timestamps produced tiny rounding errors.
  const ns = value => Math.round(value * 1000);
  const delta = i => ns(sdl[field][i]) - ns(direct[field][i]);
  const order = Array.from({ length: samples }, (_, i) => i);
  order.sort((i, j) => delta(i) - delta(j));
  const cut = Math.floor(samples / 10);
  const kept = order.slice(cut, samples - cut);
  return read => {
    const mean = path => kept.reduce((sum, i) => sum + read(path, i), 0) / kept.length;
    const a = mean(direct);
    const b = mean(sdl);
    return [a, b, b - a];
  };
}

function exportProfiles(paths) {
  const keys = ['tick', ...Object.keys(phases), 'render'];
  const rows = [['path', 'round', 'first', 'control_tick_us', 'control_render_us',
    ...keys.map(k => k + '_us')]];
  for (const path of paths) {
    path.profiles.forEach((p, i) => rows.push([path.id, i, Number(p.first),
      path.inFrame[i].toFixed(3), path.render[i].toFixed(3), ...keys.map(k => p[k].toFixed(3))]));
  }
  const csv = rows.map(row => row.join(',')).join('\n') + '\n';
  document.getElementById('csv').href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
}

export function showProfiles(pairs, label) {
  const paths = pairs.flat();
  for (const path of paths) {
    check(path.profiles.length === samples && path.frames.length === samples, 'Missing matched frame');
    path.traced = path.profiles.map(p => p.render);
  }
  // In comparison mode the direct renderer remains the correctness and timing
  // reference, but the stage table compares the two SDL implementations.
  if (pairs[0].length === 3) {
    const headers = document.querySelectorAll('#profile thead tr:last-child th');
    for (const i of [1, 4]) {
      headers[i].textContent = 'Stock';
      headers[i + 1].textContent = label;
    }
    document.getElementById('delta').textContent = 'Δ is ' + label + ' minus stock SDL. Negative values are savings.';
  }
  const traced = pairs.map(pair => summarize(pair.slice(-2), 'traced'));
  const controls = pairs.map(pair => summarize(pair.slice(-2), 'render'));
  const table = document.getElementById('stages');
  function addRow(title, stats) {
    const row = table.insertRow();
    const label = document.createElement('th');
    label.scope = 'row';
    label.textContent = title;
    row.append(label);
    for (const [a, b, gap] of stats) {
      row.insertCell().textContent = a.toFixed(1);
      row.insertCell().textContent = b.toFixed(1);
      row.insertCell().textContent = (gap >= 0.05 ? '+' : '') + (Math.abs(gap) < 0.05 ? 0 : gap).toFixed(1);
    }
  }
  for (const [key, name] of Object.entries(phases)) {
    addRow(name, traced.map(mean => mean((path, i) => path.profiles[i][key])));
  }
  addRow('Profiled total', traced.map(mean => mean((path, i) => path.traced[i])));
  addRow('Control total', controls.map(mean => mean((path, i) => path.render[i])));
  exportProfiles(paths);
  document.getElementById('profile').hidden = false;
}
