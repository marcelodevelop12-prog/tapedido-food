# Estado do projeto

Atualizado ao fim de cada task. O que é permanente fica no `CLAUDE.md`;
aqui fica o que muda.

## Onde estamos

**Plano ativo:** `docs/superpowers/plans/2026-07-31-fundacao-passos-0-3.md`
**Task atual:** v1.4.1 publicada (PDV) e app do garçom publicado. A autenticação
por JWT está integrada e validada ponta a ponta nos dois apps. O que falta é o
portão de adoção: confirmar que a base de clientes migrou antes de fechar a RLS
das 10 tabelas e revogar o GRANT de `licencas`.
**Spec:** `docs/superpowers/specs/2026-07-31-remodelagem-tapedido-design.md`

## Contexto que não está no código

- Os primeiros lojistas reais entram em **01/08/2026**. Antes disso o schema é
  livre; depois, toda mudança de tabela vira migração com dado de cliente.
- O app do garçom é outro repositório: `C:\Users\ANDERSON\tapedido-food-garcom`,
  publicado em https://tapedido-food-garcom.vercel.app
- Referência de regra de negócio para delivery: `C:\Users\ANDERSON\DEPGEST`
  (mesmo domínio, TypeScript). `MecOS-APP OFICINA` foi avaliado e descartado —
  domínio de oficina mecânica, sem sobreposição.
- O anúncio promete 8 recursos que ainda não existem. Levantamento completo na
  seção 2 do spec.

## Decisões tomadas

| Data | Decisão | Motivo |
|---|---|---|
| 31/07 | Segurança antes de qualquer feature | Janela sem base instalada fecha em 01/08 |
| 31/07 | Todo o schema entra de uma vez na Task 2 | Depois de 01/08 vira migração arriscada |
| 31/07 | Baixa de estoque desconta o próprio produto, não ficha técnica | É o que o anúncio promete; sem cadastro extra |
| 31/07 | Testes só nos caminhos de dinheiro e estoque | Pega o que custa dinheiro sem virar projeto de testes |
| 31/07 | `db.js` fatiado por domínio junto de cada feature | Evita refatoração grande sem testes |
| 31/07 | Trabalhar direto na `main` | Projeto de um dev só, prazo de um dia; cada task commita separada e reverte sozinha |
| 31/07 | Não publicar nada por ora; features primeiro | Publicar em duas etapas dobraria o risco na véspera; sai tudo numa release só |

## Concluído

### Task 1 — Baseline limpo e memória do agente (31/07)

- Trabalho de segurança de 30/07 commitado em `4b8dddd1` (JWT no PDV, três
  Edge Functions, spec do app do garçom). Verificado antes de commitar que o
  diff não toca em caixa, pedido nem estoque.
- Removidos 7 worktrees abandonados em `.claude/worktrees/`, todos com último
  commit de maio/2026.
- Criados `CLAUDE.md` e este arquivo.

### Task 2 — Schema definitivo (31/07, `72d0fa36`)

Todas as colunas das 8 features entraram de uma vez, antes de existir dado de
cliente. Verificado que aplicam num banco novo e que o índice único parcial
recusa baixa dupla do mesmo pedido, aceita outro produto no mesmo pedido e não
atrapalha entrada manual repetida.

### Task 3 — Infraestrutura de teste (31/07, `5d38b50d`)

`npm test` passa a existir. Três obstáculos caíram: o ABI do `better-sqlite3`
(resolvido rodando sob `ELECTRON_RUN_AS_NODE`), o caminho fixo do banco
(`TAPEDIDO_DB_PATH`), e o `postcss.config.js` em ESM que o Node 18 lia como
CommonJS (config de postcss inline no `vitest.config.js`).

### Task 4 — Testes dos caminhos de dinheiro (31/07, `80af3df2`)

19 testes em 4 arquivos, todos verdes. Congelam o comportamento atual de
pedido, caixa, dashboard e relatórios.

### Task 5 — App do garçom adota o JWT (31/07, parcial)

Código pronto e compilando, commitado em `6f0cb89` no repo do garçom. **Teste
end-to-end e publicação pendentes** — ver bloqueio abaixo.

O que mudou lá: `src/lib/sessao.js` novo, `accessToken` no cliente Supabase com
fallback para a chave anon, e a validação migrou da tela de código da loja para
a de login (a Edge Function recebe os dois códigos juntos). Isso também fechou
uma brecha: a tela antiga respondia se um código de loja existia, o que
permitia varrer códigos válidos.

### Feature 1 — Impressora térmica de verdade (31/07, `460e14cb`)

O stub vazio virou `electron/database/impressao.js`. Cupom e comanda são
montados uma vez como lista de linhas e despachados para USB (spooler do
Windows, via `electron-pos-printer`) ou rede (ESC/POS cru em socket TCP na
porta 9100) — são transportes sem nada em comum além do texto.

Na tela de configuração, o nome da impressora deixou de ser digitado e virou
lista das instaladas: um espaço a mais no nome fazia a impressão falhar calada.
Tem botão de cupom de teste, que salva a configuração antes de imprimir.

Acentos são removidos de propósito — impressora térmica tem code page
inconsistente e "ção" saía como lixo.

### Feature 2 — Leitor de código de barras (31/07, `2eac7e60`)

`src/hooks/useLeitorCodigoBarras.js` + `produtos.buscarPorCodigoBarras`.

O leitor USB não tem driver: ele se apresenta como teclado. O que o distingue
de alguém digitando é a velocidade — mais de 60ms entre teclas reinicia o
buffer. Código não cadastrado e produto desativado dão mensagens diferentes,
porque são problemas diferentes para o lojista.

### Feature 3 — Adicionais e observação por item (31/07)

