const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');

function load(filename, mocks = {}) {
  const compiled = ts.transpileModule(fs.readFileSync(require.resolve(filename), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText;
  const module = { exports: {} };
  new Function('require', 'exports', compiled)((name) => name in mocks ? mocks[name] : require(name), module.exports);
  return module.exports;
}
const navigation = load('../app/utils/profileNavigation.ts');

test('PDI lectura muestra solo sus enlaces y no la tarjeta ni enlaces de Configuración', () => {
  const permissions = { pdi: ['Ver'], pdiForms: ['Ver'], pdiDashboard: ['Ver'], pdiCharts: ['Ver'] };
  assert.equal(navigation.CONFIGURATION_VIEW_KEYS.some((key) => navigation.hasViewAccess(permissions, true, key)), false);
  assert.equal(navigation.hasViewAccess(permissions, true, 'pdi'), true);
  const links = navigation.profileNavigationLinks(
    [{ link: '/dashboard' }, { link: '/configuracion' }, { link: '/admin/users' }, { link: '/admin/templates' }],
    [{ link: '/pdi' }, { link: '/pdi/dashboard' }, { link: '/pdi' }], true,
  );
  assert.deepEqual(links.map((item) => item.link), ['/dashboard', '/pdi', '/pdi/dashboard']);
});

function checkRoute(pathname, permissions, hasProfile = true) {
  const redirects = [];
  const ProtectedRoutes = load('../app/utils/ProtectedRoutes.tsx', {
    react: { useState: () => [true, () => {}], useEffect: (effect) => effect() },
    'next/navigation': { useRouter: () => ({ replace: (url) => redirects.push(url) }), usePathname: () => pathname },
    '@/app/context/RoleContext': { useRole: () => ({ userRole: 'Administrador', permissionsLoaded: true, hasProfile, viewPermissions: permissions }) },
    '@mantine/notifications': { showNotification: () => {} },
    '@/app/components/LoadingScreen': { default: () => null, __esModule: true },
    '@/app/hooks/usePdiAccess': { asignacionPdiAplica: () => false },
    '@/app/utils/profileNavigation': navigation,
  }).default;
  ProtectedRoutes({ children: null });
  return redirects;
}

test('URL directa de Configuración y sus vistas queda bloqueada para Administrador con solo PDI', () => {
  for (const url of ['/configuracion', '/configuracion/perfiles', '/configuracion/perfiles/vistas', '/configuracion/organigrama', '/admin/users', '/admin/periods', '/admin/dimensions', '/admin/dependencies', '/admin/validations', '/admin/homeSettings']) {
    assert.deepEqual(checkRoute(url, { pdi: ['Ver'] }), ['/dashboard'], url);
  }
  assert.deepEqual(checkRoute('/pdi', { pdi: ['Ver'] }), []);
});

test('permiso específico permite su pantalla y la entrada del módulo, sin abrir otras vistas', () => {
  assert.deepEqual(checkRoute('/configuracion', { profiles: ['Ver'] }), []);
  assert.deepEqual(checkRoute('/configuracion/perfiles', { profiles: ['Ver'] }), []);
  assert.deepEqual(checkRoute('/configuracion/organigrama', { profiles: ['Ver'] }), ['/dashboard']);
  assert.deepEqual(checkRoute('/configuracion', {}, false), []);
});
