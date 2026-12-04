import { CobrancaFechamento, type AdapterCobranca, type LinhaFechamento } from './CobrancaFechamento'
import { setLogoValorCobrado, setLogoFechamento, type TipoLogo } from './data'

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
        if (!lg || (!lg.fornecedorId && !lg.valorUnitario && !lg.mesFechamento)) continue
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
          valorCobrado: lg.valorCobrado ?? null,
          conciliadoPor: lg.conciliadoPor ?? '',
          conciliadoEm: lg.conciliadoEm ?? '',
          fechadoPor: lg.fechadoPor ?? '',
          fechadoEm: lg.fechadoEm ?? '',
        })
      }
    }
    return out
  },
  salvarValorCobrado: (l, v) => setLogoValorCobrado(l.produtoId, l.tipo as TipoLogo, v),
  salvarStatus: (linhas, patch) => setLogoFechamento(linhas.map((l) => ({ produtoId: l.produtoId, tipo: l.tipo as TipoLogo })), patch),
}

export function CobrancaLogomarca() {
  return <CobrancaFechamento adapter={adapter} />
}
