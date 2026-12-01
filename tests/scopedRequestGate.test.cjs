const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');

const filename = require.resolve('../app/utils/scopedRequestGate.ts');
const compiled = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
}).outputText;
const gateModule = { exports: {} };
new Function('exports', compiled)(gateModule.exports);
const { createScopedRequestGate } = gateModule.exports;

test('una respuesta de B que llega después de A no reemplaza la selección A', async () => {
  const requests = createScopedRequestGate();
  let resolveB;
  const responseB = new Promise(resolve => { resolveB = resolve; });
  let templates = [];
  requests.setScope('2026B:productor');
  const isBCurrent = requests.start('2026B:productor');
  const pendingB = responseB.then(data => { if (isBCurrent()) templates = data; });
  requests.setScope('2026A:productor');
  const isACurrent = requests.start('2026A:productor');
  if (isACurrent()) templates = ['Plantilla 2026A'];
  resolveB(['Plantilla 2026B']);
  await pendingB;
  assert.deepEqual(templates, ['Plantilla 2026A']);
});

test('consulta antigua sin período, errores tardíos y callbacks antiguos quedan descartados', () => {
  const requests = createScopedRequestGate();
  requests.setScope('sin-periodo:productor');
  const initialRequest = requests.start('sin-periodo:productor');
  requests.setScope('2026A:productor');
  const currentRequest = requests.start('2026A:productor');
  const staleCallback = requests.start('sin-periodo:productor');
  assert.equal(initialRequest(), false);
  assert.equal(staleCallback(), false);
  assert.equal(currentRequest(), true);
  const refreshRequest = requests.start('2026A:productor');
  assert.equal(currentRequest(), false);
  assert.equal(refreshRequest(), true);
});

test('cambiar usuario o volver a A invalida solicitudes de la selección anterior', () => {
  const requests = createScopedRequestGate();
  requests.setScope('2026A:usuario1');
  const firstA = requests.start('2026A:usuario1');
  requests.setScope('2026B:usuario1');
  requests.setScope('2026A:usuario1');
  assert.equal(firstA(), false);
  const secondA = requests.start('2026A:usuario1');
  requests.setScope('2026A:usuario2');
  assert.equal(secondA(), false);
  assert.equal(requests.start('2026A:usuario2')(), true);
});
