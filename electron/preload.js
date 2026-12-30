const { contextBridge, ipcRenderer } = require('electron')

const invoke = (channel, ...args) => ipcRenderer.invoke(channel, ...args)

contextBridge.exposeInMainWorld('api', {
  // Backup
  backup: {
    exportar: () => invoke('backup:exportar'),
    importar: () => invoke('backup:importar'),
  },
  // Licença
  licenca: {
    verificar: () => invoke('licenca:verificar'),
    ativar: (chave) => invoke('licenca:ativar', chave),
    ativarDemo: () => invoke('licenca:ativarDemo'),
    resetar: () => invoke('licenca:resetar'),
    verificarPeriodico: () => invoke('licenca:verificarPeriodico'),
    info: () => invoke('licenca:info'),
  },

  // Sessão do Supabase — o renderer assina canais de realtime direto (ver
  // src/lib/supabaseClient.js) e precisa do mesmo token que o processo main.
  // Quem tem a chave de licença é o main; `renovar` só pede que ele renove.
  sessao: {
    token: () => invoke('sessao:token'),
    renovar: () => invoke('sessao:renovar'),
  },

  // Saúde do canal de realtime do processo principal. O renderer junta este
  // estado ao dos canais dele para decidir o aviso na tela (ver
  // src/lib/realtimeSaude.js).
  realtime: {
    onEstado: (cb) => {
      const ouvinte = (_evento, dados) => cb(dados)
      ipcRenderer.on('realtime:estado', ouvinte)
      // Devolve o cancelamento em vez de um removeAllListeners: com dois
      // assinantes, limpar tudo derrubaria o outro junto.
      return () => ipcRenderer.removeListener('realtime:estado', ouvinte)
    },
  },

  // Loja
  loja: {
    get: () => invoke('loja:get'),
    update: (dados) => invoke('loja:update', dados),
  },

  // Produtos
  produtos: {
    listar: () => invoke('produtos:listar'),
    criar: (dados) => invoke('produtos:criar', dados),
    atualizar: (dados) => invoke('produtos:atualizar', dados),
    deletar: (id) => invoke('produtos:deletar', id),
    toggleDisponivel: (id) => invoke('produtos:toggleDisponivel', id),
    buscarPorCodigoBarras: (codigo) => invoke('produtos:buscarPorCodigoBarras', codigo),
  },

  // Categorias
  categorias: {
    listar: (incluirInativas) => invoke('categorias:listar', incluirInativas),
    criar: (dados) => invoke('categorias:criar', dados),
    atualizar: (dados) => invoke('categorias:atualizar', dados),
    deletar: (id) => invoke('categorias:deletar', id),
  },

  // Mesas
  mesas: {
    fecharConta: (dados) => invoke('mesas:fecharConta', dados),
    listar: () => invoke('mesas:listar'),
    criar: (dados) => invoke('mesas:criar', dados),
    atualizar: (dados) => invoke('mesas:atualizar', dados),
    deletar: (id) => invoke('mesas:deletar', id),
    atualizarSupabaseId: (localId, supabaseId) => invoke('mesas:atualizarSupabaseId', { localId, supabaseId }),
  },

  // Comandas
  comandas: {
    abrir: (mesaId) => invoke('comandas:abrir', mesaId),
    fechar: (id) => invoke('comandas:fechar', id),
    getByMesa: (mesaId) => invoke('comandas:getByMesa', mesaId),
    addItem: (dados) => invoke('comandas:addItem', dados),
    removeItem: (id) => invoke('comandas:removeItem', id),
    listarAbertas: () => invoke('comandas:listarAbertas'),
  },

  // Pedidos
  pedidos: {
    listar: (filtros) => invoke('pedidos:listar', filtros),
    criar: (dados) => invoke('pedidos:criar', dados),
    atualizar: (dados) => invoke('pedidos:atualizar', dados),
    getById: (id) => invoke('pedidos:getById', id),
    dashboard: (periodo) => invoke('pedidos:dashboard', periodo),
  },

  // Pedidos de cozinha (tickets de item de mesa vindos do garcom)
  pedidosCozinha: {
    listar: () => invoke('pedidosCozinha:listar'),
    atualizar: (dados) => invoke('pedidosCozinha:atualizar', dados),
    resolverPorMesa: (mesa) => invoke('pedidosCozinha:resolverPorMesa', mesa),
  },

  // Estoque
  estoque: {
    listar: () => invoke('estoque:listar'),
    movimentar: (dados) => invoke('estoque:movimentar', dados),
    alertas: () => invoke('estoque:alertas'),
    historico: (produtoId) => invoke('estoque:historico', produtoId),
  },

  // Caixa
  caixa: {
    sessaoAtual: () => invoke('caixa:sessaoAtual'),
    sessoes: (dias) => invoke('caixa:sessoes', dias),
    abrir: (dados) => invoke('caixa:abrir', dados),
    fechar: (dados) => invoke('caixa:fechar', dados),
    registrarVenda: (dados) => invoke('caixa:registrarVenda', dados),
    registrarVendaDelivery: (dados) => invoke('caixa:registrarVendaDelivery', dados),
    sangria: (dados) => invoke('caixa:sangria', dados),
    suprimento: (dados) => invoke('caixa:suprimento', dados),
    movimentacoes: (sessaoId) => invoke('caixa:movimentacoes', sessaoId),
    resumo: (sessaoId) => invoke('caixa:resumo', sessaoId),
  },

  // Financeiro
  financeiro: {
    contasPagar: () => invoke('financeiro:contasPagar'),
    contasReceber: () => invoke('financeiro:contasReceber'),
    criarContaPagar: (dados) => invoke('financeiro:criarContaPagar', dados),
    criarContaReceber: (dados) => invoke('financeiro:criarContaReceber', dados),
    pagarConta: (id) => invoke('financeiro:pagarConta', id),
    receberConta: (id) => invoke('financeiro:receberConta', id),
    fluxoCaixa: (periodo) => invoke('financeiro:fluxoCaixa', periodo),
  },

  // Fornecedores
  fornecedores: {
    listar: () => invoke('fornecedores:listar'),
    criar: (dados) => invoke('fornecedores:criar', dados),
    atualizar: (dados) => invoke('fornecedores:atualizar', dados),
  },

  // Clientes
  clientes: {
    buscarPorTelefone: (telefone) => invoke('clientes:buscarPorTelefone', telefone),
    listar: () => invoke('clientes:listar'),
    criar: (dados) => invoke('clientes:criar', dados),
    atualizar: (dados) => invoke('clientes:atualizar', dados),
  },

  // Entregadores
  entregadores: {
    listar: (incluirInativos) => invoke('entregadores:listar', incluirInativos),
    criar: (dados) => invoke('entregadores:criar', dados),
    atualizar: (dados) => invoke('entregadores:atualizar', dados),
    deletar: (id) => invoke('entregadores:deletar', id),
  },

  colaboradores: {
    listar: (incluirInativos) => invoke('colaboradores:listar', incluirInativos),
    criar: (dados) => invoke('colaboradores:criar', dados),
    atualizar: (dados) => invoke('colaboradores:atualizar', dados),
    deletar: (id) => invoke('colaboradores:deletar', id),
  },

  // Zonas
  zonas: {
    listar: () => invoke('zonas:listar'),
    criar: (dados) => invoke('zonas:criar', dados),
    atualizar: (dados) => invoke('zonas:atualizar', dados),
    deletar: (id) => invoke('zonas:deletar', id),
  },

  // Relatórios
  relatorios: {
    vendas: (periodo) => invoke('relatorios:vendas', periodo),
    produtosMaisVendidos: (periodo) => invoke('relatorios:produtosMaisVendidos', periodo),
    estoque: () => invoke('relatorios:estoque'),
    custoLucro: (periodo) => invoke('relatorios:custoLucro', periodo),
  },

  // Config
  config: {
    get: () => invoke('config:get'),
    update: (dados) => invoke('config:update', dados),
    resetDemo: () => invoke('config:resetDemo'),
  },

  // Impressão
  impressao: {
    comanda: (dados) => invoke('impressao:comanda', dados),
    recibo: (dados) => invoke('impressao:recibo', dados),
    teste: () => invoke('impressao:teste'),
    listar: () => invoke('impressao:listar'),
  },

  // Dialog
  dialog: {
    openFile: (options) => invoke('dialog:openFile', options),
  },

  // Imagem local
  imagem: {
    salvar: () => invoke('imagem:salvar'),
  },

  // Shell — abre URLs no navegador padrão
  shell: {
    openExternal: (url) => invoke('shell:openExternal', url),
  },

  // Auto-update
  update: {
    verificar: () => invoke('update:verificar'),
    baixar: () => invoke('update:baixar'),
    instalar: () => invoke('update:instalar'),
    versao: () => invoke('update:versao'),
    onDisponivel: (cb) => ipcRenderer.on('update:disponivel', (_, info) => cb(info)),
    onProgresso: (cb) => ipcRenderer.on('update:progresso', (_, p) => cb(p)),
    onBaixado: (cb) => ipcRenderer.on('update:baixado', () => cb()),
    removerListeners: () => {
      ipcRenderer.removeAllListeners('update:disponivel')
      ipcRenderer.removeAllListeners('update:progresso')
      ipcRenderer.removeAllListeners('update:baixado')
    },
  },

  // Realtime eventos do garcom
  realtime: {
    onVendaGarcom: (cb) => {
      const ouvinte = () => cb()
      ipcRenderer.on('realtime:vendaGarcom', ouvinte)
      return () => ipcRenderer.removeListener('realtime:vendaGarcom', ouvinte)
    },
    onNovoItem: (cb) => {
      const ouvinte = (_, dados) => cb(dados)
      ipcRenderer.on('realtime:novoItem', ouvinte)
      return () => ipcRenderer.removeListener('realtime:novoItem', ouvinte)
    },
    onItemCozinhaCancelado: (cb) => {
      const ouvinte = () => cb()
      ipcRenderer.on('realtime:itemCozinhaCancelado', ouvinte)
      return () => ipcRenderer.removeListener('realtime:itemCozinhaCancelado', ouvinte)
    },
    onComandaFechada: (cb) => ipcRenderer.on('realtime:comandaFechada', (_, dados) => cb(dados)),
    off: () => {
      ipcRenderer.removeAllListeners('realtime:novoItem')
      ipcRenderer.removeAllListeners('realtime:comandaFechada')
    },
  },

  // Supabase / App Garçom
  supabase: {
    statusConexao: () => invoke('supabase:statusConexao'),
    sincronizarLoja: () => invoke('supabase:sincronizarLoja'),
  },

  garcons: {
    listar: () => invoke('garcons:listar'),
    adicionar: (nome, codigo) => invoke('garcons:adicionar', nome, codigo),
    deletar: (id) => invoke('garcons:deletar', id),
  },

  // Balança serial
  balanca: {
    listarPortas:  ()     => invoke('balanca:listarPortas'),
    // opts: { porta, baud, modo } — modo 'continuo' ou 'enq'
    conectar:      (opts) => invoke('balanca:conectar', opts),
    desconectar:   ()     => invoke('balanca:desconectar'),
    status:        ()     => invoke('balanca:status'),
    solicitar:     ()     => invoke('balanca:solicitar'),
    ultimaLeitura: ()     => invoke('balanca:ultimaLeitura'),

    // Cada assinante recebe seu proprio unsubscribe. removeAllListeners derrubava
    // o listener das Configuracoes quando o modal de peso fechava.
    onPeso: (cb) => {
      const h = (_, leitura) => cb(leitura)
      ipcRenderer.on('balanca:peso', h)
      return () => ipcRenderer.removeListener('balanca:peso', h)
    },
    onStatus: (cb) => {
      const h = (_, status) => cb(status)
      ipcRenderer.on('balanca:status', h)
      return () => ipcRenderer.removeListener('balanca:status', h)
    },

    // Captura crua da porta, para suporte tecnico remoto.
    diagIniciar: () => invoke('balanca:diagIniciar'),
    diagParar:   () => invoke('balanca:diagParar'),
    diagAtivo:   () => invoke('balanca:diagAtivo'),
    onDiagnostico: (cb) => {
      const h = (_, d) => cb(d)
      ipcRenderer.on('balanca:diagnostico', h)
      return () => ipcRenderer.removeListener('balanca:diagnostico', h)
    },
  },
})

