import { CobrancaFechamento, type AdapterCobranca, type LinhaFechamento } from './CobrancaFechamento'
import { setOficinaCobranca, setOficinaFechamento, setOficinaIgnorada } from './data'

const adapter: AdapterCobranca = {
  eyebrow: 'Operações · Cobrança',
  titulo: 'Cobrança de Oficinas',
  subtitulo: 'Conciliação e fechamento das oficinas (facção), por período (data de envio à oficina).',
  entidade: 'Oficina',
  temTipo: false,
  buscaPlaceholder: 'Oficina, cliente ou peça…',
  exportSheet: 'Cobrança Oficinas',
  exportPrefixoArquivo: 'Cobranca Oficinas',
  montarLinhas: (pedidos, cadastros) => {
    const nomeForn = new Map(cadastros.fornecedores.map((f) => [f.id, f.nome]))
    const out: LinhaFechamento[] = []
    for (const p of pedidos) for (const it of p.produtos) {
      const of = it.oficina
      // Só entra na Cobrança quando tem fornecedor + quantidade + data de envio
      // (o valor pode ser 0). Isso tira da tela o legado sem essas 3 informações.
      if (!of || !of.fornecedorId || !it.qtd || !of.dataEnvio) continue
      out.push({
        key: it.id,
        produtoId: it.id,
        fornecedorId: of.fornecedorId ?? null,
        fornecedor: (of.fornecedorId && nomeForn.get(of.fornecedorId)) || '—',
        cliente: p.clienteNome || '—',
        peca: it.uniformeNome || '—',
        qtd: it.qtd,
        valorUnit: of.valorUnitario,
        valorTotal: it.qtd * of.valorUnitario,
        mesFechamento: of.mesFechamento,
        dataEnvio: of.dataEnvio,
        dataPedido: p.dataPedido,
        status: of.status ?? 'aberto',
        ignorada: of.cobrancaIgnorada,
        valorCobrado: of.valorCobrado ?? null,
        qtdCobrada: of.qtdCobrada ?? null,
        valorUnitCobrado: of.valorUnitCobrado ?? null,
        conciliadoPor: of.conciliadoPor ?? '',
        conciliadoEm: of.conciliadoEm ?? '',
        fechadoPor: of.fechadoPor ?? '',
        fechadoEm: of.fechadoEm ?? '',
      })
    }
    return out
  },
  salvarCobranca: (l, c) => setOficinaCobranca(l.produtoId, c),
  salvarStatus: (linhas, patch) => setOficinaFechamento(linhas.map((l) => l.produtoId), patch),
  salvarIgnorar: (linhas, ignorada) => setOficinaIgnorada(linhas.map((l) => l.produtoId), ignorada),
}

export function CobrancaOficinas() {
  return <CobrancaFechamento adapter={adapter} />
}
