import { createGenerator } from '../../layout.js';
import { checkExample } from './check.js';

const el = id => document.getElementById(id);
const source = el('source');
const output = el('output');
const download = el('download');
const modes = document.querySelectorAll('[data-mode]');
let mode = 'js';

function report(id, state, detail) {
  const row = el(id);
  row.className = state;
  row.querySelector('b').textContent = { pass: 'Pass', fail: 'Fail', skip: 'Skipped' }[state];
  row.querySelector('small').textContent = detail;
}

async function main() {
  const generate = await createGenerator();
  const response = await fetch('./records.schema');
  if (!response.ok) throw new Error('Cannot load records.schema');
  const sample = await response.text();

  function preview() {
    if (download.href) URL.revokeObjectURL(download.href);
    download.removeAttribute('href');
    output.textContent = '';
    try {
      const text = generate(source.value, mode);
      output.textContent = text;
      output.scrollTo(0, 0);
      el('status').className = 'pass';
      el('status').textContent = 'Valid schema';
      el('size').textContent = text.length.toLocaleString('en-US') + ' bytes';
      download.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
      const suffix = { stores: 'stores.wat', state: 'state.watm', luaua: 'luau' };
      download.download = 'records.' + (suffix[mode] || mode);
    } catch (error) {
      el('status').className = 'fail';
      el('status').textContent = error.message;
      el('size').textContent = 'Fix the schema to generate code';
    }
  }
  for (const button of modes) {
    button.onclick = () => {
      mode = button.dataset.mode;
      modes.forEach(b => b.setAttribute('aria-pressed', String(b === button)));
      preview();
    };
  }
  source.oninput = preview;
  source.disabled = false;
  el('reset').onclick = () => {
    source.value = sample;
    source.scrollTo(0, 0);
    preview();
  };
  el('reset').click();

  // Only the checked-in sample is compiled and run. Editor contents stay local.
  await checkExample(generate, sample, report);
  document.body.dataset.status = el('gpu').className === 'pass' ? 'pass' : 'cpu-only';
}

main().catch(error => {
  document.body.dataset.status = 'fail';
  let failed = false;
  for (const row of document.querySelectorAll('#checks > div:not([class])')) {
    report(row.id, failed ? 'skip' : 'fail', failed ? 'Earlier check failed' : error.message);
    failed = true;
  }
  if (source.disabled) el('status').textContent = 'Run make layouts and serve the project root in a secure browser context.';
});
