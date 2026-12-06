import { CobrancaFechamento, type AdapterCobranca, type LinhaFechamento } from './CobrancaFechamento'
import { setLogoCobranca, setLogoFechamento, setLogoIgnorada, type TipoLogo } from './data'

const adapter: AdapterCobranca = {
  eyebrow: 'Operações · Cobrança',
  titulo: 'Cobrança de Logomarca',
  subtitulo: 'Conciliação e fechamento das aplicações de logomarca (fornecedores terceiros), por período (data de envio à logomarca).',
  entidade: 'Logomarca',
  temTipo: true,
  buscaPlaceholder: 'Fornecedor, cliente, peça ou tipo…',
  exportSheet: 'Cobrança Logomarca',
  exportPrefixoArquivo: 'Cobranca Logomarca',
  montarLinhas: (pedidos, cadastros) => {
    const nomeForn = new Map(cadastros.fornecedores.map((f) => [f.id, f.nome]))
    const out: LinhaFechamento[] = []
    for (const p of pedidos) for (const it of p.produtos) {
      for (const lg of it.logos) {
        // Só entra na Cobrança quando tem fornecedor + quantidade + data de envio
        // (o valor pode ser 0 — a tabela de preço da logomarca ainda não existe).
        if (!lg || !lg.fornecedorId || !it.qtd || !lg.dataEnvio) continue
        out.push({
          key: `${it.id}|${lg.tipo}`,
          produtoId: it.id,
          tipo: lg.tipo,
          fornecedorId: lg.fornecedorId ?? null,
          fornecedor: (lg.fornecedorId && nomeForn.get(lg.fornecedorId)) || lg.fornecedorNome || '—',
          cliente: p.clienteNome || '—',
          peca: it.uniformeNome || '—',
          qtd: it.qtd,
          valorUnit: lg.valorUnitario,
          valorTotal: it.qtd * lg.valorUnitario,
          mesFechamento: lg.mesFechamento,
          dataEnvio: lg.dataEnvio,
          dataPedido: p.dataPedido,
          status: lg.status ?? 'aberto',
          ignorada: lg.cobrancaIgnorada,
          valorCobrado: lg.valorCobrado ?? null,
          qtdCobrada: lg.qtdCobrada ?? null,
          valorUnitCobrado: lg.valorUnitCobrado ?? null,
          conciliadoPor: lg.conciliadoPor ?? '',
          conciliadoEm: lg.conciliadoEm ?? '',
          fechadoPor: lg.fechadoPor ?? '',
          fechadoEm: lg.fechadoEm ?? '',
        })
      }
    }
    return out
  },
  salvarCobranca: (l, c) => setLogoCobranca(l.produtoId, l.tipo as TipoLogo, c),
  salvarStatus: (linhas, patch) => setLogoFechamento(linhas.map((l) => ({ produtoId: l.produtoId, tipo: l.tipo as TipoLogo })), patch),
  salvarIgnorar: (linhas, ignorada) => setLogoIgnorada(linhas.map((l) => ({ produtoId: l.produtoId, tipo: l.tipo as TipoLogo })), ignorada),
}

export function CobrancaLogomarca() {
  return <CobrancaFechamento adapter={adapter} />
}
