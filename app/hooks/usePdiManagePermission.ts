import { useRole } from "@/app/context/RoleContext";
import { usePdiAccess, PDI_VIEW_KEYS } from "./usePdiAccess";
import { useViewPermission } from "./useViewPermission";

export function usePdiManagePermission() {
  const { userRole, viewPermissions, permissionsLoaded } = useRole();
  const { canManage } = useViewPermission(userRole === "Responsable" ? "pdiResponsable" : "pdi");
  const { pdiAsignado } = usePdiAccess();
  const explicitPdiAccess = PDI_VIEW_KEYS.some((key) => (viewPermissions[key] || []).length > 0);
  // La asignación abre los proyectos propios, pero no eleva un perfil de solo lectura.
  return permissionsLoaded && (canManage || (pdiAsignado && !explicitPdiAccess));
}
