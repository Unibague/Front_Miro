import { useRole } from "@/app/context/RoleContext";

/**
 * Retorna { canView, canManage } para una vista específica.
 * - canView: tiene al menos "Ver", "Gestionar" o "Administrar"
 * - canManage: tiene "Gestionar" o "Administrar"
 *
 * Todos los roles respetan los permisos de su perfil, incluido Administrador.
 * Sin perfil asignado se conserva el acceso basado en el rol.
 */
export function useViewPermission(viewKey: string) {
  const { userRole, viewPermissions, hasProfile, permissionsLoaded } = useRole();

  if (!permissionsLoaded) return { canView: false, canManage: false };

  // Mantener el acceso de recuperación de configuración. En los módulos,
  // el perfil también limita a los administradores.
  if (userRole === "Administrador" && ["configuration", "profiles", "organigrama"].includes(viewKey)) {
    return { canView: true, canManage: true };
  }

  // Si el usuario no tiene ningún perfil asignado (viewPermissions vacío),
  // usar acceso completo basado en el rol para no bloquear el sistema
  if (!hasProfile) {
    return { canView: true, canManage: true };
  }

  const levels: string[] = Array.isArray(viewPermissions[viewKey])
    ? viewPermissions[viewKey]
    : [];

  // Si tiene permisos configurados por cargo para esta vista, usarlos
  if (levels.length > 0) {
    const canManage = levels.includes("Gestionar") || levels.includes("Administrar");
    return { canView: true, canManage };
  }

  // Tiene perfil pero sin permiso para esta vista específica → sin acceso
  return { canView: false, canManage: false };
}
