const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');

function hooks(state) {
  const load = (filename, dependencies) => {
    const compiled = ts.transpileModule(fs.readFileSync(require.resolve(filename), 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS },
    }).outputText;
    const module = { exports: {} };
    new Function('require', 'exports', compiled)((name) => {
      if (name in dependencies) return dependencies[name];
      throw new Error(`Unexpected import ${name}`);
    }, module.exports);
    return module.exports;
  };
  const role = { useRole: () => state };
  const view = load('../app/hooks/useViewPermission.ts', { '@/app/context/RoleContext': role });
  const pdi = load('../app/hooks/usePdiManagePermission.ts', {
    '@/app/context/RoleContext': role,
    './useViewPermission': view,
    './usePdiAccess': {
      usePdiAccess: () => ({ pdiAsignado: state.pdiAsignado }),
      PDI_VIEW_KEYS: ['pdi', 'pdiResponsable', 'pdiMineResponsable', 'pdiForms', 'pdiFormsResponsable', 'pdiDashboard', 'pdiDashboardResponsable', 'pdiCharts', 'pdiChartsResponsable'],
    },
  });
  return { ...view, ...pdi };
}

test('Administrador respeta Ver y Gestionar por vista en lugar de gestionar siempre', () => {
  const state = { userRole: 'Administrador', hasProfile: true, permissionsLoaded: true, viewPermissions: { pdi: ['Ver'], pdiForms: ['Ver', 'Gestionar'] } };
  const { useViewPermission } = hooks(state);
  assert.deepEqual(useViewPermission('pdi'), { canView: true, canManage: false });
  assert.deepEqual(useViewPermission('pdiForms'), { canView: true, canManage: true });
  assert.deepEqual(useViewPermission('pdiCharts'), { canView: false, canManage: false });
});

test('perfil de PDI lectura no obtiene Configuración, Perfiles ni Organigrama por ser Administrador', () => {
  const state = { userRole: 'Administrador', hasProfile: true, permissionsLoaded: true, viewPermissions: { pdi: ['Ver'] } };
  const { useViewPermission } = hooks(state);
  for (const key of ['configuration', 'profiles', 'organigrama', 'users']) {
    assert.deepEqual(useViewPermission(key), { canView: false, canManage: false });
  }
  state.viewPermissions.profiles = ['Ver'];
  assert.deepEqual(useViewPermission('profiles'), { canView: true, canManage: false });
});

test('no abre gestión mientras se cargan permisos y conserva el administrador sin perfil', () => {
  const state = { userRole: 'Administrador', hasProfile: false, permissionsLoaded: false, viewPermissions: {} };
  const { useViewPermission } = hooks(state);
  assert.equal(useViewPermission('pdi').canManage, false);
  state.permissionsLoaded = true;
  assert.equal(useViewPermission('pdi').canManage, true);
});

test('asignación no eleva un perfil PDI de solo lectura y conserva reportes por asignación sin módulo', () => {
  const state = { userRole: 'Responsable', hasProfile: true, permissionsLoaded: true, pdiAsignado: true, viewPermissions: { pdiResponsable: ['Ver'] } };
  const { usePdiManagePermission } = hooks(state);
  assert.equal(usePdiManagePermission(), false);
  state.viewPermissions.pdiResponsable = ['Ver', 'Gestionar'];
  assert.equal(usePdiManagePermission(), true);
  state.viewPermissions = {};
  assert.equal(usePdiManagePermission(), true);
});