`src/pages/Pedidos/ModalItem.jsx` + `src/lib/precoItem.js`.

Clicar num produto que tem adicionais cadastrados abre o modal; produto sem
adicionais continua entrando direto no carrinho com um clique — o caminho
rápido do balcão não podia ficar mais lento. Qualquer linha do carrinho ganha
observação pelo lápis, inclusive produto sem adicionais.

A conta de preço saiu da tela para `src/lib/precoItem.js` e ganhou teste: o
componente React não é testável sob o runtime atual. De quebra, todo valor
agora volta arredondado em centavos — antes `12.90 + 2.50` entrava no pedido
como `15.400000000000002`.

O item guarda `precoBase` separado de `precoUnitario`; sem isso, editar os
adicionais de uma linha somaria duas vezes o que já estava embutido no preço.

### `JWT_SECRET` — resolvido (31/07)

O secret foi cadastrado e a Edge Function `entrar` saiu do 503. Testada de
ponta a ponta:

| Cenário | Resultado |
|---|---|
| Loja `4W48D8` + código `4321` | 200, token com `loja_id` certo |
| Token levado ao PostgREST | **200 — o Postgres valida a assinatura** |
| Código de garçom errado | 403 `Credenciais invalidas` |
| Loja inexistente | 403 (mesma mensagem — não dá para enumerar lojas) |
| Campos vazios | 400 |
| PDV, máquina errada | 403 `Licenca em uso em outra maquina` |
| PDV, licença revogada | 403 `Licenca revogada` |

O teste do PostgREST era o que importava: prova que o segredo cadastrado é
mesmo o do projeto. Com um valor aleatório, o token seria emitido normalmente
e só falharia depois da virada da RLS — quando já seria tarde.

### Feature 4 — Baixa automática de estoque (31/07)

`pedidos.criar` passou a descontar o estoque dentro da **mesma transação** do
pedido: ou os dois entram, ou nenhum entra. É o único caminho que cria pedido
no sistema, então não há venda que escape.

Três coisas que o caminho exigiu e não eram óbvias:

- **A venda de mesa não mandava o id do produto.** `Mesas.jsx` montava os itens
  só com nome, quantidade e preço. Sem o id, a baixa não teria como acontecer —
  e o pedido entraria normal, sem nada indicando o motivo.
- **O item vindo do garçom traz UUID do Supabase, não o id local.**
  `resolverMenuItemId` traduz pela coluna `menu_items.supabase_id`.
- **Linhas repetidas do mesmo produto viram uma baixa só.** Dois X-Burguer com
  observações diferentes são duas linhas; sem somar antes, o índice único
  recusaria a segunda em silêncio e o estoque ficaria alto.

A idempotência é do banco (`idx_estoque_ref`), não de heurística em código —
`INSERT OR IGNORE` e o saldo só muda se a linha entrou. Isso é o que segura o
eco do realtime chegando junto com o PDV.

Junto veio `itens_pedido.custo_unitario`, congelado no momento da venda. Sem
ele, o relatório de custo × lucro leria o custo atual e uma alta do fornecedor
reescreveria o lucro de meses já fechados — sem volta.

Efeito colateral bom: o alerta de estoque baixo do Dashboard já existia mas era
letra morta, porque o estoque só mexia por lançamento manual. Agora ele vale.

### Feature 5 — Entregadores e kanban de delivery (31/07)

**Cadastro de entregadores** em Configurações → Entrega, junto das zonas: é a
mesma decisão do lojista, na mesma tela. Backend ganhou `atualizar` e `deletar`
(com whitelist de colunas, igual `pedidos.atualizar`).

`deletar` **desativa, não apaga**. `pedidos.entregador_id` aponta para lá;
apagar a linha faria o pedido antigo perder o nome de quem entregou. Por isso
`listar()` devolve só os ativos por padrão e `listar(true)` inclui os inativos
— é assim que a tela permite reativar quem voltou.

**Kanban** substituiu a lista com filtros. Quatro colunas do fluxo (Novos,
Preparando, Prontos, A Caminho); entregue e cancelado saem para a aba
Finalizados, senão no fim do dia a tela vira uma parede de pedidos que ninguém
precisa mais olhar. Pedido de mesa entra já como `entregue` e nunca aparece no
fluxo.

Cada card mostra **há quanto tempo está parado naquela etapa** — âmbar aos 15
min, vermelho aos 30. É o número que evita o pedido esquecido; a hora de
entrada não diz nada depois que o salão enche.

Isso exigiu `pedidos.atualizar` carimbar `status_alterado_em` **só quando o
status muda**. `atualizado_em` não serve: ele muda também ao trocar o
entregador, e o cronômetro da etapa zeraria sem o pedido ter andado.

### Feature 6 — Categorias, custo × lucro e PDF (31/07)

**Bug de dinheiro encontrado e corrigido.** `relatorios.vendas` somava pedidos
*e* `caixa_movimentacoes`, mas — ao contrário do dashboard — não excluía
`tipo_entrega = 'mesa'`. Toda venda de salão aparecia **em dobro** no relatório.
Uma venda de R$ 60 virava R$ 120. Provado com teste antes de corrigir; o teste
ficou.

**Custo × lucro** (`relatorios.custoLucro`) usa o `custo_unitario` congelado em
`itens_pedido` pela Feature 4, não o cadastro atual. Mesa entra aqui (itens de
mesa só existem em `itens_pedido`, não há segunda fonte para duplicar).
Produto sem custo cadastrado é marcado: senão o lucro sairia igual à receita e
o lojista formaria preço em cima de um número inflado.

**PDF** passou a exportar a aba aberta. Antes o botão gerava sempre a tabela de
vendas — pedir o relatório de estoque devolvia o de vendas, sem aviso.

