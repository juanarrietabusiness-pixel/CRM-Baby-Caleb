import { h, type Html } from "./html";
import { interruptor } from "./componentes";

/**
 * El interruptor «El bot nunca le contesta», el mismo en la ficha del contacto
 * y en el lateral de la conversación. Se guarda al tocarlo; sin JavaScript,
 * con el botón.
 */
export function interruptorSinBot(accionUrl: string, x: { sin_bot: boolean; etiquetas: string[] }): Html {
  return h`<form method="post" action="${accionUrl}" class="sin-bot" style="display:flex;flex-direction:column;gap:6px">
    ${interruptor({ nombre: "sin_bot", marcado: x.sin_bot, etiqueta: "El bot nunca le contesta", extra: 'onchange="this.form.requestSubmit()"' })}
    <noscript><button class="btn">Guardar</button></noscript>
    <span class="ayuda-texto">${
      x.etiquetas.length
        ? h`Tiene la etiqueta «${x.etiquetas.join("», «")}», que está sin bot: mientras la tenga, el bot no le contesta aunque apague esto.`
        : x.sin_bot
          ? "Sus mensajes entran a Conversaciones y avisan a quien atiende; el bot no responde."
          : "Enciéndalo para clientes que usted atiende a mano: sus mensajes siguen entrando y le avisan."
    }</span>
  </form>`;
}
