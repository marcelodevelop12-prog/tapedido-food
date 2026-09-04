/**
 * Saúde dos canais de Realtime, vista pela tela do PDV.
 *
 * POR QUE
 * O canal do Supabase cai calado: um token recusado no WebSocket não vira 401,
 * o subscribe só reporta `CHANNEL_ERROR` e a tela segue mostrando o último dado
 * que chegou. Sem um aviso visível, o dono olha o caixa consolidado, vê um
 * número plausível e acredita — que é exatamente o que não pode acontecer.
 *
 * A regra é a mesma de electron/realtimeSupervisor.js (que vigia o canal do
 * processo principal) e do app do garçom: falhou, renova e reconecta UMA vez;
 * falhou de novo, marca `caido` e para. Nada de laço de reconexão.
 *
 * Este módulo junta os quatro canais do PDV — os três do renderer mais o do
 * processo principal, que chega por IPC — num estado só, porque o operador não
 * precisa saber qual canal caiu, só que a tela parou de se atualizar sozinha.
 */

const FALHAS = new Set(['CHANNEL_ERROR', 'TIMED_OUT'])

// nome do canal -> 'ok' | 'reconectando' | 'caido'
const canais = new Map()
const ouvintes = new Set()

/** O pior estado entre os canais: um caído já compromete a tela inteira. */
export function saudeAtual() {
  const estados = [...canais.values()]
  if (estados.includes('caido')) return 'caido'
  if (estados.includes('reconectando')) return 'reconectando'
  return 'ok'
}

function notificar() {
  const saude = saudeAtual()
  for (const fn of ouvintes) {
    try { fn(saude) } catch { /* um ouvinte quebrado nao pode calar os outros */ }
  }
}

export function assinarSaude(fn) {
  ouvintes.add(fn)
  // Estado inicial na hora, para a tela nascer certa em vez de esperar a
  // proxima mudanca. Protegido igual ao `notificar`: um ouvinte que lanca nao
  // pode derrubar quem esta assinando.
  try { fn(saudeAtual()) } catch { /* ignorado de proposito */ }
  return () => ouvintes.delete(fn)
}

/** Usado pelo IPC: o canal do processo principal reporta o estado dele aqui. */
export function relatarEstado(nome, estado) {
  if (canais.get(nome) === estado) return
  canais.set(nome, estado)
  notificar()
}

/**
 * Some com um canal do cálculo. Chamado ao desmontar a tela — sem isto, um
 * canal que caiu e cuja tela foi fechada manteria o aviso na cara do operador
 * para sempre.
 */
export function esquecerCanal(nome) {
  if (!canais.delete(nome)) return
  notificar()
}

const renovarPadrao = async () => {
  // Quem renova é o processo principal: é lá que a chave de licença mora.
  try { return await window.api?.sessao?.renovar?.() } catch { return null }
}

/**
 * Devolve o callback para passar ao `.subscribe()`. O MESMO callback tem de ser
 * usado no canal reconectado — criar um vigia novo a cada tentativa zeraria o
 * orçamento de uma tentativa e traria de volta o laço.
 */
export function vigiarCanal(nome, { renovar = renovarPadrao, reconectar } = {}) {
  let tentou = false

  function definir(estado) {
    if (canais.get(nome) === estado) return
    canais.set(nome, estado)
    notificar()
  }

  return async function aoStatus(status) {
    if (status === 'SUBSCRIBED') {
      // Voltar a funcionar devolve o direito a uma tentativa: senão um tropeço
      // de rede pela manhã deixaria a tela sem realtime o resto do dia.
      tentou = false
      definir('ok')
      return
    }

    // CLOSED fica de fora: é o que o removeChannel provoca ao desmontar a tela.
    if (!FALHAS.has(status)) return

    if (tentou) {
      definir('caido')
      return
    }

    tentou = true
    definir('reconectando')

    // Renovar antes de reconectar: subir o canal de novo com o token que acabou
    // de ser recusado só repetiria a falha. Falhar aqui não cancela a tentativa
    // — pode ser rede instável, e aí o token guardado ainda serve.
    try { await renovar?.() } catch { /* segue para a reconexao mesmo assim */ }

    try {
      await reconectar?.()
    } catch {
      definir('caido')
    }
  }
}

/** Só para os testes: zera o estado global entre casos. */
export function _limpar() {
  canais.clear()
  ouvintes.clear()
}
