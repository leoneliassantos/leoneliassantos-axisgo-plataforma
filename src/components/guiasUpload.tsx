import { type GuiaUploadProps } from './GuiaUpload'

/* Conteúdo dos guias de upload, por módulo. Texto em pt-BR, linguagem leiga.
   Aceita **negrito** e `código`. Reaproveitado pelo componente GuiaUpload. */

export const GUIA_DRE: GuiaUploadProps = {
  title: 'Como subir a base do DRE',
  subtitle: 'Enviando o Razão Contábil ou a Base DRE — passo a passo',
  resumo:
    'Você pode subir **um mês por vez**, **vários meses juntos** ou o **ano inteiro** — tanto faz. O sistema atualiza apenas os meses que estiverem no arquivo e **preserva todo o resto**. Cada envio é independente.',
  passos: [
    { titulo: 'Tenha o arquivo em Excel', texto: 'Dá para subir **dois formatos**, o sistema reconhece sozinho: o **Razão Contábil** bruto (como sai da contabilidade) ou a planilha **“Base DRE”** — a mesma do botão **“Baixar base”** (colunas Empresa · Código · Conta · Ano · Mês · Débito · Crédito). Arquivo `.xls` ou `.xlsx`.' },
    { titulo: 'Clique em “Subir Razão”', texto: 'No canto superior direito desta tela, clique no botão azul **“Subir Razão”**. Abre a janela para escolher o arquivo.' },
    { titulo: 'Escolha o arquivo', texto: 'Selecione o arquivo e confirme. O botão mostra **“Processando…”** por alguns segundos — aguarde.' },
    { titulo: 'Confira a confirmação verde', texto: 'Ao terminar aparece um aviso verde com a **empresa** e os **meses** atualizados. Se vier aviso vermelho, confira se é o arquivo certo em Excel.' },
    { titulo: 'Uma ou várias empresas', texto: 'A empresa é reconhecida **automaticamente pelo arquivo**. No Razão bruto é uma empresa por arquivo; a planilha **“Base DRE” pode trazer várias empresas juntas** — sobem todas de uma vez.' },
  ],
  secoes: [
    {
      titulo: 'Mês a mês, vários meses ou o ano inteiro?',
      itens: [
        { titulo: 'Mês a mês (recomendado)', texto: 'Fechou o mês? Suba só aquele mês. Qualquer correção fica isolada e fácil de refazer.' },
        { titulo: 'Vários meses de uma vez', texto: 'Um arquivo de jan a jun atualiza todos esses meses juntos, sem tocar nos demais.' },
        { titulo: 'Ano inteiro', texto: 'Um arquivo com o ano completo atualiza os 12 meses de uma vez.' },
      ],
    },
  ],
  aviso: {
    titulo: 'Pode ficar tranquilo',
    itens: [
      'Re-subir o mesmo mês **não duplica** — o sistema apaga e regrava aquele mês.',
      'Subir julho **não mexe** em janeiro–junho.',
      'Seus **ajustes gerenciais e classificações (de-para)** são preservados.',
      'Subiu a empresa errada? É só reenviar o arquivo certo.',
    ],
  },
}