**Categorias** deixaram de ser lista fixa no código. A tabela `categorias` já
existia e nunca era usada; agora é semeada com as mesmas 6 categorias que
estavam no código, então o primeiro dia é idêntico para quem já usa.

Renomear reescreve a categoria dos produtos, porque `menu_items.categoria`
guarda o **nome**, não o id — sem isso os produtos apontariam para uma
categoria inexistente e sumiriam dos filtros. Remover é recusado enquanto
houver produto usando, com a contagem na mensagem.

## 🚧 BLOQUEIO ATIVO — a virada da RLS depende de adoção, não mais de código

**O código acabou.** O que faltava aqui era a integração com a Edge Function
`entrar` e ela está pronta, publicada e validada ponta a ponta nos dois apps
(ver a seção da v1.4.1). O bloqueio que resta é de calendário, não de
implementação: as versões novas precisam chegar às máquinas dos clientes.

O histórico deste bloqueio, mantido porque explica a ordem: em 02/08 o JWT do
PDV não estava na versão instalada — a tag `v1.2.0` apontava para `f720c792` e
o commit que ensina o PDV a pegar token, `4b8dddd1`, é posterior. Todo PDV
instalado falava com o Supabase usando a chave anon crua.

Existe uma licença real ativada em máquina de cliente (loja
`ed3a1bc2-dfc9-4fd0-b1be-0102cc80d191`). Virar a RLS antes de esse PDV estar
atualizado **para a sincronização dele** — silenciosamente, porque o cliente
não vê erro de RLS, vê dado que não chega.

Ordem obrigatória:

