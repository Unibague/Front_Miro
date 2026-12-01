// Impide que respuestas de otro período/usuario o una consulta anterior
// reemplacen el resultado de la selección actual.
export const createScopedRequestGate = () => {
  let currentScope: string | null = null;
  let latestRequest = 0;
  return {
    setScope(scope: string) {
      if (scope !== currentScope) {
        currentScope = scope;
        latestRequest++;
      }
    },
    start(scope: string): () => boolean {
      // Un callback antiguo tampoco debe invalidar la petición actual.
      if (scope !== currentScope) return () => false;
      const request = ++latestRequest;
      return () => scope === currentScope && request === latestRequest;
    },
  };
};