export const GUIA_FATURAMENTO: GuiaUploadProps = {
  title: 'Como atualizar o Faturamento',
  subtitle: 'Mapa do Publi ou Base exportada — passo a passo',
  resumo:
    'Dá para subir **dois formatos**, o sistema reconhece sozinho: o **Mapa de Faturamento** do Publi (por mês/empresa selecionados) ou a planilha **“Base”** — a mesma do botão **“Baixar base”**. Em qualquer caso, **só os meses enviados são atualizados**; os demais ficam intactos.',
  secoes: [
    {
      titulo: 'Opção A — Mapa do Publi (por mês)',
      itens: [
        { titulo: 'Escolha Empresa, Ano e Mês', texto: 'No topo da tela, selecione a **Empresa**, o **Ano** e o **Mês** que vai atualizar. É esse recorte que será substituído.' },
        { titulo: 'Exporte o Mapa no Publi', texto: 'No Publi, exporte o **Mapa de Faturamento** em Excel (`.xlsx`) e suba pelo botão **“Subir base do mês”**.' },
      ],
    },
    {
      titulo: 'Opção B — Base exportada (Baixar base)',
      itens: [
        { titulo: 'Baixe a base atual', texto: 'Clique em **“Baixar base”** para partir da planilha que já está no ar (colunas Empresa · Cliente · … · Emissão · … · Valor Faturado). **Deixe em Consolidado** para vir todas as empresas juntas.' },
        { titulo: 'Edite e suba', texto: 'Ajuste no Excel e suba pelo mesmo botão. **Não precisa** escolher empresa/mês — o arquivo já traz isso. É a **fonte da verdade do mês**: quem sair da planilha, sai do sistema.' },
      ],
    },
  ],
  passos: [
    { titulo: 'Escolha o arquivo', texto: 'Clique no botão de upload e selecione a planilha (`.xlsx` ou `.xls`). O botão mostra **“Processando…”** por alguns segundos.' },
    { titulo: 'Confirme se algo for removido', texto: 'Se houver notas no sistema (de qualquer empresa) naquele mês que **não estão** no arquivo, aparece um aviso perguntando se pode **removê-las**. Confira a lista e confirme.' },
    { titulo: 'Confira a confirmação verde', texto: 'Ao terminar aparece o aviso verde com os **meses** e **empresas** e quantas notas ficaram.' },
  ],
  aviso: {
    titulo: 'Importante',
    itens: [
      'A **Base substitui o mês inteiro** (todas as empresas): o que não estiver no arquivo é **removido** daquele mês.',
      'Por isso, comece sempre pelo **“Baixar base” em Consolidado** e edite em cima dela.',
      'Os **outros meses** (fora do arquivo) **ficam intactos**.',
      'Notas repetidas no Excel (mesmo documento) são **unificadas** automaticamente.',
    ],
  },
}

export const GUIA_FLUXO_CAIXA: GuiaUploadProps = {
  title: 'Como atualizar o Fluxo de Caixa',
  subtitle: 'Subindo a planilha de lançamentos — passo a passo',
  resumo:
    'É **arquivo único**: o envio substitui **TODA a base** (todos os meses de uma vez). Por isso, comece **baixando a base atual** para não perder nada.',
  passos: [
    { titulo: 'Baixe a base atual (recomendado)', texto: 'Clique em **“Baixar base”** para partir da planilha que já está no ar. Assim você não perde o histórico.' },
    { titulo: 'Edite no Excel', texto: 'Mantenha as colunas **TIPO, DESCRIÇÃO, CATEGORIA, VALOR e DATA**. Uma **linha por lançamento**.' },
    { titulo: 'Junte todos os meses', texto: 'Coloque **todos os meses na mesma planilha** — como o envio substitui a base inteira, tudo que deve ficar precisa estar no arquivo.' },
    { titulo: 'Clique em “Atualizar base”', texto: 'Clique em **“Atualizar base”** e selecione o arquivo (`.xlsx` ou `.xls`).' },
    { titulo: 'Confira a confirmação verde', texto: 'Ao terminar aparece o aviso verde com a base atualizada.' },
  ],
  aviso: {
    titulo: 'Atenção',
    itens: [
      'O envio **substitui TODA a base** (todos os meses).',
      'Sempre **baixe a base antes** e edite em cima dela, para não perder lançamentos.',
      'Só o que estiver **no arquivo** permanece.',
    ],
  },
}