1. Publicar o app do garçom (Vercel). Seguro: sem token, cai no fallback anon.
2. ~~Publicar release do PDV com o JWT.~~ **Feito em 02/08 —
   [v1.3.0](https://github.com/marcelodevelop12-prog/tapedido-food/releases/tag/v1.3.0)
   publicada no GitHub Releases (`latest.yml` + instalador + blockmap), release
   real, não draft. `electron-updater` de cada PDV instalado vai puxar sozinho.
3. **Confirmar que a base de clientes migrou** para a 1.4.1 (PDV) e para o
   garçom novo. **É o passo em aberto.**
4. Só então virar a RLS.

O passo 3 é o portão e não dá para apressar: depende do auto-update chegar na
máquina de cada cliente. Enquanto a RLS não vira, nada está quebrado — mas as
10 tabelas (`pedidos`, `mesas`, `comandas`, `comanda_itens`, `itens_pedido`,
`configuracoes`, `garcons`, `lojas`, `menu_items`, `zonas_entrega`) seguem com
política `qual: true` para `anon`: qualquer um com a chave do binário lê e
escreve dado de **qualquer loja cliente**, não só da própria. Confirmado no
banco, não é suposição.

**Atualização 03/09 — o mesmo portão vale para a tabela `licencas`.** A
auditoria confirmou que `anon` tem hoje SELECT em `chave`/`status`/`machine_id`
e UPDATE de ativação em `licencas` (RLS com `qual=true`). Com a chave anon, que
vai dentro do instalador, dá para **listar o estoque de chaves não vendidas e
ativar qualquer uma de graça**. A v1.4.0 remove do app os dois fallbacks que
exigiam esse GRANT, mas revogar o GRANT antes de a 1.4.0 estar rodando nas
lojas quebra a ativação de quem ainda está em versão antiga. Ordem: publicar a
1.4.0 → confirmar que os PDVs atualizaram → revogar SELECT/UPDATE de `anon` em
`licencas`.

**Atualização 04/09 — o GRANT continua aberto, e o portão é o mesmo.** A parte
do app está feita desde a 1.4.0 e a 1.4.1 já está publicada, mas revogar antes
de a base migrar quebra a ativação de quem ficou para trás. Os dois
fechamentos — RLS das 10 tabelas e GRANT de `licencas` — esperam o mesmo sinal:
confirmação de que os clientes estão na versão nova.

## Próximo

1. ~~Publicar o app do garçom e uma release do PDV.~~ **Feito em 04/09** — ver
   a seção da v1.4.1.
2. **Confirmar a adoção da versão nova pela base de clientes.** É o portão dos
   dois fechamentos abaixo, e o único item que não depende de escrever código.
3. Task 6: virada da RLS das 10 tabelas + revogação do GRANT de `anon` em
   `licencas`, só depois do passo 2.

Features restantes do anúncio, na ordem de risco de reclamação:

4. Baixa automática de estoque em `pedidos.criar`, com o ledger idempotente
   que a Task 2 já preparou.
5. Cadastro de entregadores (tela) e kanban de delivery de verdade.
6. Categorias personalizadas, relatório de custo × lucro e exportação em PDF.

## Rodada de ajustes pós-teste (31/07, antes da release)

O usuário testou o app e trouxe 13 itens. Pedido explícito: o item 2
(estoque como insumo) fica por último porque exige decisão de modelagem —
os outros 12 entraram nesta sessão.

**Bugs corrigidos, todos com a mesma causa raiz: o mock de
`src/lib/api.js` (modo browser/preview) guardava dados fixos, sem estado.**
Cada "ação" no mock devolvia sempre a mesma resposta, então a tela seguinte
(`carregar()`) sobrescrevia a atualização otimista com o dado velho.

- **Item 9** — Financeiro: `pagarConta`/`receberConta` no mock não mutavam a
  lista; `contasPagar`/`contasReceber` viraram arrays mutáveis no escopo de
  `mockApi()`, igual o padrão já usado em `entregadores`/`categorias`.
- **Item 11** — Caixa: `sessaoAtual()` no mock devolvia sempre uma sessão
  aberta fixa, e `fechar()` não zerava nada — por isso "reabria sozinho".
  Agora há um `caixaSessao` mutável; `fechar()` põe `null` e `abrir()` cria
  sessão nova com totais zerados.
- **Item 13** — Mesas: o listener `onComandaFechada` (evento vindo do app do
  garçom via IPC) chamava `api.mesas.listar()` — um replace completo pelo
  SQLite local, cuja coluna `status` não reflete mesas que o garçom abriu
  direto no Supabase. Piscava as outras mesas como livres por alguns segundos
  até o próximo evento corrigir. `useRealtimeMesas` já tem assinatura própria
  e mais precisa em `comandas`; o listener agora só recarrega `comandas`.

**Backend real (Electron/SQLite) verificado correto nesses três — só o
mock estava errado.** Não testado ao vivo em Electron desta vez (app não foi
aberto nesta sessão); os 84 testes de Vitest continuam verdes e o
`build:react` segue limpo.

**Features novas:**

- **Item 1** — menu lateral: "Pedidos" reordenado para logo após "Dashboard"
  (`src/components/Layout.jsx`).
- **Item 3** — logo da loja: campo `lojas.logo` (coluna já existia, nunca
  usada) recebe upload por `<input type="file">` + `FileReader` → data URL,
  sem IPC novo. Ainda não é impresso no cupom térmico (`impressao.js` é só
  texto) — se isso for esperado, é tarefa separada.
- **Item 4 e 5** — Configurações → Licença perdeu o bloco duplicado (2º
  "Comprar Licença", "Falar com Suporte", "2ª licença 40% off") e a caixa
  "Sobre o TáPedido Food" redundante com a aba própria. A aba Sobre passou a
  mostrar tipo de licença + versão, perdeu a seção Suporte e a frase sobre
  SQLite; manteve "Verificar Atualizações".
- **Item 10** — upload de imagem do produto: o caminho Electron
  (`window.api.imagem.salvar`, diálogo nativo) já existia e funcionava; só
  não aparecia fora do Electron. Adicionado fallback com
  `<input type="file">` + data URL para quem testa pelo browser.
- **Item 8** — responsável do caixa: colunas `caixa_sessoes.aberto_por` /
  `fechado_por` (migration idempotente), campo obrigatório no modal de
  abrir/fechar, exibido como "Aberto por" no resumo. Não existe tela de
  histórico de sessões passadas — ficou só no registro da sessão atual.
- **Item 7** — cadastro de clientes: tabela `clientes` nova (telefone como
  chave única). `pedidos.criar` grava/atualiza o cliente sempre que
  `tipoEntrega !== 'mesa'` (mesa não tem telefone real). No Novo Pedido, sair
  do campo telefone busca o cadastro e preenche nome/bairro/endereço — só
  campos vazios, não sobrescreve o que o balconista já digitou.
- **Item 6** — backup: `db.backup()` nativo do better-sqlite3 (cópia
  consistente mesmo com WAL ativo) para exportar; restaurar fecha a conexão,
  apaga os sidecars `-wal`/`-shm`, copia o arquivo escolhido por cima do banco
  e reinicia o app (`app.relaunch()`) — só um processo novo abre o banco
  trocado com segurança. Validação mínima antes de sobrescrever: confere que
  o arquivo tem a tabela `pedidos`. Aba nova em Configurações.

**Item 12** — escopo decidido com o usuário: rateio simples, sem papéis de
usuário nem login (isso viraria projeto separado, arriscado demais pra
véspera de lançamento). Implementado em `ModalPagamento` (`Mesas.jsx`):
contador de pessoas + "valor por pessoa" calculado na hora de fechar a
conta. Não muda como o pagamento é registrado — continua um total único, uma
forma de pagamento só; é só o cálculo pra dizer quanto cada um paga.

## Item 2 (parte 1) — editar produto pela tela de Estoque (31/07)

**Causa raiz: não era bug, era funcionalidade que nunca existiu nessa tela.**
`Estoque.jsx` só tinha "Entrada" e "Ajustar", os dois abrindo
`ModalMovimentacao` — um formulário de *quantidade*, não de cadastro. Não
havia nenhum caminho, quebrado ou não, para editar nome/categoria/preço/
custo/unidade/código de barras/imagem a partir dessa tela. O backend
`produtos.atualizar` (usado pelo Cardápio) já fazia tudo isso corretamente —
confirmado por `test/produtos.test.js` (4 testes novos) antes de mexer em
qualquer UI, para não corrigir algo que já funcionava.

Adicionado botão "Editar" por linha, abrindo o mesmo `FormProduto` que o
Cardápio usa. Testado ao vivo no browser: editar o preço do X-Burguer pela
tela de Estoque e ver o novo valor refletido no Cardápio — os dois batem no
mesmo `menu_items`. 88 testes verdes, `build:react` limpo.

**Modelagem de insumo/ficha técnica (parte 2 do item 2) continua em aberto**
— usuário pediu para não mexer nisso ainda ("depois voltamos a isso").

## Separação PDV × Pedidos (31/07)

O menu "Pedidos" misturava balcão (catálogo/carrinho/pagamento) com
acompanhamento pós-venda (esteira Novos/Preparando/Prontos/A Caminho). Só
navegação mudou — nenhum dado novo, nenhuma tabela nova.

- `src/pages/PDV/PDV.jsx` (novo) — rota `/pdv`, primeiro item do menu, logo
  após Dashboard. Renderiza o mesmo `NovoPedido` que já existia; ao criar um
  pedido, remonta via `key` para zerar carrinho e ficar pronta pro próximo
  cliente sem sair da tela — igual um PDV de verdade, não devolve o
  balconista pro dashboard a cada venda.
- `Delivery.jsx` (a tela "Pedidos") perdeu o botão "+ Novo Pedido" e o modal
  que ele abria — a esteira agora só mostra status. Continua sendo o mesmo
  componente, mesma leitura de `api.pedidos.listar()`.
- Testado ao vivo: pedido criado em `/pdv` aparece na coluna "Novos" de
  `/delivery` sem nenhum passo manual — os dois batem no mesmo `pedidos`
  local/Supabase, como já batiam antes.

## Rodada de QA com cliente real (31/07 → 01/08, antes da release)

Usuário testou com venda real e trouxe mais três problemas.

**Balcão não devia passar pela esteira de delivery.** Venda presencial (mesa
ou balcão) já foi aceita no ato — pedir "Aceitar Pedido" depois não faz
sentido pra esse tipo de negócio. `PDV.jsx` passou a abrir `NovoPedido` com
`tipoInicial="balcao"`; ao finalizar, `tipo === 'balcao'` pula
`pedidos.criar` com esteira e vai direto pra `caixa.registrarVendaDelivery`
(mesmo caminho que mesa usa), com `refExterna` pra não duplicar. Pedido some
da tela Pedidos e cai direto no caixa.

**Entregador não tinha onde ser atribuído na venda.** Campo opcional
adicionado em `NovoPedido.jsx`, só aparece pra `tipo === 'entrega'` e só se
houver entregador cadastrado — não força cadastro pra quem não usa.

**Não existia cadastro de clientes visível.** `src/pages/Clientes/` nova:
busca, tabela, criar/editar. O backend (`clientes.criar/atualizar`) já
existia desde o Item 7, só faltava tela.

**Pedido de mesa fechado pelo garçom não virava venda no PDV — bug de
dinheiro escondido.** `comandas` UPDATE (status→fechada) no
`supabaseSync.js` lançava no caixa mas nunca chamava `db.pedidos.criar`;
por isso a venda ficava fora de qualquer relatório que lê `pedidos` (nenhum
relatório de receita usa essa fonte pra mesa, mas outros consumos, tipo
histórico de pedidos, ficavam cegos pra ela). Corrigido: o mesmo handler
agora também cria o `pedidos` com os itens da comanda.

**Itens da comanda não apareciam na esteira em tempo real pro garçom
acompanhar.** Criada `pedidos_cozinha` — tabela separada, **sem nenhum
campo de dinheiro**, de propósito: reusar `pedidos`/`itens_pedido` exigiria
auditar de novo toda query de receita documentada acima. Cada item inserido
via `comanda_itens` (Supabase) vira uma linha aqui; a esteira (`Delivery.jsx`)
lê `pedidosCozinha.listar()` junto com `pedidos.listar()` e mostra como
card (`CardCozinha`) com o fluxo Novo→Preparando→Pronto→Entregar à Mesa.
Ao fechar a conta (`Mesas.jsx` ou o UPDATE do Supabase), todos os tickets
da mesa são marcados `entregue` via `pedidosCozinha.resolverPorMesa`.
Push notification pro app do garçom quando fica "Pronto" — combinado com o
usuário que fica pra próxima atualização.

**Cadastro de colaboradores.** Tabela `colaboradores` (nome + função),
funções fixas pré-cadastradas (Garçom/Caixa/Gerente) — tela em
Configurações, mesmo padrão de `entregadores` (soft-delete). Passam a ser
selecionáveis ao abrir/fechar caixa, substituindo o campo de texto livre.

**Histórico de Caixa.** `caixa.sessoes(dias)` no backend; seção sempre
visível na tela de Caixa com filtro 7/15/30 dias — sem isso não havia como
auditar quem abriu/fechou.

**Estoque também cadastra produto, não só ajusta quantidade.** Botão "Novo
Produto" adicionado na tela de Estoque, abrindo o mesmo `FormProduto` do
Cardápio — pra quem pensa em "cadastrar estoque" (refrigerante, cerveja)
sem passar pela tela de Cardápio.

88 testes verdes, `build:react` limpo. Verificação completa ao vivo (todos
os fluxos desta rodada) explicitamente adiada pelo usuário pra depois da
release ("deixa para testar só no final").

## v1.4.0 — rodada de segurança e balança (03/09)

Auditoria completa do projeto (segurança + integridade de dados) seguida da
correção de 5 dos 10 achados. O recorte foi do usuário: entrou o que é barato e
de alto impacto, ficou para depois o que exige decisão de produto ou dinheiro.

195 testes verdes (eram 131 antes da rodada), `build:react` limpo, instalador
`tapedido-food-setup-1.4.0.exe` gerado com `--publish never`.

### Licenciamento sem fallback local

Os dois blocos que consultavam e **escreviam** em `licencas` direto pelo client
Supabase — um em `licenca.ativar`, outro em `verificarPeriodicamente` — foram
removidos. Rodavam com a chave anon, que vai dentro do binário distribuído, e
eram o motivo pelo qual o GRANT de `anon` precisava continuar aberto. Toda
ativação e verificação passa agora só pelas Edge Functions `licenca-ativar` e
`licenca-verificar`, que rodam com service role.

Com a Edge fora do ar a ativação falha com mensagem clara em vez de contornar
por fora. É o preço aceito: fallback que contorna autenticação é a própria
falha de segurança.

Guarda de regressão em `test/licenca.test.js`: o teste lê o fonte de `db.js`,
`main.js`, `supabaseSync.js`, `sessaoSupabase.js` e `supabaseClient.js` e falha
se `from('licencas')` reaparecer em qualquer um deles.

As Edge Functions já distinguiam os quatro casos de erro com mensagem própria
(não encontrada / revogada / já ativada em outra máquina / erro interno), então
não foram tocadas. Detalhe conhecido: respostas 4xx e 5xx são achatadas pelo
`supabase-js` em `error`, e o app as mostra como falha de conexão — só os casos
de negócio (HTTP 200 com `sucesso:false`) chegam com o texto exato.

### Fechamento de mesa atômico

Era o buraco mais caro. `Mesas.jsx` fazia três chamadas IPC soltas — caixa,
comanda, pedido — cada uma com seu próprio `catch`. Uma queda entre a primeira
e a terceira deixava **dinheiro no caixa sem pedido no histórico**, a mesma
classe de bug que já tinha escondido meses de venda de salão. Pior: a UI
limpava a mesa antes das chamadas, então ela ficava verde mesmo com tudo
falhando.

Agora existe `mesas.fecharConta` (IPC `mesas:fecharConta`), que roda os três
passos numa `db.transaction`. O sync com o Supabase acontece **depois** do
commit — rede não pode acontecer dentro de transação do SQLite. A UI só libera
a mesa depois de sucesso confirmado.

Para isso o fechamento local de comanda foi separado do sync (`fecharComandaLocal`
e `sincronizarFechamentoComanda`); `comandas.fechar` foi reescrita sobre os
mesmos helpers e mantém o comportamento.

O teste de atomicidade injeta falha de verdade (`DROP TABLE itens_pedido` no
meio) e confirma que caixa, pedido, comanda e mesa voltam ao estado anterior.

### Instância única e dedupe garantido pelo banco

Faltava `app.requestSingleInstanceLock()`. Duas instâncias abriam o mesmo
SQLite e geravam número de pedido repetido, duas sessões de caixa abertas e
venda lançada em dobro. A segunda instância agora devolve o foco para a
primeira e sai.

O dedupe de `ref_externa` era um SELECT **fora** da transação — as duas
instâncias atravessavam o check antes de qualquer INSERT. Passou para dentro da
transação, com um índice `UNIQUE` parcial como última linha de defesa, e o erro
de constraint é tratado como duplicata.

`pedidos.criar`, `caixa.abrir`, `lancarVenda` e os ajustes de caixa passaram a
usar `BEGIN IMMEDIATE`: o `BEGIN` deferido não protege entre processos, ele só
descobre o conflito na hora de escrever.

### Migration automática de `ref_externa` duplicada

O índice único não é criado num banco que já tem duplicata gravada. Em vez de
depender de alguém rodar script em cada loja, a limpeza virou migration, que
roda sozinha a cada abertura do app, antes de qualquer tela.

Para cada grupo duplicado mantém a linha de **menor `id`** — a ordem real de
gravação atribuída pelo SQLite, imune a relógio de máquina que anda para trás
ou empata no mesmo segundo, ao contrário de `criado_em`.

Também **desconta o valor do total da sessão de caixa, inclusive de sessões já
fechadas**. Os dois únicos caminhos que inserem em `caixa_movimentacoes` somam
no total da sessão na mesma transação, então a duplicata contou duas vezes lá
também; apagar a linha sem descontar deixaria o caixa mais errado do que antes.
Forma de pagamento fora das quatro colunas conhecidas não é descontada, porque
nunca somou em coluna nenhuma. Decisão do usuário, tomada com o efeito sobre
sessões fechadas explícito.

Tudo fica registrado na tabela nova `migration_log` — uma linha por
movimentação removida, com ids, valor, forma, sessão, coluna ajustada e
timestamps. É o histórico para quando um cliente reclamar de caixa.

Idempotente de verdade: sem duplicata, não toca em nada.

`scripts/diagnostico-ref-externa.js` continua no repositório, mas **como
ferramenta de suporte, não como etapa de release** — lê um `.db` de fora, em
modo somente-leitura, e mostra o que a limpeza automática removeu.

### Whitelist de protocolo no `openExternal`

`ipcMain.handle('shell:openExternal', (_, url) => shell.openExternal(url))`
aceitava qualquer string do renderer. No Windows, `file:///C:/...exe` executa o
binário — qualquer XSS futuro viraria execução de código. Agora passa por
`electron/urlExterna.js`, que aceita só `https:`, `http:`, `mailto:` e `tel:`.
Usa `new URL()` em vez de comparar prefixo, senão `https-evil://` passaria.

### Sangria e suprimento transacionais

`INSERT` da movimentação e `UPDATE` do total da sessão eram duas operações
soltas, e nenhuma das duas validava sinal. **Sangria negativa aumentava o
caixa**, porque `total_sangria` é subtraído no fechamento. Agora as duas viram
uma transação só e valor não positivo é recusado. `caixa.abrir` também recusa
valor inicial negativo.

### Balança Toledo/Filizola

A integração antiga era um regex genérico que procurava qualquer número na
linha, com `ReadlineParser` quebrando em `\r\n` — errado para um protocolo
binário cujo terminador pode ser ETX. `electron/balanca.js` foi reescrito com
leitura por byte e framing STX/ETX real: pacote é STX + 5 dígitos ASCII + CR ou
ETX, e o corpo é validado antes de virar peso. Pacote corrompido, truncado ou
com sinal negativo nunca vira leitura válida — vira log ou "peso indisponível".

Dois modos, selecionáveis em Configurações: **Contínuo** (a balança envia
sozinha) e **Sob demanda (ENQ)** (o PDV escreve `0x05` e espera resposta, com
timeout de 1s e erro explícito). Os dois existem porque o parâmetro C14 da
Prix Plus decide qual vale, e isso não dá para descobrir lendo código.

Outras correções da mesma frente: conexão automática no boot (antes o operador
tinha que clicar "Conectar" toda vez que abria o PDV); evento de status para o
renderer saber que a balança caiu; peso com validade de 3 segundos no
`ModalPeso`, senão o último valor ficava na tela em verde como se fosse atual;
e `asarUnpack` de `@serialport/**` — sem isso o binding nativo ficava preso
dentro do asar e a integração inteira falharia em produção.

**Modo Diagnóstico** em Configurações → Balança: captura os bytes crus da porta
em hexa com timestamp, sem filtro nenhum, com botão de copiar tudo. Existe
porque o teste com a balança real acontece na loja do cliente, sem acesso
físico nosso — é a única forma de descobrir qual protocolo o C14 está usando.

### Achados da auditoria que ficaram para depois

Recorte do usuário, por ordem do relatório:

- **#2 — sem tolerância offline.** `ultima_verificacao` é gravada em três
  lugares e **nunca lida**. Licença forjada no SQLite local funciona
  indefinidamente enquanto a máquina ficar sem rede. Depende de decisão de
  produto: quantos dias o app tolera sem revalidar.
- **#3 — restore de backup aceita banco arbitrário.** A validação só confere
  que existe uma tabela `pedidos`. Um `.db` preparado pode trazer licença
  ativada ou dados financeiros forjados.
- **#7 — nome de coluna interpolado no SQL** em `loja.update`,
  `produtos.atualizar`, `mesas.atualizar`, `fornecedores.atualizar` e
  `zonas.atualizar`. Os valores são parametrizados; as chaves do payload, não.
  O padrão certo já existe no projeto (`entregadores`, `colaboradores`,
  `config.update`).
- **#9 — auto-update sem assinatura de código.** Sem certificado, o
  electron-updater não tem publisher para verificar; a integridade fica no
  SHA512 do `latest.yml` servido por HTTPS.
- **#10 — dinheiro em float sem arredondamento.** Não existe um `toFixed` ou
  `Math.round` em nenhum lugar de `db.js`; os totais da sessão acumulam float.

## v1.4.1 — 401 e realtime que cai calado (04/09)

Rodada curta, com um tema só: os dois pontos em que o app continuava **com cara
de funcionando depois de já ter perdido o acesso** ao Supabase. Nenhum dos dois
morde hoje — os dois mordem no dia em que a RLS fechar, que é justamente quando
seria tarde para descobrir.

251 testes verdes (eram 195 ao fim da 1.4.0), instalador
`tapedido-food-setup-1.4.1.exe` publicado em
[v1.4.1](https://github.com/marcelodevelop12-prog/tapedido-food/releases/tag/v1.4.1)
com os três assets. O app do garçom saiu junto, no commit `eb83e48`, em
https://tapedido-food-garcom.vercel.app.

### A `entrar` está integrada e validada nos dois apps

Este era o buraco de fundo, e ele fechou. A Edge Function `entrar` troca
credencial por um JWT com a claim `loja_id`, e agora os dois apps a chamam,
guardam o token e o usam no lugar da chave anon crua — via `accessToken` do
`createClient`, que cobre REST **e** Realtime de uma vez.

Validado ponta a ponta, com dado real de cliente, decodificando o token
localmente (nunca em jwt.io: colar ali um token de 30 dias válido é entregar uma
credencial funcionando a terceiros). As claims conferidas, nos dois apps:

| Claim | Valor | Por que importa |
|---|---|---|
| `loja_id` | UUID da loja | é a claim em que as políticas vão se apoiar |
| `role` | `anon` | mantém os GRANTs de hoje; outro valor trocaria a role do PostgREST e quebraria tudo |
| `origem` | `pdv` / `garcom` | confirma que a função pegou o ramo certo |
| `exp − iat` | 30 dias | folga proposital: PDV de restaurante fica dias sem internet decente |

O PDV guarda a sessão em `sessao-supabase.json` no `userData` (a pasta é
`tapedido-food`, o `name` do `package.json`, e não "TáPedido Food"); o garçom,
em `localStorage`. Não existe log de sucesso — só de falha
(`[sessao] entrar indisponível/recusou/falhou`). Silêncio no log mais o arquivo
criado com `expira_em` no futuro é o sinal de que deu certo.

### 401 tratado nos dois apps

Renovar só pelo relógio não cobria tudo: o servidor pode recusar um token que
**ainda não venceu** — segredo do projeto trocado, sessão invalidada. Sem isto o
PDV ficaria com um token recusado até a próxima janela de renovação, que é de
dias.

O tratamento vive no `global.fetch` do `createClient`, único ponto por onde toda
chamada REST passa; deixar isso a cargo de cada consulta garantiria que alguma
esquecesse. No PDV, o 401 dispara uma renovação e **repete a chamada uma vez**
com o token novo (só o `Authorization` — `apikey` identifica o projeto, não a
sessão). Renovação falhou: devolve o 401 e o fallback da chave anon segue
valendo, como antes. Depois de uma falha há espera de 60 s: servidor de licença
fora do ar não pode virar centenas de chamadas a `entrar` num turno de almoço.
No garçom não há renovação silenciosa possível (ver abaixo), então o 401
descarta a sessão e leva à tela de login.

**403 fica de fora, de propósito.** É a RLS negando a linha com token válido —
exatamente o que vai passar a acontecer no dia da virada. Deslogar por 403
tiraria o garçom do salão por causa de uma consulta a dado de outra loja.

`renovarSessaoSupabase` ganhou `{ forcar: true }` porque no 401 o token pode
estar dentro do prazo e mesmo assim ter sido rejeitado; a checagem de prazo
diria "não precisa" e deixaria o PDV travado. Quem sabe ler a chave de licença é
o `db.js`, então ele **registra** o renovador no `sessaoSupabase`, em vez de o
`sessaoSupabase` passar a conhecer o banco.

### Realtime que caía calado

O `accessToken` cobre REST e WebSocket, mas um token recusado no socket **não
vira 401**: o subscribe só reporta `CHANNEL_ERROR` e a aplicação segue rodando
com a tela congelada no último dado recebido. No PDV é a pior falha possível —
o dono olha o caixa consolidado, vê um número plausível e acredita.

A regra é a mesma nos três lugares que a implementam (`realtimeSupervisor.js` no
processo principal, `src/lib/realtimeSaude.js` no renderer, e o arquivo de mesmo
nome no app do garçom):

1. falhou → renova a sessão e remonta o canal, **uma vez**;
2. falhou de novo → estado `caido`, e **para**. Nada de tentar em laço:
   reconexão em loop já foi o que estourou cota de egress neste projeto;
3. voltou (`SUBSCRIBED`) → estado `ok` e o direito a uma nova tentativa, senão
   um tropeço de rede pela manhã deixaria o app sem realtime até alguém
   reiniciar.

`CLOSED` não é falha: é o que o `removeChannel` provoca ao desmontar a tela.

O supervisor precisa **sobreviver à reconexão** — o canal novo reporta status no
mesmo callback. Criar um supervisor novo a cada tentativa zeraria o orçamento de
tentativas e traria o laço de volta. É o tipo de detalhe que um teste pega e uma
leitura não: o caso explícito é dez quedas seguidas resultando em uma única
tentativa.

O PDV consolida os **quatro** canais num estado só — os três do renderer mais o
do processo principal (`comanda_itens`, por onde chega o pedido do garçom para a
cozinha), que reporta o dele por IPC. O operador não precisa saber qual caiu, só
que a tela parou de se atualizar sozinha.

O indicador é uma **barra fixa**, não um toast: toast some, e quem estava
atendendo o balcão não veria. No PDV fica logo abaixo do cabeçalho, empurrando o
conteúdo — acima dos números do caixa, que é o lugar onde o dado desatualizado
engana.

### App do garçom: sessão expirada deixou de ser silenciosa

`precisaRenovar()` era código morto — exportado e nunca chamado. O token vale 30
dias e nada checava isso: vencido, o cliente Supabase caía na chave anon **em
silêncio**. Hoje funciona; no dia do corte, para de gravar pedido sem avisar
ninguém.

Virou `expirando()`, consultada no arranque, ao voltar para o primeiro plano (o
celular do garçom vive minimizado) e a cada 30 min. Perto de vencer, sessão e
garçom são descartados e a tela de login volta com um aviso. O código da loja
fica gravado, para não redigitar.

**Não há renovação silenciosa, e é decisão de produto do usuário.** Ela exigiria
guardar o código de 4 dígitos no aparelho, e aí quem pegasse o celular teria
acesso indefinido, não só até o token vencer. Relogar uma vez por mês é o preço.

Armadilha que só apareceu ao testar: descartar sessão e garçom **juntos** não é
detalhe. Descartando só a sessão, o efeito de arranque deixa de ser idempotente
— na segunda passada do StrictMode, `expirando()` já é `false` com o garçom
ainda gravado, e o app cai direto nas mesas sem sessão, em laço de render.

Verificação manual nos dois apps (o repo do garçom segue sem infraestrutura de
teste, por decisão do usuário): sessão perto de vencer, 401 real do servidor,
sessão boa, e dez quedas do canal virando uma tentativa só.

## Pendente

- **Confirmar em campo qual modo da balança funciona** (Contínuo ou ENQ) com a
  Prix Plus real, usando o Modo Diagnóstico. Não dá para saber lendo código.
- **Fechar a RLS das 10 tabelas** (`pedidos`, `mesas`, `comandas`,
  `comanda_itens`, `itens_pedido`, `configuracoes`, `garcons`, `lojas`,
  `menu_items`, `zonas_entrega`), hoje com `qual: true` para `anon`. **É o item
  crítico pendente.** O código dos dois apps está pronto e publicado; falta só
  confirmar que a base de clientes migrou para a 1.4.1 e para o garçom novo.
  As políticas passam a ser `using ((auth.jwt() ->> 'loja_id')::uuid = loja_id)`
  — quem usar a chave anon crua não tem a claim e é negado, que é exatamente o
  corte desejado, sem mexer em GRANT nenhum.
- **Revogar SELECT/UPDATE de `anon` em `licencas`** (achado #1 da auditoria) —
  mesmo portão do item acima. A parte do app saiu na 1.4.0 e a 1.4.1 já está
  publicada; revogar antes de a base migrar quebra a ativação de quem ficou
  para trás.
- **Alerta de downtime das Edge Functions** — não há nada configurado no
  repositório (sem `config.toml`, sem webhook, sem log drain). Se existe algo
  no painel do Supabase, não dá para verificar pelo código.
- **Achados #2, #3, #7, #9 e #10 da auditoria** — ver seção acima.
- **Item 2 (parte 2)** — decisão de modelagem: `menu_items` hoje é o próprio
  produto vendável, sem insumo/ficha técnica. Aguardando o usuário — próxima
  atualização.
- Push notification pro app do garçom quando o ticket da cozinha fica
  "Pronto" — próxima atualização.
- App do garçom aparecendo "Offline" na tela demo: mencionado pelo usuário,
  não investigado — não ficou claro se é só mock da demonstração ou conexão
  real quebrada.
- Verificação end-to-end completa da rodada de QA acima (mesa fechada pelo
  garçom virando pedido, esteira da cozinha, colaboradores no caixa,
  histórico) — adiada pelo usuário pra depois da release publicada.
- **Confirmar a adoção da 1.4.1 e do garçom novo pela base de clientes.** Não é
  tarefa de código: é o portão dos dois fechamentos acima, e o único item que
  ainda separa o projeto de ter os dados de cada loja isolados de verdade.
