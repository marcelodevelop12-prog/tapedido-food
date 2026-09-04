/**
 * Vigia um canal do Realtime do Supabase.
 *
 * POR QUE
 * O canal cai calado. O `accessToken` cobre REST e WebSocket, mas um token
 * recusado no socket não vira 401 — o subscribe só reporta `CHANNEL_ERROR` e a
 * aplicação segue rodando com a tela congelada no último dado recebido. Num PDV
 * isso é pior do que um erro visível: o dono olha o caixa consolidado, vê um
 * número plausível e acredita.
 *
 * A REGRA (a mesma nos três lugares que a implementam: aqui, em
 * src/lib/realtimeSaude.js e no app do garçom)
 *   1. falhou  -> renova a sessão e reconecta, UMA vez;
 *   2. falhou de novo -> estado `caido`, e para. Nada de tentar em laço: canal
 *      fora do ar em loop de reconexão já foi o que estourou cota de egress
 *      antes neste projeto;
 *   3. voltou (`SUBSCRIBED`) -> estado `ok` e o direito a uma nova tentativa,
 *      senão um tropeço de rede pela manhã deixaria o app sem realtime até
 *      alguém reiniciar.
 *
 * `CLOSED` não é falha: é o que o `removeChannel` provoca ao desmontar a tela.
 *
 * O supervisor precisa sobreviver à reconexão — o canal novo tem de reportar
 * status NESTE mesmo callback. Criar um supervisor novo a cada tentativa
 * zeraria o orçamento de tentativas e traria de volta o laço.
 */

const FALHAS = new Set(['CHANNEL_ERROR', 'TIMED_OUT'])

function criarSupervisor({ renovar, reconectar, aoEstado } = {}) {
  let tentou = false
  let estado = null

  function definir(novo) {
    if (estado === novo) return
    estado = novo
    try { aoEstado?.(novo) } catch { /* um ouvinte quebrado nao pode derrubar o canal */ }
  }

  return async function aoStatus(status) {
    if (status === 'SUBSCRIBED') {
      tentou = false
      definir('ok')
      return
    }

    if (!FALHAS.has(status)) return

    if (tentou) {
      definir('caido')
      return
    }

    tentou = true
    definir('reconectando')

    // Renovar antes: reconectar com o token que acabou de ser recusado só
    // repetiria a falha. Falhar aqui não cancela a tentativa — pode ser rede
    // instável, e nesse caso o token guardado ainda serve.
    try { await renovar?.() } catch (err) {
      console.log('[realtime] renovação antes de reconectar falhou:', err?.message || err)
    }

    try {
      await reconectar?.()
    } catch (err) {
      console.warn('[realtime] reconexão falhou:', err?.message || err)
      definir('caido')
    }
  }
}

module.exports = { criarSupervisor }
