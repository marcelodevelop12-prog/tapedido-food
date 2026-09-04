import React, { useEffect, useState } from 'react'
import { AlertTriangle, RefreshCw } from 'lucide-react'
import { assinarSaude, relatarEstado } from '../lib/realtimeSaude'

/**
 * Barra fixa avisando que a atualização automática parou.
 *
 * POR QUE ELA É BERRANTE
 * O canal do Realtime cai calado: a tela continua desenhando o último dado que
 * chegou, com cara de atualizada. É a pior falha possível no PDV — o dono olha
 * o caixa consolidado, vê um número plausível e acredita. Um toast que some em
 * 3 s não serve: quem estava atendendo no balcão não veria. Por isso é uma
 * barra que fica, logo abaixo do cabeçalho, empurrando o conteúdo para baixo.
 */
export default function AvisoRealtime() {
  const [saude, setSaude] = useState('ok')

  useEffect(() => {
    const pararSaude = assinarSaude(setSaude)
    // O canal do processo principal (comanda_itens, o que traz o pedido do
    // garçom para a cozinha) reporta o estado dele por IPC.
    const pararIpc = window.api?.realtime?.onEstado?.(
      ({ canal, estado }) => relatarEstado(canal, estado)
    )
    return () => {
      pararSaude()
      pararIpc?.()
    }
  }, [])

  if (saude === 'ok') return null

  if (saude === 'reconectando') {
    return (
      <div className="flex items-center justify-center gap-2 bg-amber-100 text-amber-900 border-b border-amber-300 text-sm font-medium py-2 px-4">
        <RefreshCw size={16} className="animate-spin" />
        Reconectando a atualização automática...
      </div>
    )
  }

  return (
    <div className="flex items-center justify-center gap-2 bg-red-600 text-white text-sm font-semibold py-2.5 px-4 shadow">
      <AlertTriangle size={18} />
      <span>
        Atualização automática indisponível — a tela pode estar desatualizada.
        Reinicie o TáPedido para voltar a receber pedidos e mesas em tempo real.
      </span>
    </div>
  )
}
