/**
 * Cache em memória (por aba) para loaders de dados, evitando re-baixar a base
 * inteira a cada troca de menu — o que deixava a navegação lenta (2-3s), ainda
 * mais em internet ruim. Guarda por chave com TTL e deduplica requisições em voo
 * (se duas telas pedirem a mesma coisa ao mesmo tempo, uma só ida ao banco).
 *
 * Correção: os mutadores (escrita) chamam `invalidate(prefixo)` para que a
 * próxima leitura venha fresca. O TTL só limita o quão desatualizado o dado pode
 * ficar por mudança de OUTRO usuário (nunca das suas próprias ações).
 *
 * É só cache de sessão (Map em memória): some num F5. Não persiste nada sensível.
 */
type Entry<T> = { at: number; data?: T; inflight?: Promise<T> }

const store = new Map<string, Entry<unknown>>()

export async function cached<T>(key: string, ttlMs: number, loader: () => Promise<T>): Promise<T> {
  const e = store.get(key) as Entry<T> | undefined
  if (e?.inflight) return e.inflight                               // já tem uma busca em voo → aproveita
  if (e && e.data !== undefined && Date.now() - e.at < ttlMs) return e.data  // fresco o bastante
  const inflight = loader()
    .then((data) => { store.set(key, { at: Date.now(), data }); return data })
    .catch((err) => { store.delete(key); throw err })             // erro não fica cacheado
  store.set(key, { at: e?.at ?? 0, data: e?.data, inflight })
  return inflight
}

/** Invalida todas as chaves que começam com `prefixo` (ex.: 'op:' ou 'cad:'). */
export function invalidate(prefixo: string): void {
  for (const k of [...store.keys()]) if (k.startsWith(prefixo)) store.delete(k)
}