/* Fluxo de Caixa Projetado alimentado pelo Bling (2 abas). */
/* Faturamento (MM) — Notas Fiscais Emitidas do Bling, uma empresa por vez. */
export const GUIA_FATURAMENTO_BLING: GuiaUploadProps = {
  title: 'Como atualizar o Faturamento',
  subtitle: 'Notas Fiscais Emitidas (Bling) — uma empresa por vez',
  resumo:
    'Duas empresas (Simples e RPA). Você pode subir **um arquivo por empresa** OU **um arquivo só com as 2 abas** (MM-UNIFORMES = Simples, MM-COMPANY = RPA) — o sistema reconhece a empresa **pela aba**. Conta **só notas autorizadas** (Emitida DANFE).',
  passos: [
    { titulo: 'Exporte no Bling', texto: 'No Bling, gere o relatório **Notas Fiscais Emitidas** (de saída) em Excel (`.xlsx`) — de cada empresa, ou das duas juntas (2 abas).' },
    { titulo: 'Suba pela Opções', texto: 'Em **Opções → Atualizar base**, clique em **“↑ Base do Simples”** ou **“↑ Base do RPA”** e selecione o arquivo. Se o arquivo tiver as 2 abas, as duas empresas sobem de uma vez.' },
    { titulo: 'Confira a confirmação', texto: 'Aparece a confirmação com a(s) empresa(s), quantas notas entraram e o total. Confirme.' },
  ],
  aviso: {
    titulo: 'Pode ficar tranquilo',
    itens: [
      'Substitui **só a(s) empresa(s) do arquivo**; a outra fica intacta.',
      'Conta **só notas autorizadas**; o rodapé de “Total” do Bling é ignorado.',
    ],
  },
}

export const GUIA_CAIXA_PROJETADO_BLING: GuiaUploadProps = {
  title: 'Como atualizar o Projetado',
  subtitle: 'Subindo Contas a Pagar e a Receber (Bling) — passo a passo',
  resumo:
    'São **dois relatórios em PDF** (A Pagar e A Receber), com **um botão para cada**. Cada envio substitui **só aquele lado** da base. Não afeta o **saldo de abertura**, os **lançamentos fixos** nem os **reagendamentos**.',
  passos: [
    { titulo: 'Exporte no Bling', texto: 'No Bling, gere os relatórios **Contas a Pagar** e **Contas a Receber** (em aberto) — o Bling salva em **PDF**.' },
    { titulo: 'Suba as Entradas', texto: 'Clique no botão verde **“↑ Entradas (A Receber)”** e selecione o PDF de **Contas a Receber** (`.pdf`).' },
    { titulo: 'Suba as Saídas', texto: 'Clique no botão vermelho **“↑ Saídas (A Pagar)”** e selecione o PDF de **Contas a Pagar** (`.pdf`).' },
    { titulo: 'Confira a confirmação verde', texto: 'A cada envio aparece o aviso verde dizendo o lado atualizado e quantos títulos entraram. Se subir o PDF no botão errado, o sistema avisa.' },
  ],
  aviso: {
    titulo: 'Pode ficar tranquilo',
    itens: [
      'Cada botão substitui **só o seu lado** (Entradas OU Saídas).',
      '**Não afeta** o saldo de abertura, os lançamentos fixos nem os reagendamentos.',
    ],
  },
}

/* Caixa (Foodpro) — Realizado por canal (Vendas / Distribuidora). */
export const GUIA_CAIXA_TITULOS: GuiaUploadProps = {
  title: 'Como atualizar os Títulos (Caixa)',
  subtitle: 'Subindo os Lançamentos Financeiros (Foodpro) — passo a passo',
  resumo:
    'Você tem **dois canais** — **Vendas** e **Distribuidora**. Envie **um de cada vez**; cada envio substitui **todo o canal** daquele arquivo.',
  passos: [
    { titulo: 'Exporte no Foodpro', texto: 'No Foodpro, exporte o Excel de **“Lançamentos Financeiros”**.' },
    { titulo: 'Um canal de cada vez', texto: 'Escolha o canal (**Vendas** ou **Distribuidora**) e envie o arquivo correspondente.' },
    { titulo: 'Clique em “Atualizar base”', texto: 'Clique em **“Atualizar base”** e selecione o arquivo (`.xlsx` ou `.xls`).' },
    { titulo: 'Repita para o outro canal', texto: 'Faça o mesmo com o outro canal para atualizar os dois.' },
  ],
  aviso: {
    titulo: 'Pode ficar tranquilo',
    itens: [
      'Cada envio substitui **só o canal** daquele arquivo.',
      'Só entram no fluxo os títulos com **pagamento efetivado**.',
    ],
  },
}

/* Caixa (Foodpro) — Projetado (orçado, dois canais no mesmo arquivo). */
export const GUIA_CAIXA_PROJETADO_FOODPRO: GuiaUploadProps = {
  title: 'Como atualizar o Projetado',
  subtitle: 'Subindo o Fluxo de Caixa Orçado (Foodpro) — passo a passo',
  resumo:
    'É **um upload só**: o arquivo já traz os **dois canais** (Vendas e Distribuidora) juntos. Cada envio substitui **TODA a base projetada**.',
  passos: [
    { titulo: 'Exporte no Foodpro', texto: 'No Foodpro, exporte o **“Fluxo de Caixa Orçado”** (títulos em aberto).' },
    { titulo: 'Clique em “Atualizar base”', texto: 'Clique em **“Atualizar base”** e selecione o arquivo (`.xlsx` ou `.xls`).' },
    { titulo: 'Confira a confirmação verde', texto: 'O arquivo já traz os **dois canais juntos** — é um upload só.' },
  ],
  aviso: {
    titulo: 'Pode ficar tranquilo',
    itens: [
      'Substitui **toda a base projetada** de uma vez.',
      '**Não afeta** o Realizado nem o saldo de abertura.',
    ],
  },
}

/* Caixa Orçado (Omie) — Kanudos. Duas bases SEPARADAS: a receber (entradas) e a pagar (saídas). */
export const GUIA_CAIXA_ORCADO_OMIE: GuiaUploadProps = {
  title: 'Como atualizar o Fluxo Orçado',
  subtitle: 'Subindo as bases do Omie — passo a passo',
  resumo:
    'São **duas bases separadas**, cada uma no seu botão: **“Contas a Receber”** nas **Entradas** e **“Contas a Pagar”** nas **Saídas**. Cada envio substitui **só o seu lado** — você **nunca precisa juntar** os arquivos.',
  passos: [
    { titulo: 'Exporte no Omie — em aberto', texto: 'No Omie, exporte para **Excel** o relatório de **Contas a Receber em aberto** e, separadamente, o de **Contas a Pagar em aberto**.' },
    { titulo: 'Suba as Entradas', texto: 'Clique no botão verde **“↑ Entradas (A Receber)”** e escolha o arquivo de **Contas a Receber** (`.xlsx` ou `.xls`).' },
    { titulo: 'Suba as Saídas', texto: 'Clique no botão vermelho **“↑ Saídas (A Pagar)”** e escolha o arquivo de **Contas a Pagar**.' },
    { titulo: 'Confira a confirmação verde', texto: 'A cada envio aparece um aviso verde com a **quantidade de títulos** e o **total em aberto**. Confira se bate com o Omie.' },
    { titulo: 'Defina o saldo de abertura', texto: 'Em **“Saldo de abertura”**, informe o saldo de caixa de partida e a data. A projeção corre dessa data em diante; o que venceu antes fica em **“Atrasado”**.' },
  ],
  aviso: {
    titulo: 'Pode ficar tranquilo',
    itens: [
      'Subir **Entradas não mexe** nas Saídas (e vice-versa).',
      'Re-subir o mesmo lado **não duplica** — substitui o lado inteiro.',
      'As **reclassificações de categoria** (de-para) e o **saldo de abertura** são preservados.',
    ],
  },
}

/* Faturamento por Produto (Omie) — Kanudos. Base única: cada envio substitui tudo. */
export const GUIA_FATURAMENTO_OMIE: GuiaUploadProps = {
  title: 'Como atualizar o Faturamento',
  subtitle: 'Subindo o “Faturamento por Produto” (Omie) — passo a passo',
  resumo:
    'É **um arquivo só**. Cada envio **substitui toda a base** de faturamento. Exporte sempre as notas **Autorizadas** para os números baterem com o Omie.',
  passos: [
    { titulo: 'Exporte no Omie', texto: 'No Omie, gere o relatório **“Faturamento por Produto”** no período desejado, com situação **Autorizado**, e exporte para **Excel** (`.xlsx`).' },
    { titulo: 'Clique em “Atualizar Faturamento”', texto: 'No topo desta tela, clique em **“Atualizar Faturamento”** e selecione o arquivo.' },
    { titulo: 'Confirme a substituição', texto: 'Aparece o número de linhas e o **faturamento total** do arquivo — confira se bate com o “Total geral” do Omie e confirme.' },
    { titulo: 'Confira a confirmação verde', texto: 'Ao terminar, o aviso verde mostra quantas linhas entraram. Os KPIs e o ranking já refletem a nova base.' },
  ],
  aviso: {
    titulo: 'Pode ficar tranquilo',
    itens: [
      'Cada envio **substitui toda a base** (não acumula com o anterior).',
      'O ranking de produtos é por **faturamento (R$)** — o relatório do Omie não traz quantidade.',
      'Use sempre as notas **Autorizadas** para conciliar com o Omie.',
    ],
  },
}

/* Orçamento (FP&A) — Kanudos. Importa a aba "DRE" da planilha de budget como uma versão. */
export const GUIA_ORCAMENTO: GuiaUploadProps = {
  title: 'Como importar uma versão do Orçamento',
  subtitle: 'Subindo a planilha de budget — passo a passo',
  resumo:
    'Envie a planilha de budget (`.xlsx`). O sistema lê a aba **“DRE”** (a base de receitas e despesas) e cria uma **versão** orçamentária. A tributação dos cenários (Lucro Presumido, Simples Puro, Simples Híbrido, LP Reforma) é **calculada automaticamente** pelas premissas — você não precisa trazer as abas de cenário.',
  passos: [
    { titulo: 'Tenha a planilha com a aba “DRE”', texto: 'A base precisa estar na aba chamada **“DRE”**, com os meses **Jan…Dez** nas colunas e as linhas de **Receitas, Custos e Despesas**.' },
    { titulo: 'Clique em “Importar versão”', texto: 'No painel **Opções**, clique em **“Importar versão”**, dê um **nome** (ex.: “Budget 2027 v1”) e escolha o arquivo.' },
    { titulo: 'Confira a confirmação', texto: 'Aparece a **receita anual** lida. Os cenários e o **Comparativo** já aparecem calculados logo em seguida.' },
    { titulo: 'Compare os regimes', texto: 'Na aba **Comparativo**, veja o **Resultado** e a **margem** de cada regime, com o **melhor** destacado no topo.' },
  ],
  aviso: {
    titulo: 'Como os números são tratados',
    itens: [
      'Os **impostos** de cada regime são calculados pelo motor (reconciliado com a planilha) — não são lidos da planilha.',
      'O sistema soma os **valores mensais** e recalcula os totais (ignora totais anuais com divergência manual na planilha).',
      'As **premissas tributárias** (alíquotas, presunções, repasse) ficam salvas na versão e poderão ser editadas numa próxima fase.',
    ],
  },
}

export const GUIA_VENDAS: GuiaUploadProps = {
  title: 'Como atualizar Vendas',
  subtitle: 'Subindo Olist (Excel) ou Foodpro (PDF) — passo a passo',
  resumo:
    '**Olist e Foodpro se somam** nos mesmos indicadores. No modo padrão, cada envio mexe **só no seu canal e período**.',
  passos: [
    { titulo: 'Baixe o relatório', texto: 'Baixe o **Excel do Olist** ou o **PDF do Foodpro** (Relatório de NFe Detalhado).' },
    { titulo: 'Escolha o modo em “Ao enviar”', texto: '**“Só este arquivo”** atualiza apenas o canal e o período do arquivo (o resto fica). **“Base inteira”** apaga tudo e regrava.' },
    { titulo: 'Clique em “Atualizar base”', texto: 'Clique em **“Atualizar base”** e selecione o arquivo.' },
    { titulo: 'Confira a confirmação verde', texto: 'Ao terminar aparece o aviso verde com o que foi atualizado.' },
  ],
  aviso: {
    titulo: 'Pode ficar tranquilo',
    itens: [
      'No modo **“Só este arquivo”**, cada envio mexe **só no seu canal e período**.',
      'Use **“Base inteira”** apenas quando quiser **apagar tudo e regravar**.',
    ],
  },
}
